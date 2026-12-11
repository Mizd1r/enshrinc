// Enshrinc Launch (hidden update "launch"): a dev launches a pump.fun coin whose creator is their
// Enshrinc vault, with on-chain rules they can only tighten (daily sell/withdraw limit as % of
// supply, optional token withdrawal lock). Creator fees are collected into the vault through the
// program; a share buys back and burns $ENSHRINC.
//
// Launch tx (relayer pays, session key + fresh mint keypair sign in the browser):
//   launch_create (pump create_v2 via CPI, creator = vault)  ->  vault ATA for the coin
//   -> pump volume accumulator (once)  ->  session_swap buy on the fresh curve (dev's first buy)
// It needs an address lookup table (LAUNCH_LUT, scripts/launch-lut.ts) to fit in 1232 bytes.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PublicKey, SystemProgram, type AccountMeta, type AddressLookupTableAccount, type TransactionInstruction } from "@solana/web3.js";
import type { Ctx } from "./ctx.ts";
import type { User } from "./auth.ts";
import { ApiError, bad, notFound, paused, ruleViolation } from "./errors.ts";
import { ownedVault } from "./vaults.ts";
import { userTier } from "./tiers.ts";
import { compile, compileProtected, feeEstimate, txSize, type PendingTx } from "./chain.ts";
import { pumpRouter, pumpPdas, CURVE, POOL, findVenue, type Venue } from "./pump.ts";
import { minOutFor } from "./router.ts";
import { kvJson } from "./kv.ts";
import { logError } from "./db.ts";
import {
  ata, cat, createAtaIdempotent, decodeLaunch, decodeLaunchCfg, decodeSession, decodeConfig, dailyLeft, isLaunchVault, launchLeftToday,
  u16, u64, MODE, PUMP_CREATE_V2, PUMP_FUN, PUMP_SWAP, ROUTE, SIDE, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ATA_PROGRAM, VAULT, LAUNCH, WSOL_MINT,
  type LaunchState,
} from "../../../packages/enshrinc-sdk/src/index.ts";

export const MAYHEM = new PublicKey("MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e");
const enc = (s: string) => Buffer.from(s);
const pda = (seeds: (Buffer | Uint8Array)[], prog: PublicKey) => PublicKey.findProgramAddressSync(seeds, prog)[0];
const meta = (pubkey: PublicKey, isWritable = false, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable });

export const launchPdas = {
  mintAuthority: pda([enc("mint-authority")], PUMP_FUN),
  globalParams: pda([enc("global-params")], MAYHEM),
  solVault: pda([enc("sol-vault")], MAYHEM),
  mayhemState: (mint: PublicKey) => pda([enc("mayhem-state"), mint.toBuffer()], MAYHEM),
  creatorVault: (creator: PublicKey) => pda([enc("creator-vault"), creator.toBuffer()], PUMP_FUN),
};

/** Lamports the vault may spend on pump's creation rent; the unspent part comes back in the same instruction. */
export const CREATE_BUDGET = 20_000_000n;
/** pump `Global`: initial reserves of a fresh curve. */
const G = { VT: 73, VQ: 81, RT: 89 };
/** BondingCurve.creator_fee: v3 trades' creator fees waiting for sweep_creator_fee. */
const CURVE_CREATOR_FEE = 125;
const SWEEP_CREATOR_FEE = [32, 246, 191, 52, 8, 201, 73, 186];

const rd64 = (d: Uint8Array, o: number) => Buffer.from(d.buffer, d.byteOffset, d.length).readBigUInt64LE(o);
const borshStr = (s: string) => { const b = enc(s); const l = Buffer.alloc(4); l.writeUInt32LE(b.length); return cat(l, b); };

