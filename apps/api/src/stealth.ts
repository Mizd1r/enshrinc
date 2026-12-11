// Stealth (hidden update "stealth"): trades go out from rotating sub-wallets of the vault instead of
// one recognisable address. Sub-wallets are PDAs ["stealth", vault, i] of the same program; the
// vault's session keys trade from them under the vault's rules. Money gets into a sub-wallet only
// from its vault (inside the program, by the relayer, only while the owner has Stealth on) and out
// only back to the vault (relayer / guardian) or by a SHRINCS signature of the vault's key.
//
// Rotation: every buy goes from the least recently used sub-wallet that holds enough SOL. A background
// loop moves random parts of the vault's free SOL into random sub-wallets at random times (3-25 min
// apart), so most buys don't follow a funding transaction. If no sub-wallet can pay for a buy, one is
// funded right before it (weaker: the funding and the trade are seconds apart).
//
// What it does not hide: every sub-wallet is a PDA of this program whose data names its vault, and
// funding transactions name both. Anyone who looks at the program can link them. It stops bots that
// copy-trade by following one wallet address; it is not anonymity.
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import type { Ctx } from "./ctx.ts";
import type { User } from "./auth.ts";
import { ApiError, bad, paused, ruleViolation } from "./errors.ts";
import { ownedVault } from "./vaults.ts";
import { userTier } from "./tiers.ts";
import { compile, feeEstimate } from "./chain.ts";
import { logError } from "./db.ts";
import { quote as swapQuote, type QuoteBody } from "./swap.ts";
import { createAtaIdempotent, isStealthOn, STEALTH, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, VAULT, WSOL_MINT } from "../../../packages/enshrinc-sdk/src/index.ts";

/** Sub-wallets per vault. */
export const SUBS = 4;
/** The loop only moves SOL when the vault holds at least this much free. */
const MIN_MOVE = 20_000_000n;
const rand = (a: number, b: number) => a + Math.random() * (b - a);

interface Sub { address: string; idx: number; lamports: bigint; free: bigint; tokens: { mint: string; amount: bigint; decimals: number; account: string; program: PublicKey }[]; lastTradeAt: number }

export async function subRows(c: Ctx, vault: string) {
  const { rows } = await c.db.query("SELECT address, idx, last_trade_at FROM stealth_subs WHERE vault = $1 ORDER BY idx", [vault]);
  return rows as { address: string; idx: number; last_trade_at: Date | null }[];
}

/** Live state of a vault's sub-wallets (SOL above rent, token accounts). */
export async function subState(c: Ctx, vault: string): Promise<Sub[]> {
  const rows = await subRows(c, vault);
  if (!rows.length) return [];
  const conn = c.chain.conn;
  const [infos, rent] = await Promise.all([conn.getMultipleAccountsInfo(rows.map((r) => new PublicKey(r.address)), "confirmed"), conn.getMinimumBalanceForRentExemption(STEALTH.LEN)]);
  return Promise.all(rows.map(async (r, i) => {
    const lamports = BigInt(infos[i]?.lamports ?? 0);
    const owner = new PublicKey(r.address);
    const lists = await Promise.all([TOKEN_PROGRAM, TOKEN_2022_PROGRAM].map((programId) => conn.getParsedTokenAccountsByOwner(owner, { programId }, "confirmed").then((x) => x.value.map((a) => ({ a, programId })))));
    const tokens = lists.flat().map(({ a, programId }) => ({ mint: a.account.data.parsed?.info?.mint as string, amount: BigInt(a.account.data.parsed?.info?.tokenAmount?.amount ?? 0), decimals: Number(a.account.data.parsed?.info?.tokenAmount?.decimals ?? 0), account: a.pubkey.toBase58(), program: programId }))
      .filter((t) => t.mint && t.mint !== WSOL_MINT.toBase58());
    return { address: r.address, idx: r.idx, lamports, free: infos[i] ? (lamports > BigInt(rent) ? lamports - BigInt(rent) : 0n) : 0n, tokens, lastTradeAt: r.last_trade_at ? new Date(r.last_trade_at).getTime() : 0 };
  }));
}

