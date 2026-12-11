// Session-key trading. The browser holds the session key (0 SOL); we build the whole
// transaction (relayer pays, quote from the router), the session key signs those exact
// bytes, we co-sign and send. Rules are checked here for clear messages and again on chain.
import { PublicKey } from "@solana/web3.js";
import type { Ctx } from "./ctx.ts";
import type { User } from "./auth.ts";
import { ApiError, bad, limited, notFound, paused, ruleViolation } from "./errors.ts";
import { ownedVault } from "./vaults.ts";
import { userTier } from "./tiers.ts";
import { compileProtected, feeEstimate, txSize, type PendingTx } from "./chain.ts";
import { minOutFor } from "./router.ts";
import { NoAllowedRoute } from "./pump.ts";
import { logError } from "./db.ts";
import {
  ata, createAtaIdempotent, decodeSession, decodeMandate, decodeLaunch, isLaunchVault, launchLeftToday, dailyLeft, MODE, ROUTE, SIDE, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, WSOL_MINT, VAULT,
  MANDATE, MAX_POSITIONS, STEALTH,
} from "../../../packages/enshrinc-sdk/src/index.ts";

const day = () => Math.floor(Date.now() / 86_400_000);
export interface QuoteBody { vault: string; sessionKey: string; mint: string; side: "buy" | "sell"; amount: string; slippageBps: number }

/**
 * `mandate` (Lend your bag): trade that mandate instead of the vault. The caller (lend.ts) has
 * checked the user is the mandate's trader; the mandate is the trading account and its own session.
 */