// ---------------- metadata (self-hosted; pump.fun shows whatever `uri` points at) ----------------
export interface MetaBody { name: string; symbol: string; description?: string; website?: string; twitter?: string; telegram?: string; image: string }
const IMAGE_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
const urlOk = (s?: string) => !s || (/^https:\/\/[^\s"<>]{3,200}$/.test(s));

export function checkCoinText(name: string, symbol: string) {
  if (typeof name !== "string" || !name.trim() || Buffer.byteLength(name) > 32) throw bad("Name: 1-32 bytes");
  if (typeof symbol !== "string" || !/^[A-Za-z0-9$._-]{1,10}$/.test(symbol)) throw bad("Ticker: 1-10 letters/digits");
}

export async function uploadMeta(c: Ctx, u: User, b: MetaBody) {
  checkCoinText(b.name, b.symbol);
  if (b.description && b.description.length > 500) throw bad("Description: up to 500 characters");
  for (const k of ["website", "twitter", "telegram"] as const) if (!urlOk(b[k])) throw bad(`${k}: an https:// link`);
  const m = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(b.image ?? "");
  if (!m) throw bad("Image: png, jpeg, webp or gif");
  const img = Buffer.from(m[2], "base64");
  if (img.length < 64 || img.length > 1_000_000) throw bad("Image: up to 1 MB");
  const imgId = createHash("sha256").update(img).digest("hex").slice(0, 20) + "." + IMAGE_TYPES[m[1]];
  await c.db.query("INSERT INTO launch_assets(id, mime, body, user_id) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING", [imgId, m[1], img, u.id]);
  const image = `${c.env.publicApiUrl}/l/${imgId}`;
  const json: Record<string, unknown> = { name: b.name.trim(), symbol: b.symbol, description: b.description?.trim() ?? "", image, showName: true, createdOn: c.env.appUrl };
  for (const k of ["website", "twitter", "telegram"] as const) if (b[k]) json[k] = b[k];
  const body = Buffer.from(JSON.stringify(json));
  const id = createHash("sha256").update(body).digest("hex").slice(0, 20) + ".json";
  await c.db.query("INSERT INTO launch_assets(id, mime, body, user_id) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING", [id, "application/json", body, u.id]);
  return { uri: `${c.env.publicApiUrl}/l/${id}`, image };
}

export async function asset(c: Ctx, id: string) {
  if (!/^[0-9a-f]{20}\.(json|png|jpg|webp|gif)$/.test(id)) throw notFound();
  const { rows } = await c.db.query("SELECT mime, body FROM launch_assets WHERE id = $1", [id]);
  if (!rows[0]) throw notFound();
  return { mime: rows[0].mime as string, body: rows[0].body as Buffer };
}

// ---------------- lookup table ----------------
let lutCache: { at: number; v: AddressLookupTableAccount } | null = null;
async function lut(c: Ctx): Promise<AddressLookupTableAccount> {
  if (!c.env.launchLut) throw new ApiError(503, "not_configured", "Launch lookup table is not configured");
  if (lutCache && Date.now() - lutCache.at < 600_000) return lutCache.v;
  const r = await c.chain.conn.getAddressLookupTable(new PublicKey(c.env.launchLut));
  if (!r.value) throw new ApiError(503, "not_configured", "Launch lookup table not found");
  lutCache = { at: Date.now(), v: r.value };
  return r.value;
}

/** Static accounts of a launch tx (scripts/launch-lut.ts puts these in the lookup table). */
export async function lutAddresses(c: { conn: any; programId: PublicKey; treasury: PublicKey }) {
  const P = (await import("../../../packages/enshrinc-sdk/src/index.ts")).Enshrinc;
  const p = new P(c.programId);
  const g = (await c.conn.getAccountInfo(pumpPdas.global, "confirmed"))?.data as Uint8Array | undefined;
  const buybacks = g ? Array.from({ length: 8 }, (_, i) => new PublicKey(g.subarray(741 + 32 * i, 773 + 32 * i))) : [];
  return [
    SystemProgram.programId, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ATA_PROGRAM, PUMP_FUN, WSOL_MINT, MAYHEM,
    new PublicKey("ComputeBudget111111111111111111111111111111"), c.programId, p.configPda(), p.launchCfgPda(), c.treasury,
    pumpPdas.global, launchPdas.mintAuthority, pumpPdas.eventAuthority(PUMP_FUN), launchPdas.globalParams, launchPdas.solVault,
    pumpPdas.feeConfig(PUMP_FUN), new PublicKey("pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ"), ...buybacks,
  ];
}

// ---------------- build the launch transaction ----------------
export interface LaunchBody {
  vault: string; sessionKey: string; mint: string; name: string; symbol: string; uri: string;
  buyLamports: string; sellBps: number; noWithdraw: boolean; slippageBps: number;
}

export function createV2Data(name: string, symbol: string, uri: string, creator: PublicKey) {
  // name, symbol, uri, creator, is_mayhem_mode=false, is_cashback_enabled=[false], creator_fee_bps=[0] (default), is_holder_reward=[false]
  return cat(Uint8Array.from(PUMP_CREATE_V2), borshStr(name), borshStr(symbol), borshStr(uri), creator.toBytes(), Uint8Array.from([0, 0]), u64(0), Uint8Array.from([0]));
}

export function createV2Keys(mint: PublicKey, user: PublicKey): AccountMeta[] {
  const curve = pumpPdas.curve(mint);
  return [
    meta(mint, true, true), meta(launchPdas.mintAuthority), meta(curve, true), meta(ata(curve, mint, TOKEN_2022_PROGRAM), true), meta(pumpPdas.global),
    meta(user, true), meta(SystemProgram.programId), meta(TOKEN_2022_PROGRAM), meta(ATA_PROGRAM), meta(MAYHEM, true), meta(launchPdas.globalParams),
    meta(launchPdas.solVault, true), meta(launchPdas.mayhemState(mint), true), meta(ata(launchPdas.solVault, mint, TOKEN_2022_PROGRAM), true),
    meta(pumpPdas.eventAuthority(PUMP_FUN)), meta(PUMP_FUN),
  ];
}

export async function quoteLaunch(c: Ctx, u: User, b: LaunchBody) {
  const s = await c.settings.get();
  if (s.pause.trading) throw paused("Trading is paused. Withdrawals keep working.");
  await ownedVault(c, u, b.vault);
  checkCoinText(b.name, b.symbol);
  if (typeof b.uri !== "string" || !b.uri.startsWith(`${c.env.publicApiUrl}/l/`) || b.uri.length > 120) throw bad("Upload the coin metadata first");
  if (!Number.isInteger(b.sellBps) || b.sellBps < 0 || b.sellBps > 10_000) throw bad("sellBps: 0..10000");
  if (!Number.isInteger(b.slippageBps) || b.slippageBps < 1 || b.slippageBps > 5000) throw bad("slippageBps: 1..5000");
  const P = c.chain.program;
  let vault: PublicKey, key: PublicKey, mint: PublicKey, buy: bigint;
  try { vault = new PublicKey(b.vault); key = new PublicKey(b.sessionKey); mint = new PublicKey(b.mint); buy = BigInt(b.buyLamports); } catch { throw bad("Bad address or amount"); }
  if (buy < 0n) throw bad("Bad amount");
  const [sessInfo, vaultInfo, mintInfo, cfgInfo, gInfo] = await c.chain.conn.getMultipleAccountsInfo(
    [P.sessionPda(vault, key), vault, mint, P.launchCfgPda(), pumpPdas.global], "confirmed");
  if (mintInfo) throw bad("This mint address is taken; generate a new one");
  if (!cfgInfo) throw new ApiError(503, "not_configured", "Launch is not configured on chain yet");
  if (!gInfo || !vaultInfo) throw new ApiError(502, "rpc", "Could not read chain state");
  if (!sessInfo) throw notFound("Session key not found (revoked?)");
  const sess = decodeSession(sessInfo.data);
  const r = sess.rules;
  const now = Math.floor(Date.now() / 1000);
  if (Number(r.expiresAt) <= now) throw ruleViolation("expired", "This session key has expired");
  if (!(r.routes & ROUTE.PUMP_FUN) || !s.routes.pumpfun) throw ruleViolation("route_not_allowed", "Launching needs a key that allows the pump.fun route");
  if (buy > 0n && r.mode !== MODE.ANY) throw ruleViolation("token_not_allowed", "The first buy needs a key that may trade any token (the coin is new)");
  if (CREATE_BUDGET > r.perTradeLamports || buy > r.perTradeLamports) throw ruleViolation("per_trade_limit", `Over the per-trade limit (${Number(r.perTradeLamports) / 1e9} SOL)`);
  const left = dailyLeft(sess, now);
  if (CREATE_BUDGET + buy > left) throw ruleViolation("daily_limit", `Over today's limit (${Number(left) / 1e9} SOL left; launching reserves 0.02 SOL)`);
  const rent = await c.chain.conn.getMinimumBalanceForRentExemption(VAULT.LEN);
  if (BigInt(vaultInfo.lamports - rent) < CREATE_BUDGET + buy + (buy * 2n) / 100n) throw bad(`Not enough SOL in the wallet: launching needs ${Number(CREATE_BUDGET + buy + (buy * 2n) / 100n) / 1e9} SOL (the first buy plus up to ${Number(CREATE_BUDGET) / 1e9} SOL for pump.fun's creation; the unused part stays in the wallet)`);

  const relayer = c.chain.relayer.publicKey;
  const [wsol] = P.wsolPda(vault);
  const ixs: TransactionInstruction[] = [
    P.launchCreate({ sessionKey: key, relayer, vault, mint, budget: CREATE_BUDGET, sellBps: b.sellBps, noWithdraw: !!b.noWithdraw,
      createKeys: createV2Keys(mint, wsol), createData: createV2Data(b.name.trim(), b.symbol, b.uri, vault) }),
  ];
  let quoteOut = 0n, minOut = 0n, preLamports = 0;
  const t = await userTier(c, u);
  if (buy > 0n) {
    const venue: Venue = { kind: "curve", curve: pumpPdas.curve(mint), solRes: rd64(gInfo.data, G.VQ), tokRes: rd64(gInfo.data, G.VT), realTok: rd64(gInfo.data, G.RT) };
    const vaultToken = ata(vault, mint, TOKEN_2022_PROGRAM);
    const rt = await pumpRouter(c.chain.conn, relayer).build({ vault, wsolPda: wsol, vaultToken, mint, tokenProgram: TOKEN_2022_PROGRAM, side: "buy", amountIn: buy, slippageBps: b.slippageBps, routes: ROUTE.PUMP_FUN }, venue);
    if (!rt) throw bad("First buy too large for the curve");
    quoteOut = rt.quoteOut;
    minOut = minOutFor(rt.quoteOut, b.slippageBps);
    preLamports = rt.preLamports;
    const treasury = decodeConfig((await c.chain.conn.getAccountInfo(P.configPda(), "confirmed"))!.data).treasury;
    ixs.push(createAtaIdempotent(relayer, vault, mint, TOKEN_2022_PROGRAM), ...rt.pre, P.sessionSwap({
      sessionKey: key, relayer, treasury, vault, vaultToken, mint, side: SIDE.BUY, route: ROUTE.PUMP_FUN, feeBps: t.tier.feeBps,
      amountIn: buy, minOut, quoteOut, routeKeys: rt.routeKeys, routeData: rt.routeData, launched: true,
    }));
  }
  const cu = buy > 0n ? 420_000 : 200_000;
  // the first buy goes out as a Jito bundle (no public mempool to snipe / sandwich it) when it fits
  const { m, jito, tip } = await compileProtected(c.chain, ixs, { cu, priority: s.relayer.priorityMicroLamports, luts: [await lut(c)] }, buy > 0n ? s.relayer.jitoTipLamports : 0);
  const size = txSize(m);
  if (size > 1232) throw new ApiError(502, "too_large", `Launch transaction too large (${size} bytes); use a shorter name / ticker`);
  const ataRent = buy > 0n ? await c.chain.conn.getMinimumBalanceForRentExemption(170) : 0;
  const est = feeEstimate(m, cu, s.relayer.priorityMicroLamports) + ataRent + preLamports + tip;
  const ptx = await c.relay.park({
    kind: "launch", userId: u.id, vault: b.vault, message: Buffer.from(m.serialize()).toString("base64"), signers: [key.toBase58(), mint.toBase58()], estimateLamports: est,
    meta: { sessionKey: key.toBase58(), mint: b.mint, name: b.name.trim(), symbol: b.symbol, uri: b.uri, buy: b.buyLamports, quoteOut: quoteOut.toString(), sellBps: b.sellBps, noWithdraw: !!b.noWithdraw, jito },
  });
  return {
    tx: { id: ptx.id, message: ptx.message, signers: ptx.signers },
    quote: { createBudgetLamports: CREATE_BUDGET.toString(), buyLamports: buy.toString(), outAmount: quoteOut.toString(), minOut: minOut.toString(), feeBps: t.tier.feeBps, expiresInSec: s.swap.maxQuoteAgeSec },
  };
}

/** At submit (after the session key and the mint keypair signed). */
export async function checkLaunchSubmit(c: Ctx, p: PendingTx) {
  const s = await c.settings.get();
  if (s.pause.trading) throw paused("Trading is paused. Withdrawals keep working.");
  if (Date.now() - p.createdAt > s.swap.maxQuoteAgeSec * 1000) throw new ApiError(409, "quote_expired", "The quote expired; prepare the launch again");
}
export async function recordLaunch(c: Ctx, p: PendingTx, sig: string) {
  const m = p.meta;
  const image = await imageOf(c, m.uri).catch(() => null);
  await c.db.query(
    "INSERT INTO launches(mint, vault, user_id, name, symbol, uri, image, signature) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (mint) DO NOTHING",
    [m.mint, p.vault, p.userId, m.name, m.symbol, m.uri, image, sig]);
  await c.kv.del(`launchpage:${m.mint}`);
}
async function imageOf(c: Ctx, uri: string) {
  const id = uri.split("/").pop()!;
  const a = await asset(c, id);
  return JSON.parse(a.body.toString()).image as string;
}

// ---------------- rules: tighten (guardian), claim fees (anyone) ----------------
export async function tighten(c: Ctx, u: User, b: { vault: string; mint: string; sellBps: number; noWithdraw: boolean }) {
  const v = await ownedVault(c, u, b.vault);
  const P = c.chain.program;
  const vault = new PublicKey(b.vault), mint = new PublicKey(b.mint);
  const l = await launchState(c, mint);
  if (!l || !l.vault.equals(vault)) throw notFound("No launch of this coin from this wallet");
  if (!Number.isInteger(b.sellBps) || b.sellBps < 0 || b.sellBps > l.sellBps) throw ruleViolation("loosen", "Rules can only be tightened: the daily limit can only go down");
  if (l.noWithdraw && !b.noWithdraw) throw ruleViolation("loosen", "Rules can only be tightened: withdrawals stay locked");
  const s = await c.settings.get();
  const guardian = new PublicKey(v.guardian);
  const m = await compile(c.chain, [P.launchTighten(guardian, vault, mint, b.sellBps, !!b.noWithdraw)], { cu: 20_000, priority: s.relayer.priorityMicroLamports });
  const ptx = await c.relay.park({
    kind: "launch_tighten", userId: u.id, vault: b.vault, message: Buffer.from(m.serialize()).toString("base64"),
    signers: [guardian.toBase58()], estimateLamports: feeEstimate(m, 20_000, s.relayer.priorityMicroLamports), meta: { mint: b.mint },
  });
  return { tx: { id: ptx.id, message: ptx.message, signers: ptx.signers } };
}

/** Creator fees waiting for the vault: pump creator vault (above rent) + un-swept curve buckets of its coins. */
export async function claimable(c: Ctx, vault: PublicKey, mints: PublicKey[]) {
  const cv = launchPdas.creatorVault(vault);
  const infos = await c.chain.conn.getMultipleAccountsInfo([cv, ...mints.map((m) => pumpPdas.curve(m))], "confirmed");
  const rent0 = await c.chain.conn.getMinimumBalanceForRentExemption(0);
  let total = BigInt(Math.max(0, (infos[0]?.lamports ?? 0) - rent0));
  const sweep: PublicKey[] = [];
  infos.slice(1).forEach((ci, i) => {
    if (ci && ci.data.length >= CURVE_CREATOR_FEE + 8 && ci.data[CURVE.COMPLETE] === 0) {
      const f = rd64(ci.data, CURVE_CREATOR_FEE);
      if (f > 0n) { total += f; sweep.push(mints[i]); }
    }
  });
  return { lamports: total, sweep };
}

export async function claim(c: Ctx, u: User, b: { vault: string }) {
  await ownedVault(c, u, b.vault);
  const vault = new PublicKey(b.vault);
  const { rows } = await c.db.query("SELECT mint FROM launches WHERE vault = $1", [b.vault]);
  const cl = await claimable(c, vault, rows.map((r) => new PublicKey(r.mint)));
  if (cl.lamports <= 0n) throw bad("No creator fees to claim yet");
  const s = await c.settings.get();
  const relayer = c.chain.relayer.publicKey;
  const cv = launchPdas.creatorVault(vault);
  const sweeps = cl.sweep.slice(0, 4).map((mint) => {
    const curve = pumpPdas.curve(mint);
    return {
      programId: PUMP_FUN, data: Buffer.from(SWEEP_CREATOR_FEE),
      keys: [meta(relayer, true, true), meta(pumpPdas.global), meta(mint), meta(WSOL_MINT), meta(TOKEN_PROGRAM), meta(ATA_PROGRAM), meta(SystemProgram.programId),
        meta(curve, true), meta(ata(curve, WSOL_MINT), true), meta(cv, true), meta(ata(cv, WSOL_MINT), true), meta(pumpPdas.eventAuthority(PUMP_FUN)), meta(PUMP_FUN)],
    } as TransactionInstruction;
  });
  const sig = await c.relay.sendOwn([...sweeps, c.chain.program.launchClaim(vault)], {
    cu: 60_000 + 60_000 * sweeps.length, priority: s.relayer.priorityMicroLamports, kind: "launch_claim", vault: b.vault, userId: u.id, budget: s.relayer.dailyBudgetLamports,
  });
  c.poke(b.vault);
  return { signature: sig, lamports: cl.lamports.toString() };
}

// ---------------- read side ----------------
async function launchState(c: Ctx, mint: PublicKey): Promise<LaunchState | null> {
  const i = await c.chain.conn.getAccountInfo(c.chain.program.launchPda(mint), "confirmed");
  return i && i.owner.equals(c.chain.program.programId) && i.data[0] === 5 ? decodeLaunch(i.data) : null;
}

export async function myLaunches(c: Ctx, u: User, vaultAddr: string) {
  await ownedVault(c, u, vaultAddr);
  const vault = new PublicKey(vaultAddr);
  const { rows } = await c.db.query("SELECT * FROM launches WHERE vault = $1 ORDER BY created_at DESC", [vaultAddr]);
  const mints = rows.map((r) => new PublicKey(r.mint));
  const [cl, states] = await Promise.all([claimable(c, vault, mints), Promise.all(mints.map((m) => launchState(c, m)))]);
  return {
    claimableLamports: cl.lamports.toString(),
    items: rows.map((r, i) => ({ mint: r.mint, name: r.name, symbol: r.symbol, image: r.image, createdAt: r.created_at, rules: states[i] ? { sellBps: states[i]!.sellBps, noWithdraw: states[i]!.noWithdraw } : null })),
  };
}

const KIND_BY_TAG: Record<number, string> = { 13: "launch", 12: "trade", 7: "withdraw", 14: "tighten", 15: "claim" };

/** Public coin page: rules, what the dev moved out, the transactions. Cached 30 s. */
export async function publicLaunch(c: Ctx, mintStr: string) {
  let mint: PublicKey;
  try { mint = new PublicKey(mintStr); } catch { throw notFound(); }
  const cached = await kvJson.get<any>(c.kv, `launchpage:${mintStr}`);
  if (cached) return cached;
  const P = c.chain.program;
  const l = await launchState(c, mint);
  if (!l) throw notFound("No Enshrinc launch for this coin");
  const { rows } = await c.db.query("SELECT * FROM launches WHERE mint = $1", [mintStr]);
  const row = rows[0];
  let meta: any = {};
  if (row?.uri) meta = await asset(c, row.uri.split("/").pop()).then((a) => JSON.parse(a.body.toString())).catch(() => ({}));
  const devAta = ata(l.vault, mint, TOKEN_2022_PROGRAM);
  const [mintInfo, devTok, cfgInfo] = await c.chain.conn.getMultipleAccountsInfo([mint, devAta, P.launchCfgPda()], "confirmed");
  const supply = mintInfo ? rd64(mintInfo.data, 36) : 0n;
  // no row (launched through another API instance, or the insert was lost): name / ticker / uri from the mint's
  // Token-2022 metadata, and our hosted metadata JSON when the uri points at this API
  if (!row && mintInfo) {
    const tm = tokenMetadata(mintInfo.data);
    if (tm) {
      meta = { name: tm.name, symbol: tm.symbol };
      const id = tm.uri.startsWith(`${c.env.publicApiUrl}/l/`) ? tm.uri.split("/").pop()! : null;
      if (id) meta = { ...meta, ...(await asset(c, id).then((a) => JSON.parse(a.body.toString())).catch(() => ({}))) };
    }
  }
  const devHolding = devTok ? rd64(devTok.data, 64) : 0n;
  const cfg = cfgInfo ? decodeLaunchCfg(cfgInfo.data) : null;
  const vInfo = await c.chain.conn.getAccountInfo(l.vault, "confirmed");
  const cap = vInfo ? vInfo.data[VAULT.BUYBACK_CAP] | (vInfo.data[VAULT.BUYBACK_CAP + 1] << 8) : 0;
  const venue = await findVenue(c.chain.conn, mint).catch(() => null);
  const now = Math.floor(Date.now() / 1000);

  // every instruction that touches the launch PDA (sells, withdrawals, tighten) + the creation
  const sigs = await c.chain.conn.getSignaturesForAddress(P.launchPda(mint), { limit: 40 }, "confirmed").catch(() => []);
  const txs = sigs.length ? await c.chain.conn.getParsedTransactions(sigs.map((x) => x.signature), { maxSupportedTransactionVersion: 0, commitment: "confirmed" }).catch(() => []) : [];
  const events = txs.map((tx, i) => {
    if (!tx || tx.meta?.err) return null;
    const ours = tx.transaction.message.instructions.filter((ix: any) => ix.programId?.equals?.(P.programId) && "data" in ix);
    const tags = ours.map((ix: any) => { try { return (bs58decode(ix.data))[0]; } catch { return -1; } });
    const tag = tags.find((t) => t === 13) ?? tags.find((t) => t === 14) ?? tags.find((t) => t === 7) ?? tags.find((t) => t === 12) ?? -1;
    const bal = (arr: any[] | null | undefined) => BigInt(arr?.find((b) => b.mint === mintStr && b.owner === l.vault.toBase58())?.uiTokenAmount.amount ?? "0");
    const delta = bal(tx.meta?.postTokenBalances) - bal(tx.meta?.preTokenBalances);
    let kind = KIND_BY_TAG[tag] ?? "other";
    if (kind === "trade") kind = delta < 0n ? "sell" : "buy";
    return { signature: sigs[i].signature, time: tx.blockTime ?? null, kind, tokenDelta: delta.toString() };
  }).filter(Boolean);
  const createdTx = events.find((e: any) => e.kind === "launch");
  const out = {
    mint: mintStr, name: meta.name ?? row?.name ?? null, symbol: meta.symbol ?? row?.symbol ?? null, image: meta.image ?? row?.image ?? null,
    description: meta.description ?? "", links: { website: meta.website ?? null, twitter: meta.twitter ?? null, telegram: meta.telegram ?? null },
    devWallet: l.vault.toBase58(), creator: l.vault.toBase58(), enshrined: true,
    rules: { sellBpsPerDay: l.sellBps, noWithdraw: l.noWithdraw },
    createdAt: l.createdAt, createSignature: row?.signature ?? createdTx?.signature ?? null,
    supply: supply.toString(), devHolding: devHolding.toString(),
    sold: { today: (l.day === BigInt(Math.floor(now / 86400)) ? l.outToday : 0n).toString(), total: l.outTotal.toString(), leftToday: launchLeftToday(l, supply, now).toString() },
    buybackBps: cfg ? Math.min(cfg.bps, cap) : null,
    market: venue ? { venue: venue.kind === "curve" ? "pump.fun" : "PumpSwap", solReserves: venue.solRes.toString(), tokenReserves: venue.tokRes.toString() } : null,
    pumpUrl: `https://pump.fun/coin/${mintStr}`,
    events,
  };
  await kvJson.set(c.kv, `launchpage:${mintStr}`, out, 30);
  return out;
}

/** Token-2022 TokenMetadata extension (type 19) of a mint account: name, symbol, uri. */
export function tokenMetadata(d: Uint8Array): { name: string; symbol: string; uri: string } | null {
  if (d.length <= 166 || d[165] !== 1) return null;
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  for (let o = 166; o + 4 <= d.length;) {
    const type = dv.getUint16(o, true), len = dv.getUint16(o + 2, true);
    if (type === 19) {
      let p = o + 4 + 64;
      const str = () => { const n = dv.getUint32(p, true); const v = new TextDecoder().decode(d.subarray(p + 4, p + 4 + n)); p += 4 + n; return v; };
      try { return { name: str(), symbol: str(), uri: str() }; } catch { return null; }
    }
    if (type === 0 && len === 0) return null;
    o += 4 + len;
  }
  return null;
}

function bs58decode(s: string): Uint8Array {
  // parsed transactions return instruction data in base58
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const ch of s) { const v = A.indexOf(ch); if (v < 0) throw new Error("b58"); n = n * 58n + BigInt(v); }
  const bytes: number[] = [];
  while (n > 0n) { bytes.unshift(Number(n & 255n)); n >>= 8n; }
  for (const ch of s) { if (ch !== "1") break; bytes.unshift(0); }
  return Uint8Array.from(bytes);
}

/** Coin page HTML for link previews (X cards): the web app's index.html with the coin's OG tags. */
export async function coinPageHtml(c: Ctx, mintStr: string, visible: boolean) {
  if (!c.env.webIndexPath) throw notFound();
  let html = await readFile(c.env.webIndexPath, "utf8");
  if (!visible) return html;
  const d = await publicLaunch(c, mintStr).catch(() => null);
  if (!d) return html;
  const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
  const pct = (d.rules.sellBpsPerDay / 100).toString();
  const title = `$${d.symbol ?? ""}: dev wallet is enshrinc'd`;
  const desc = `${d.name ?? "This coin"} was launched from an Enshrinc wallet. The dev can sell at most ${pct}% of supply per day${d.rules.noWithdraw ? " and can't withdraw the tokens" : ""}. Rules are on-chain and can only get stricter.`;
  const tags = [
    `<meta property="og:title" content="${esc(title)}">`, `<meta property="og:description" content="${esc(desc)}">`,
    ...(d.image ? [`<meta property="og:image" content="${esc(d.image)}">`, `<meta name="twitter:image" content="${esc(d.image)}">`] : []),
    `<meta property="og:url" content="${esc(`${c.env.appUrl}/c/${mintStr}`)}">`, `<meta name="twitter:card" content="summary">`,
    `<meta name="twitter:title" content="${esc(title)}">`, `<meta name="twitter:description" content="${esc(desc)}">`,
  ].join("");
  html = html.replace(/<meta (property|name)="(og:[^"]+|twitter:[^"]+)"[^>]*>/g, "").replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`);
  return html.replace("</head>", `${tags}</head>`);
}

// ---------------- buyback crank (monitor loop) ----------------
/** Buy and burn $ENSHRINC with the accumulated buyback SOL once it is worth a transaction. */
export async function buybackTick(c: Ctx, o: { minLamports: number; maxLamports: number }) {
  const P = c.chain.program;
  const [cfgInfo, bbInfo] = await c.chain.conn.getMultipleAccountsInfo([P.launchCfgPda(), P.buybackPda()], "confirmed");
  if (!cfgInfo) return { skipped: "launch config not initialised" };
  const cfg = decodeLaunchCfg(cfgInfo.data);
  if (!cfg.mint) return { skipped: "CA not set: buyback SOL accrues" };
  const rent0 = await c.chain.conn.getMinimumBalanceForRentExemption(0);
  const avail = (bbInfo?.lamports ?? 0) - rent0;
  if (avail < o.minLamports) return { skipped: `buyback holds ${avail} lamports` };
  const amount = BigInt(Math.min(avail, o.maxLamports));
  const mintInfo = await c.chain.conn.getAccountInfo(cfg.mint, "confirmed");
  if (!mintInfo) return { skipped: "mint not found" };
  const mtp = mintInfo.owner;
  const venue = await findVenue(c.chain.conn, cfg.mint);
  if (!venue) return { skipped: "$ENSHRINC is not on pump.fun / PumpSwap: buyback needs a direct route" };
  const bb = P.buybackPda();
  const [bw] = P.buybackWsolPda();
  const relayer = c.chain.relayer.publicKey;
  const rt = await pumpRouter(c.chain.conn, relayer).build({ vault: bb, wsolPda: venue.kind === "curve" ? bb : bw, vaultToken: ata(bb, cfg.mint, mtp), mint: cfg.mint, tokenProgram: mtp, side: "buy", amountIn: amount, slippageBps: 200, routes: ROUTE.PUMP_FUN | ROUTE.PUMP_SWAP }, venue);
  if (!rt) return { skipped: "no direct route for this amount" };
  const minOut = minOutFor(rt.quoteOut, 200);
  const ix = P.buybackBurn({ relayer, mint: cfg.mint, mintTokenProgram: mtp, route: rt.route, amountIn: amount, minOut, routeKeys: rt.routeKeys, routeData: rt.routeData });
  const s = await c.settings.get();
  const sig = await c.relay.sendOwn([createAtaIdempotent(relayer, bb, cfg.mint, mtp), ...rt.pre, ix], { cu: 300_000, priority: s.relayer.priorityMicroLamports, kind: "buyback_burn", vault: null, userId: null, budget: s.relayer.dailyBudgetLamports });
  await c.db.query("INSERT INTO launch_buybacks(signature, lamports, tokens) VALUES ($1,$2,$3)", [sig, amount.toString(), rt.quoteOut.toString()]).catch((e) => logError(c.db, "buyback_log", e));
  return { signature: sig, lamports: amount.toString() };
}

/** Push the admin's buyback share and the $ENSHRINC CA to the on-chain launch config. */
export async function syncLaunchConfig(c: Ctx): Promise<{ signature?: string; skipped?: string }> {
  if (!c.adminKey) return { skipped: "this server does not hold the on-chain admin key" };
  const s = await c.settings.get();
  const P = c.chain.program;
  const bps = Math.min(5000, Math.round(s.launch.buybackPct * 100));
  const ca = s.token.ca ? new PublicKey(s.token.ca) : null;
  const info = await c.chain.conn.getAccountInfo(P.launchCfgPda(), "confirmed");
  if (info) {
    const cur = decodeLaunchCfg(info.data);
    if (cur.bps === bps && (!ca || (cur.mint && cur.mint.equals(ca)))) return { skipped: "already in sync" };
    if (cur.mint && ca && !cur.mint.equals(ca)) return { skipped: `on-chain CA is ${cur.mint.toBase58()} and can't change` };
  }
  // the admin key pays the config / buyback PDA rent (< 0.001 SOL); the relayer tops it up in the same tx
  const ixs: TransactionInstruction[] = [];
  const adminBal = await c.chain.conn.getBalance(c.adminKey.publicKey, "confirmed");
  if (!info && adminBal < 2_000_000) ixs.push(SystemProgram.transfer({ fromPubkey: c.chain.relayer.publicKey, toPubkey: c.adminKey.publicKey, lamports: 2_000_000 - adminBal }));
  ixs.push(P.launchAdmin(c.adminKey.publicKey, bps, ca));
  const m = await compile(c.chain, ixs, { cu: 40_000, priority: s.relayer.priorityMicroLamports });
  const { VersionedTransaction } = await import("@solana/web3.js");
  const tx = new VersionedTransaction(m);
  tx.sign([c.chain.relayer, c.adminKey]);
  return { signature: await c.relay.send(tx, { kind: "launch_admin", vault: null, userId: null, reserved: feeEstimate(m, 40_000, s.relayer.priorityMicroLamports) }) };
}