async function onChain(c: Ctx, vault: string) {
  const info = await c.chain.conn.getAccountInfo(new PublicKey(vault), "confirmed");
  if (!info) throw new ApiError(404, "not_found", "Vault account not found on chain");
  const rent = await c.chain.conn.getMinimumBalanceForRentExemption(VAULT.LEN);
  return { on: isStealthOn(info.data), free: BigInt(Math.max(0, info.lamports - rent)) };
}

export async function status(c: Ctx, u: User, vault: string) {
  const v = await ownedVault(c, u, vault);
  const t = await userTier(c, u);
  const [chain, subs] = await Promise.all([onChain(c, vault), subState(c, vault)]);
  return {
    vault, on: chain.on, allowed: !!t.tier.features.stealth, tier: t.tier.id,
    vaultFreeLamports: chain.free.toString(),
    subWallets: subs.map((s) => ({ address: s.address, index: s.idx, lamports: s.free.toString(), tokens: s.tokens.filter((x) => x.amount > 0n).length, lastTradeAt: s.lastTradeAt ? new Date(s.lastTradeAt).toISOString() : null })),
    nextMoveAt: v.stealth_next_at ? new Date(v.stealth_next_at).toISOString() : null,
  };
}

/** Switch on/off: a transaction for the guardian (Privy wallet) to sign, sent via /v1/tx/{id}/submit. */
export async function toggle(c: Ctx, u: User, b: { vault: string; on: boolean }) {
  const v = await ownedVault(c, u, b.vault);
  if (b.on) {
    const t = await userTier(c, u);
    if (!t.tier.features.stealth) throw new ApiError(422, "tier_limit", `Stealth is not part of your tier (${t.tier.name})`, { tier: t.tier.id });
    if ((await c.settings.get()).pause.trading) throw paused("Trading is paused. Withdrawals keep working.");
  }
  const s = await c.settings.get();
  const guardian = new PublicKey(v.guardian);
  const m = await compile(c.chain, [c.chain.program.stealthSet(guardian, new PublicKey(b.vault), !!b.on)], { cu: 20_000, priority: s.relayer.priorityMicroLamports });
  const ptx = await c.relay.park({
    kind: "stealth_set", userId: u.id, vault: b.vault, message: Buffer.from(m.serialize()).toString("base64"),
    signers: [guardian.toBase58()], estimateLamports: feeEstimate(m, 20_000, s.relayer.priorityMicroLamports), meta: { on: !!b.on },
  });
  return { tx: { id: ptx.id, message: ptx.message, signers: ptx.signers } };
}

/** After the guardian's switch landed: remember it; switching off gathers everything back. */
export async function afterToggle(c: Ctx, vault: string, on: boolean) {
  await c.db.query("UPDATE vaults SET stealth = $2, stealth_next_at = $3 WHERE address = $1", [vault, on, on ? new Date(Date.now() + rand(20, 90) * 1000) : null]);
  if (!on) await gatherAll(c, vault, true).catch((e) => logError(c.db, "stealth_gather", e));
}

async function relayerSend(c: Ctx, vault: string, userId: number | null, kind: string, ixs: TransactionInstruction[], cu: number, extra = 0) {
  const s = await c.settings.get();
  return c.relay.sendOwn(ixs, { cu, priority: s.relayer.priorityMicroLamports, kind, vault, userId, budget: s.relayer.dailyBudgetLamports, extraLamports: extra });
}

/** Relayer moves `amount` of the vault's SOL into sub-wallet `idx` (created on first use). */
export async function fund(c: Ctx, vault: string, idx: number, amount: bigint, userId: number | null) {
  const P = c.chain.program;
  const v = new PublicKey(vault);
  const sub = P.stealthPda(v, idx).toBase58();
  const sig = await relayerSend(c, vault, userId, "stealth_fund", [P.stealthFund(c.chain.relayer.publicKey, v, idx, amount)], 30_000);
  if ((await c.db.query("INSERT INTO stealth_subs(address, vault, idx) VALUES ($1,$2,$3) ON CONFLICT (address) DO NOTHING", [sub, vault, idx])).rowCount) c.watch([sub]);
  c.poke(vault);
  return { sub, signature: sig };
}