export async function quote(c: Ctx, u: User, b: QuoteBody, mandate?: PublicKey, feeUser: User = u, sub?: PublicKey) {
  const s = await c.settings.get();
  if (s.pause.trading) throw paused("Trading is paused. Withdrawals keep working.");
  if (!mandate) await ownedVault(c, u, b.vault);
  const P = c.chain.program;
  let vault: PublicKey, key: PublicKey, mint: PublicKey, amountIn: bigint;
  try { vault = mandate ?? sub ?? new PublicKey(b.vault); key = new PublicKey(b.sessionKey); mint = new PublicKey(b.mint); amountIn = BigInt(b.amount); } catch { throw bad("Bad address or amount"); }
  if (amountIn <= 0n) throw bad("Amount must be > 0");
  if (mint.equals(WSOL_MINT)) throw bad("Pick a token other than SOL");
  if (!Number.isInteger(b.slippageBps) || b.slippageBps < 1 || b.slippageBps > 5000) throw bad("slippageBps must be 1..5000");

  // --- the key's rules (same checks as the program, with readable reasons) ---
  const [sessInfo, mintInfo, vaultInfo] = await c.chain.conn.getMultipleAccountsInfo([mandate ?? P.sessionPda(sub ? new PublicKey(b.vault) : vault, key), mint, vault], "confirmed");
  if (!sessInfo) throw notFound(mandate ? "Mandate not found (closed?)" : "Session key not found (revoked?)");
  const sess = decodeSession(sessInfo.data);
  if (mandate) {
    const md = decodeMandate(sessInfo.data);
    if (md.closed) throw ruleViolation("closed", "This mandate is closed");
    if (!md.key.equals(key)) throw bad("Wrong key for this mandate");
    if (b.side === "buy" && md.positions.length >= MAX_POSITIONS && !md.positions.some((p) => p.equals(mint)))
      throw ruleViolation("positions_full", `A mandate holds at most ${MAX_POSITIONS} tokens at once; sell one first`);
  }
  const r = sess.rules;
  const now = Math.floor(Date.now() / 1000);
  if (Number(r.expiresAt) <= now) throw ruleViolation("expired", "This session key has expired");
  if (!mintInfo || !(mintInfo.owner.equals(TOKEN_PROGRAM) || mintInfo.owner.equals(TOKEN_2022_PROGRAM))) throw bad("Unknown token mint");
  if (r.mode === MODE.ALLOWLIST && !r.mints.some((m) => m.equals(mint))) throw ruleViolation("token_not_allowed", "This token is not in the key's allowed list");
  if (b.slippageBps > r.maxSlippageBps) throw ruleViolation("slippage", `Slippage above the key's maximum (${r.maxSlippageBps / 100}%)`, { max: r.maxSlippageBps });
  const side = b.side === "buy" ? SIDE.BUY : b.side === "sell" ? SIDE.SELL : -1;
  if (side < 0) throw bad("side must be buy or sell");
  if (side === SIDE.BUY) {
    if (amountIn > r.perTradeLamports) throw ruleViolation("per_trade_limit", `Over the per-trade limit (${Number(r.perTradeLamports) / 1e9} SOL)`, { max: r.perTradeLamports.toString() });
    const left = dailyLeft(sess, now);
    if (amountIn > left) throw ruleViolation("daily_limit", `Over today's limit (${Number(left) / 1e9} SOL left)`, { left: left.toString() });
    const rent = await c.chain.conn.getMinimumBalanceForRentExemption(mandate ? MANDATE.LEN : sub ? STEALTH.LEN : VAULT.LEN);
    if (!vaultInfo || BigInt(vaultInfo.lamports - rent) < amountIn) throw bad(mandate ? "Not enough SOL in the mandate" : "Not enough SOL in the wallet");
  }

  // --- route: direct pump.fun / PumpSwap when the token is there and allowed, else Jupiter ---
  const enabled = (s.routes.jupiter ? ROUTE.JUPITER : 0) | (s.routes.pumpfun ? ROUTE.PUMP_FUN : 0) | (s.routes.pumpswap ? ROUTE.PUMP_SWAP : 0);
  const allowed = r.routes & enabled;
  if (!allowed) {
    if (r.routes & ~enabled & ROUTE.ALL) throw paused("The swap routes this key allows are disabled right now");
    throw ruleViolation("route_not_allowed", "The key does not allow this route");
  }
  const tokenProgram = mintInfo.owner;
  // a vault that launched a coin through Enshrinc Launch carries the mint's launch PDA; its own
  // coin's sells are limited per day (checked here for a readable error, enforced on chain)
  const launched = !mandate && !!vaultInfo && isLaunchVault(vaultInfo.data);
  if (launched && side === SIDE.SELL) {
    const li = await c.chain.conn.getAccountInfo(P.launchPda(mint), "confirmed");
    if (li && li.owner.equals(P.programId)) {
      const l = decodeLaunch(li.data);
      if (l.vault.equals(vault)) {
        const left = launchLeftToday(l, BigInt(new DataView(mintInfo.data.buffer, mintInfo.data.byteOffset).getBigUint64(36, true)), now);
        if (amountIn > left) throw ruleViolation("launch_limit", `Your launch rules allow selling ${left.toString()} more raw units today`, { left: left.toString() });
      }
    }
  }
  const vaultToken = ata(vault, mint, tokenProgram);
  if (side === SIDE.SELL) {
    const bal = await c.chain.conn.getTokenAccountBalance(vaultToken).catch(() => null);
    if (!bal || BigInt(bal.value.amount) < amountIn) throw bad(mandate ? "Not enough tokens in the mandate" : "Not enough tokens in the wallet");
  }
  const [wsol] = P.wsolPda(vault);
  let rt;
  try {
    rt = await c.router.build({ vault, wsolPda: wsol, vaultToken, mint, tokenProgram, side: b.side, amountIn, slippageBps: b.slippageBps, routes: allowed });
  } catch (e) {
    if (e instanceof NoAllowedRoute) throw ruleViolation("route_not_allowed", "This token is not on a route the key allows (pump.fun curve / PumpSwap only)");
    await logError(c.db, "swap_route", e);
    throw new ApiError(502, "no_route", `No route for this trade: ${String((e as Error).message).slice(0, 160)}`);
  }
  if (rt.priceImpactPct > s.swap.maxPriceImpactPct) throw ruleViolation("price_impact", `Price impact ${rt.priceImpactPct.toFixed(1)}% is too high`, { impactPct: rt.priceImpactPct });
  const minOut = minOutFor(rt.quoteOut, b.slippageBps);
  if (minOut <= 0n) throw bad("Trade too small");

  const t = await userTier(c, feeUser); // a mandate's fees come out of the owner's money: owner's tier
  const ix = P.sessionSwap({
    sessionKey: key, relayer: c.chain.relayer.publicKey, treasury: await treasury(c), vault, vaultToken, mint, side, route: rt.route,
    feeBps: t.tier.feeBps, amountIn, minOut, quoteOut: rt.quoteOut, routeKeys: rt.routeKeys, routeData: rt.routeData, launched, mandate: !!mandate,
    sessionVault: sub ? new PublicKey(b.vault) : undefined,
  });
  const ataIx = createAtaIdempotent(c.chain.relayer.publicKey, vault, mint, tokenProgram);
  const { m, jito, tip } = await compileProtected(c.chain, [ataIx, ...(rt.pre ?? []), ix], { cu: rt.cu, priority: s.relayer.priorityMicroLamports, luts: rt.luts }, s.relayer.jitoTipLamports);
  if (txSize(m) > 1232) throw new ApiError(502, "no_route", "Route too large for one transaction; try a smaller amount");
  const bytes = m.serialize();
  const hasAta = await c.chain.conn.getAccountInfo(vaultToken);
  const ataRent = hasAta ? 0 : await c.chain.conn.getMinimumBalanceForRentExemption(tokenProgram.equals(TOKEN_PROGRAM) ? 165 : 170);
  const est = feeEstimate(m, rt.cu, s.relayer.priorityMicroLamports) + ataRent + (rt.preLamports ?? 0) + tip;
  const ptx = await c.relay.park({
    kind: "swap", userId: u.id, vault: mandate ? mandate.toBase58() : b.vault, message: Buffer.from(bytes).toString("base64"), signers: [key.toBase58()], estimateLamports: est,
    meta: { sessionKey: key.toBase58(), mint: b.mint, side: b.side, amountIn: b.amount, quoteOut: rt.quoteOut.toString(), route: rt.route, jito, mandate: mandate?.toBase58() ?? null, sub: sub?.toBase58() ?? null },
  });
  const feeBase = side === SIDE.BUY ? amountIn : rt.quoteOut;
  return {
    tx: { id: ptx.id, message: ptx.message, signers: ptx.signers },
    quote: {
      side: b.side, mint: b.mint, inAmount: amountIn.toString(), outAmount: rt.quoteOut.toString(), minOut: minOut.toString(),
      priceImpactPct: rt.priceImpactPct, route: rt.labels, routeId: rt.route, feeBps: t.tier.feeBps, platformFeeLamports: ((feeBase * BigInt(t.tier.feeBps)) / 10_000n).toString(),
      expiresInSec: s.swap.maxQuoteAgeSec,
    },
  };
}

let treasuryCache: { at: number; v: PublicKey } | null = null;
async function treasury(c: Ctx) {
  if (treasuryCache && Date.now() - treasuryCache.at < 60_000) return treasuryCache.v;
  const info = await c.chain.conn.getAccountInfo(c.chain.program.configPda());
  if (!info) throw new ApiError(503, "not_configured", "Program config is not initialised");
  const { decodeConfig } = await import("../../../packages/enshrinc-sdk/src/index.ts");
  treasuryCache = { at: Date.now(), v: decodeConfig(info.data).treasury };
  return treasuryCache.v;
}

/** Re-checked at submit: pause, quote age, per-key and per-account limits. */
export async function checkSwapSubmit(c: Ctx, u: User, p: PendingTx) {
  const s = await c.settings.get();
  if (s.pause.trading) throw paused("Trading is paused. Withdrawals keep working.");
  if (Date.now() - p.createdAt > s.swap.maxQuoteAgeSec * 1000) throw new ApiError(409, "quote_expired", "The quote expired; get a new one");
  const k = await c.kv.incrBy(`stx:${p.meta.sessionKey}:${day()}`, 1, 86400);
  if (k > s.relayer.perSessionDailyTx) throw limited("Daily trade count reached for this session key");
  const n = await c.kv.incrBy(`utx:${u.id}:${day()}`, 1, 86400);
  if (n > s.relayer.perUserDailyTx) throw limited("Daily transaction limit reached for this account");
}