/**
 * Everything in the sub-wallets back into the vault (relayer pays). `close`: also close the
 * sub-wallets (their rent back to the vault). `only`: just SOL ("SOL") or just one mint.
 * Withdrawals then go out of the vault as usual.
 */
export async function gatherAll(c: Ctx, vault: string, close = false, only?: string) {
  const P = c.chain.program;
  const v = new PublicKey(vault);
  const relayer = c.chain.relayer.publicKey;
  const sigs: string[] = [];
  for (const s of await subState(c, vault)) {
    if (s.lamports === 0n) continue;
    const sub = new PublicKey(s.address);
    const toks = only === "SOL" ? [] : s.tokens.filter((t) => !only || t.mint === only);
    // tokens first (3 per tx), then the SOL
    for (let i = 0; i < toks.length; i += 3) {
      const ixs = toks.slice(i, i + 3).flatMap((t) => {
        const mint = new PublicKey(t.mint);
        return [createAtaIdempotent(relayer, v, mint, t.program), P.stealthCollectToken(relayer, v, sub, mint, t.program)];
      });
      sigs.push(await relayerSend(c, vault, null, "stealth_gather", ixs, 60_000 * Math.min(3, toks.length - i)));
    }
    const closeIt = close && toks.length === s.tokens.length;
    if (only && only !== "SOL" && !closeIt) continue;
    if (s.free > 0n || closeIt) sigs.push(await relayerSend(c, vault, null, "stealth_gather", [P.stealthCollectSol(relayer, v, sub, closeIt)], 20_000));
  }
  c.poke(vault);
  return { signatures: sigs };
}

export async function gather(c: Ctx, u: User, b: { vault: string; mint?: string }) {
  await ownedVault(c, u, b.vault);
  if (b.mint) try { new PublicKey(b.mint); } catch { throw bad("Bad mint"); }
  return gatherAll(c, b.vault, false, b.mint);
}

/**
 * Pick the trading account for a Stealth trade. Buy: the least recently used sub-wallet with
 * enough SOL (funded right now if none has). Sell: the least recently used sub-wallet holding
 * enough of the token; `null` = trade from the vault itself (tokens bought before Stealth).
 */
export async function pick(c: Ctx, vault: string, side: "buy" | "sell", mint: string, amount: bigint, userId: number): Promise<string | null> {
  const subs = await subState(c, vault);
  const lru = (a: Sub, b: Sub) => a.lastTradeAt - b.lastTradeAt || Math.random() - 0.5;
  if (side === "buy") {
    const ready = subs.filter((s) => s.free >= amount).sort(lru);
    if (ready[0]) return ready[0].address;
    const { free } = await onChain(c, vault);
    if (free < amount) {
      const total = subs.reduce((a, s) => a + s.free, free);
      if (total >= amount) throw ruleViolation("stealth_spread", "Your SOL is spread over several Stealth addresses; no single one holds this much. Trade a smaller amount, or gather.", { max: subs.reduce((m, s) => (s.free > m ? s.free : m), free).toString() });
      throw bad("Not enough SOL in the wallet");
    }
    // fund the least recently used slot with the amount plus a random extra, then trade from it
    const used = new Set(subs.map((s) => s.idx));
    const fresh = Array.from({ length: SUBS }, (_, i) => i).filter((i) => !used.has(i));
    const idx = fresh.length ? fresh[Math.floor(Math.random() * fresh.length)] : [...subs].sort(lru)[0].idx;
    const extra = BigInt(Math.floor(Number(free - amount) * rand(0.05, 0.3)));
    return (await fund(c, vault, idx, amount + extra, userId)).sub;
  }
  const holders = subs.filter((s) => s.tokens.some((t) => t.mint === mint && t.amount >= amount)).sort(lru);
  if (holders[0]) return holders[0].address;
  if (subs.some((s) => s.tokens.some((t) => t.mint === mint && t.amount > 0n))) {
    const max = subs.flatMap((s) => s.tokens.filter((t) => t.mint === mint).map((t) => t.amount)).reduce((m, x) => (x > m ? x : m), 0n);
    throw ruleViolation("stealth_spread", "This token is spread over several Stealth addresses; sell at most the largest part at once, or gather.", { max: max.toString() });
  }
  return null;
}

/** Stealth swap quote: same as /v1/swap/quote, from a rotating sub-wallet. */
export async function quote(c: Ctx, u: User, b: QuoteBody) {
  await ownedVault(c, u, b.vault);
  if ((await c.settings.get()).pause.trading) throw paused("Trading is paused. Withdrawals keep working.");
  let amount: bigint;
  try { amount = BigInt(b.amount); new PublicKey(b.mint); } catch { throw bad("Bad address or amount"); }
  const sub = await pick(c, b.vault, b.side, b.mint, amount, u.id);
  const r = await swapQuote(c, u, b, undefined, u, sub ? new PublicKey(sub) : undefined);
  if (sub) await c.db.query("UPDATE stealth_subs SET last_trade_at = now() WHERE address = $1", [sub]);
  return { ...r, stealth: { from: sub ?? b.vault } };
}

/** Is Stealth on for this vault (on chain, as we last saw it)? */
export async function isOn(c: Ctx, vault: string) {
  const { rows } = await c.db.query("SELECT stealth FROM vaults WHERE address = $1", [vault]);
  return !!rows[0]?.stealth;
}

/** Background: spread free SOL of Stealth vaults over their sub-wallets at random times. */
export async function tick(c: Ctx) {
  const s = await c.settings.get();
  if (s.features.stealth === "off" || s.pause.trading) return;
  const { rows } = await c.db.query("SELECT address, user_id FROM vaults WHERE stealth AND (stealth_next_at IS NULL OR stealth_next_at < now()) LIMIT 50");
  for (const r of rows) {
    try {
      const chain = await onChain(c, r.address);
      if (!chain.on) { await c.db.query("UPDATE vaults SET stealth = false WHERE address = $1", [r.address]); continue; }
      if (chain.free >= MIN_MOVE) {
        const subs = await subState(c, r.address);
        // prefer an empty or the poorest slot, with some randomness
        const slots = Array.from({ length: SUBS }, (_, i) => ({ i, free: subs.find((x) => x.idx === i)?.free ?? 0n })).sort((a, b) => (a.free < b.free ? -1 : a.free > b.free ? 1 : 0));
        const pickIdx = slots[Math.random() < 0.7 ? 0 : Math.floor(Math.random() * SUBS)].i;
        const amount = BigInt(Math.floor(Number(chain.free) * rand(0.35, 0.85)));
        await fund(c, r.address, pickIdx, amount, null);
      }
      await c.db.query("UPDATE vaults SET stealth_next_at = $2 WHERE address = $1", [r.address, new Date(Date.now() + rand(3, 25) * 60_000)]);
    } catch (e) {
      await logError(c.db, "stealth_tick", e);
      await c.db.query("UPDATE vaults SET stealth_next_at = $2 WHERE address = $1", [r.address, new Date(Date.now() + 10 * 60_000)]);
    }
  }
}

export function start(c: Ctx, everyMs = 60_000) {
  const run = () => tick(c).catch((e) => logError(c.db, "stealth_tick", e));
  const t = setInterval(run, everyMs);
  t.unref();
  return () => clearInterval(t);
}

/** Sub-wallet SOL and tokens, merged into the vault's balance (one balance in the UI). */
export async function mergeInto(c: Ctx, vault: string) {
  const subs = await subState(c, vault).catch(() => [] as Sub[]);
  return {
    lamports: subs.reduce((a, s) => a + s.free, 0n),
    tokens: subs.flatMap((s) => s.tokens.map((t) => ({ ...t, owner: s.address }))),
  };
}
