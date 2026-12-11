// Lend your bag (hidden update "lend"): an owner funds a mandate (a separate on-chain trading
// account, PDA ["mandate", vault, trader_key]) under terms signed with SHRINCS: amount, session
// rules, term, trader's share of profit above the high-water mark, payout address. The trader
// trades it with the session key through the relayer; the program pays the trader's share only
// when no position is open (realized profit). The owner closes any time; SOL returns to the vault
// at once, open positions are swept to the vault's token accounts.
//
// Two ways to start a mandate:
//  - invite link: the owner's browser generates the trader key; the secret travels in the link's
//    #fragment (never sent to us). The trader opens it, proves the key (ed25519 over a challenge)
//    and the mandate is linked to their account.
//  - request: an owner asks a trader with a public profile; the trader accepts, their browser
//    generates the key and sends only the public key; the owner then signs and funds with it.
//
// PnL: open positions are valued at liquidation value: what selling the whole position now would
// actually return (router quote incl. price impact). No route = 0. Snapshots every few minutes give
// the drawdown series.
import { PublicKey } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519";
import bs58 from "bs58";
import type { Ctx } from "./ctx.ts";
import type { User } from "./auth.ts";
import { ApiError, bad, forbidden, notFound, ruleViolation } from "./errors.ts";
import { ownedVault } from "./vaults.ts";
import { compile, feeEstimate, type PendingTx } from "./chain.ts";
import { classify, newSignatures } from "./indexer.ts";
import { logError } from "./db.ts";
import {
  ata, createAtaIdempotent, decodeMandate, mandateDue, rulesFromJson, rulesToJson, DISC, MANDATE, MAX_SHARE_BPS, ROUTE, TOKEN_PROGRAM,
  type MandateState, type OwnerAction,
} from "../../../packages/enshrinc-sdk/src/index.ts";

const now = () => Math.floor(Date.now() / 1000);
const HANDLE = /^[a-z0-9_]{3,20}$/;

// ---------------- trader profiles ----------------
export async function getProfile(c: Ctx, u: User) {
  const { rows } = await c.db.query("SELECT * FROM trader_profiles WHERE user_id = $1", [u.id]);
  return { profile: rows[0] ? profileJson(rows[0]) : null, defaultPayout: u.wallet };
}
const profileJson = (r: any) => ({ handle: r.handle, bio: r.bio, payout: r.payout, public: r.public, accepting: r.accepting, createdAt: new Date(r.created_at).toISOString() });

export async function saveProfile(c: Ctx, u: User, b: { handle: string; bio?: string; payout?: string; public: boolean; accepting: boolean }) {
  const handle = String(b.handle ?? "").toLowerCase();
  if (!HANDLE.test(handle)) throw bad("Handle: 3-20 characters, a-z 0-9 _");
  const bio = String(b.bio ?? "").trim();
  if (bio.length > 280) throw bad("Bio: up to 280 characters");
  const payout = b.payout || u.wallet;
  if (!payout) throw bad("Payout address required");
  try { new PublicKey(payout); } catch { throw bad("Bad payout address"); }
  try {
    const { rows } = await c.db.query(
      `INSERT INTO trader_profiles(user_id, handle, bio, payout, public, accepting) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (user_id) DO UPDATE SET handle = $2, bio = $3, payout = $4, public = $5, accepting = $6, updated_at = now() RETURNING *`,
      [u.id, handle, bio, payout, !!b.public, !!b.accepting && !!b.public]);
    return { profile: profileJson(rows[0]) };
  } catch (e: any) {
    if (e?.code === "23505") throw new ApiError(409, "taken", "This handle is taken");
    throw e;
  }
}

// ---------------- showcase ----------------
/** Per-trader totals over their mandates, from the latest snapshot of each (cheap; live values on the mandate page). */
export async function traders(c: Ctx, q: { sort?: string } = {}) {
  const { rows } = await c.db.query(
    `SELECT p.handle, p.bio, p.accepting, p.created_at,
       COUNT(m.address) AS mandates, COUNT(m.address) FILTER (WHERE m.closed_at IS NULL) AS active,
       COALESCE(SUM(m.deposit), 0) AS deposit, COALESCE(SUM(m.last_equity + m.last_paid - m.deposit), 0) AS pnl,
       COALESCE(SUM(m.volume), 0) AS volume, COALESCE(SUM(m.trades), 0) AS trades, COALESCE(MAX(m.max_dd_bps), 0) AS max_dd_bps
     FROM trader_profiles p LEFT JOIN mandates m ON m.trader_user_id = p.user_id
     WHERE p.public GROUP BY p.user_id ORDER BY p.created_at LIMIT 200`);
  const items = rows.map(traderRow);
  const key = q.sort === "volume" ? "volumeLamports" : q.sort === "drawdown" ? "maxDrawdownPct" : "pnlPct";
  items.sort((a: any, b: any) => key === "maxDrawdownPct" ? a[key] - b[key] : Number(b[key]) - Number(a[key]));
  return { items };
}
const traderRow = (r: any) => {
  const dep = Number(r.deposit), pnl = Number(r.pnl);
  return {
    handle: r.handle, bio: r.bio, accepting: r.accepting, since: new Date(r.created_at).toISOString(), mandates: Number(r.mandates), active: Number(r.active),
    depositLamports: String(r.deposit), pnlLamports: String(Math.round(pnl)), pnlPct: dep > 0 ? Math.round((pnl / dep) * 10_000) / 100 : 0,
    volumeLamports: String(r.volume), trades: Number(r.trades), maxDrawdownPct: Number(r.max_dd_bps) / 100,
  };
};

export async function trader(c: Ctx, handle: string) {
  const { rows } = await c.db.query(
    `SELECT p.*, COUNT(m.address) AS mandates, COUNT(m.address) FILTER (WHERE m.closed_at IS NULL) AS active,
       COALESCE(SUM(m.deposit), 0) AS deposit, COALESCE(SUM(m.last_equity + m.last_paid - m.deposit), 0) AS pnl,
       COALESCE(SUM(m.volume), 0) AS volume, COALESCE(SUM(m.trades), 0) AS trades, COALESCE(MAX(m.max_dd_bps), 0) AS max_dd_bps
     FROM trader_profiles p LEFT JOIN mandates m ON m.trader_user_id = p.user_id
     WHERE p.handle = $1 AND p.public GROUP BY p.user_id`, [String(handle).toLowerCase()]);
  if (!rows[0]) throw notFound("No such trader");
  const ms = await c.db.query("SELECT * FROM mandates WHERE trader_user_id = $1 ORDER BY created_at DESC LIMIT 50", [rows[0].user_id]);
  return { trader: traderRow(rows[0]), mandates: ms.rows.map((m) => publicMandate(m)) };
}
/** What anyone may see about a mandate on the showcase: performance, not the owner. */
const publicMandate = (m: any) => {
  const dep = Number(m.deposit), pnl = Number(m.last_equity) + Number(m.last_paid) - dep;
  return {
    address: m.address, shareBps: m.share_bps, depositLamports: String(m.deposit), pnlLamports: String(Math.round(pnl)), pnlPct: dep > 0 ? Math.round((pnl / dep) * 10_000) / 100 : 0,
    volumeLamports: String(m.volume), trades: Number(m.trades), maxDrawdownPct: Number(m.max_dd_bps) / 100, open: m.closed_at === null,
    createdAt: new Date(m.created_at).toISOString(), closedAt: m.closed_at ? new Date(m.closed_at).toISOString() : null,
  };
};

// ---------------- requests (owner -> trader with a public profile) ----------------
export interface RequestBody { vault: string; trader: string; amount: string; shareBps: number; rules: any; note?: string }
export async function createRequest(c: Ctx, u: User, b: RequestBody) {
  await ownedVault(c, u, b.vault);
  const { rows } = await c.db.query("SELECT * FROM trader_profiles WHERE handle = $1 AND public", [String(b.trader).toLowerCase()]);
  const t = rows[0];
  if (!t) throw notFound("No such trader");
  if (!t.accepting) throw ruleViolation("not_accepting", "This trader is not taking requests right now");
  if (Number(t.user_id) === u.id) throw bad("You cannot lend to yourself");
  const terms = checkTerms(b.amount, b.shareBps, b.rules);
  const note = String(b.note ?? "").trim().slice(0, 280);
  const id = crypto.randomUUID();
  await c.db.query(
    `INSERT INTO lend_requests(id, owner_user_id, vault, trader_user_id, amount, share_bps, rules, note, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending')`,
    [id, u.id, b.vault, t.user_id, terms.amount.toString(), terms.shareBps, JSON.stringify(rulesToJson(terms.rules)), note]);
  return { request: await requestJson(c, id) };
}

function checkTerms(amount: string, shareBps: number, rules: any) {
  let a: bigint;
  try { a = BigInt(String(amount)); } catch { throw bad("Bad amount"); }
  if (a <= 0n) throw bad("Amount must be > 0");
  if (!Number.isInteger(shareBps) || shareBps < 0 || shareBps > MAX_SHARE_BPS) throw bad(`Trader's share: 0-${MAX_SHARE_BPS / 100}%`);
  let r;
  try { r = rulesFromJson(rules); } catch { throw bad("Bad rules"); }
  if (Number(r.expiresAt) <= now()) throw bad("The term must end in the future");
  return { amount: a, shareBps, rules: r };
}

async function requestJson(c: Ctx, id: string) {
  const { rows } = await c.db.query(
    `SELECT r.*, p.handle AS trader_handle, p.payout AS trader_payout FROM lend_requests r JOIN trader_profiles p ON p.user_id = r.trader_user_id WHERE r.id = $1`, [id]);
  const r = rows[0];
  if (!r) throw notFound("No such request");
  return {
    id: r.id, vault: r.vault, trader: r.trader_handle, payout: r.trader_payout, amount: String(r.amount), shareBps: r.share_bps, rules: r.rules, note: r.note,
    status: r.status, traderKey: r.trader_key, mandate: r.mandate, createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString(),
  };
}

export async function listRequests(c: Ctx, u: User) {
  const { rows } = await c.db.query(
    "SELECT id, owner_user_id FROM lend_requests WHERE (owner_user_id = $1 OR trader_user_id = $1) AND status IN ('pending','accepted') ORDER BY created_at DESC LIMIT 100", [u.id]);
  const out = { outgoing: [] as any[], incoming: [] as any[] };
  for (const r of rows) (Number(r.owner_user_id) === u.id ? out.outgoing : out.incoming).push(await requestJson(c, r.id));
  return out;
}

/** Trader accepts: their browser generated the session key and sends only its public key. */
export async function answerRequest(c: Ctx, u: User, id: string, b: { accept: boolean; key?: string }) {
  const { rows } = await c.db.query("SELECT * FROM lend_requests WHERE id = $1", [id]);
  const r = rows[0];
  if (!r) throw notFound("No such request");
  const owner = Number(r.owner_user_id) === u.id, trader = Number(r.trader_user_id) === u.id;
  if (!owner && !trader) throw notFound("No such request");
  if (r.status !== "pending" && !(owner && r.status === "accepted" && !b.accept)) throw new ApiError(409, "stale", `Request is ${r.status}`);
  if (!b.accept) {
    await c.db.query("UPDATE lend_requests SET status = $2, updated_at = now() WHERE id = $1", [id, owner ? "cancelled" : "declined"]);
    return { request: await requestJson(c, id) };
  }
  if (!trader) throw forbidden("Only the trader accepts");
  let key: PublicKey;
  try { key = new PublicKey(String(b.key)); } catch { throw bad("Bad key"); }
  await c.db.query("UPDATE lend_requests SET status = 'accepted', trader_key = $2, updated_at = now() WHERE id = $1", [id, key.toBase58()]);
  return { request: await requestJson(c, id) };
}

// ---------------- creating a mandate (SHRINCS action "create_mandate") ----------------
/** Called from actions.prepare: readable checks before the owner signs (the program enforces the rest). */
export async function checkCreate(c: Ctx, u: User, vault: string, a: Extract<OwnerAction, { kind: "create_mandate" }>, raw: any) {
  checkTerms(a.amount.toString(), a.shareBps, rulesToJson(a.rules));
  if (raw.requestId) {
    const { rows } = await c.db.query("SELECT r.*, p.payout FROM lend_requests r JOIN trader_profiles p ON p.user_id = r.trader_user_id WHERE r.id = $1", [String(raw.requestId)]);
    const r = rows[0];
    if (!r || Number(r.owner_user_id) !== u.id || r.vault !== vault) throw notFound("No such request");
    if (r.status !== "accepted") throw new ApiError(409, "stale", "The trader has not accepted this request yet");
    if (r.trader_key !== a.key.toBase58() || r.payout !== a.payout.toBase58()) throw bad("Key or payout differ from the accepted request");
  }
  const P = c.chain.program;
  const v = new PublicKey(vault);
  const [vi, mi] = await c.chain.conn.getMultipleAccountsInfo([v, P.mandatePda(v, a.key)], "confirmed");
  if (mi) throw new ApiError(409, "exists", "A mandate with this key already exists");
  const rent = await c.chain.conn.getMinimumBalanceForRentExemption(MANDATE.LEN);
  const vrent = await c.chain.conn.getMinimumBalanceForRentExemption(vi?.data.length ?? 144);
  if (!vi || BigInt(vi.lamports - vrent - rent) < a.amount) throw bad(`Not enough SOL in the wallet (the mandate also holds ${rent / 1e9} SOL rent, returned on close)`);
}

/** Called from actions.finish once the mandate is on chain. */
export async function recordCreate(c: Ctx, u: User, vault: string, a: Extract<OwnerAction, { kind: "create_mandate" }>, raw: any, sig: string) {
  const P = c.chain.program;
  const md = P.mandatePda(new PublicKey(vault), a.key).toBase58();
  let traderUser: number | null = null;
  if (raw.requestId) {
    const { rows } = await c.db.query("UPDATE lend_requests SET status = 'funded', mandate = $2, updated_at = now() WHERE id = $1 RETURNING trader_user_id", [String(raw.requestId), md]);
    traderUser = rows[0] ? Number(rows[0].trader_user_id) : null;
  }
  await c.db.query(
    `INSERT INTO mandates(address, vault, owner_user_id, trader_user_id, trader_key, payout, share_bps, deposit, rules, request_id, created_sig, last_equity)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$8) ON CONFLICT (address) DO NOTHING`,
    [md, vault, u.id, traderUser, a.key.toBase58(), a.payout.toBase58(), a.shareBps, a.amount.toString(), JSON.stringify(rulesToJson(a.rules)), raw.requestId ?? null, sig]);
  return md;
}

// ---------------- invite link: the trader proves the key ----------------
export const claimMessage = (mandate: string, userId: number) => `enshrinc:lend:claim:${mandate}:${userId}`;

export async function claim(c: Ctx, u: User, address: string, b: { signature: string }) {
  const m = await row(c, address);
  if (m.trader_user_id !== null && Number(m.trader_user_id) !== u.id) throw new ApiError(409, "claimed", "Another account already joined this mandate");
  if (Number(m.owner_user_id) === u.id) throw bad("This is your own mandate");
  let ok = false;
  try { ok = ed25519.verify(bs58.decode(b.signature), new TextEncoder().encode(claimMessage(address, u.id)), new PublicKey(m.trader_key).toBytes()); } catch { ok = false; }
  if (!ok) throw new ApiError(422, "bad_signature", "This link's key does not match the mandate");
  await c.db.query("UPDATE mandates SET trader_user_id = $2 WHERE address = $1", [address, u.id]);
  return { mandate: await view(c, u, address) };
}

// ---------------- reading ----------------
/** Invite link preview (no login): terms only. */
export async function invite(c: Ctx, address: string) {
  const m = await row(c, address);
  return {
    address, shareBps: m.share_bps, depositLamports: String(m.deposit), rules: m.rules, joined: m.trader_user_id !== null, open: m.closed_at === null,
    traderKey: m.trader_key, payout: m.payout, createdAt: new Date(m.created_at).toISOString(),
  };
}
export async function ownerOf(c: Ctx, u: User, address: string) {
  const m = await row(c, address);
  if (role(m, u) !== "owner") throw notFound("No such mandate");
  return m;
}
async function row(c: Ctx, address: string) {
  const { rows } = await c.db.query("SELECT * FROM mandates WHERE address = $1", [address]);
  if (!rows[0]) throw notFound("No such mandate");
  return rows[0];
}
const role = (m: any, u: User) => (Number(m.owner_user_id) === u.id ? "owner" : m.trader_user_id !== null && Number(m.trader_user_id) === u.id ? "trader" : null);

interface Live {
  state: MandateState | null; solEquity: bigint; positions: { mint: string; amount: string; decimals: number | null; liquidationLamports: string; tokenProgram: string }[];
  equity: bigint; due: bigint;
}

/** Live on-chain state with positions at liquidation value (cached 30 s per mandate). */
async function live(c: Ctx, address: string): Promise<Live> {
  const hit = liveCache.get(address);
  if (hit && Date.now() - hit.at < 10_000) return hit.v;
  const pk = new PublicKey(address);
  const info = await c.chain.conn.getAccountInfo(pk, "confirmed");
  if (!info || info.data[0] !== DISC.MANDATE) {
    const v = { state: null, solEquity: 0n, positions: [], equity: 0n, due: 0n };
    liveCache.set(address, { at: Date.now(), v });
    return v;
  }
  const st = decodeMandate(info.data);
  const rent = BigInt(await c.chain.conn.getMinimumBalanceForRentExemption(MANDATE.LEN));
  const solEquity = BigInt(info.lamports) - rent;
  const positions: Live["positions"] = [];
  let liq = 0n;
  for (const mint of st.positions) {
    const mi = await c.chain.conn.getAccountInfo(mint, "confirmed");
    const tp = mi?.owner ?? TOKEN_PROGRAM;
    const bal = await c.chain.conn.getTokenAccountBalance(ata(pk, mint, tp), "confirmed").catch(() => null);
    const amount = BigInt(bal?.value.amount ?? "0");
    let v = 0n;
    if (amount > 0n) {
      try {
        const [wsol] = c.chain.program.wsolPda(pk);
        const r = await c.router.build({ vault: pk, wsolPda: wsol, vaultToken: ata(pk, mint, tp), mint, tokenProgram: tp, side: "sell", amountIn: amount, slippageBps: 100, routes: ROUTE.ALL });
        v = r.quoteOut;
      } catch { v = 0n; } // no route: nothing realizable
    }
    liq += v;
    positions.push({ mint: mint.toBase58(), amount: amount.toString(), decimals: bal?.value.decimals ?? null, liquidationLamports: v.toString(), tokenProgram: tp.toBase58() });
  }
  const due = st.positions.length === 0 && !st.closed ? mandateDue(solEquity, st.hwm, st.shareBps) : 0n;
  const v = { state: st, solEquity, positions, equity: solEquity + liq, due };
  liveCache.set(address, { at: Date.now(), v });
  return v;
}
const liveCache = new Map<string, { at: number; v: Live }>();
/** A trade of this mandate just landed: the next read goes to the chain. */
export const forget = (address: string) => { liveCache.delete(address); };

/** Max drawdown (bps) of the performance series equity + paid. */
async function drawdownBps(c: Ctx, address: string) {
  const { rows } = await c.db.query("SELECT equity, paid FROM mandate_snapshots WHERE mandate = $1 ORDER BY at", [address]);
  let peak = 0, dd = 0;
  for (const r of rows) {
    const v = Number(r.equity) + Number(r.paid);
    peak = Math.max(peak, v);
    if (peak > 0) dd = Math.max(dd, (peak - v) / peak);
  }
  return Math.round(dd * 10_000);
}

export async function view(c: Ctx, u: User, address: string) {
  const m = await row(c, address);
  const r = role(m, u);
  if (!r) throw notFound("No such mandate");
  const l = m.closed_at ? null : await live(c, address);
  const st = l?.state ?? null;
  const deposit = BigInt(m.deposit);
  const equity = l?.state ? l.equity : BigInt(m.last_equity);
  const paid = st ? st.paid : BigInt(m.last_paid);
  const pnl = equity + paid - deposit;
  const series = await c.db.query("SELECT extract(epoch from at)::bigint AS t, equity, paid FROM mandate_snapshots WHERE mandate = $1 ORDER BY at DESC LIMIT 500", [address]);
  const rules = st ? rulesToJson(st.rules) : m.rules;
  return {
    address, role: r, vault: r === "owner" ? m.vault : null, traderKey: m.trader_key, payout: m.payout, shareBps: m.share_bps,
    depositLamports: deposit.toString(), rules, createdAt: new Date(m.created_at).toISOString(),
    open: !m.closed_at && !!st && !st.closed, closedAt: m.closed_at ? new Date(m.closed_at).toISOString() : null, expired: Number(rules.expiresAt) <= now(),
    joined: m.trader_user_id !== null,
    solEquityLamports: (l?.solEquity ?? 0n).toString(), positions: l?.positions ?? [], equityLamports: equity.toString(),
    hwmLamports: (st?.hwm ?? 0n).toString(), paidLamports: paid.toString(), dueLamports: (l?.due ?? 0n).toString(),
    pnlLamports: pnl.toString(), pnlPct: deposit > 0n ? Math.round((Number(pnl) / Number(deposit)) * 10_000) / 100 : 0,
    ownerPnlLamports: (equity - deposit).toString(),
    volumeLamports: (st?.volume ?? BigInt(m.volume)).toString(), trades: Number(st?.trades ?? m.trades),
    maxDrawdownPct: (await drawdownBps(c, address)) / 100,
    spentTodayLamports: st && st.day === BigInt(Math.floor(now() / 86400)) ? st.spentToday.toString() : "0",
    series: series.rows.reverse().map((x) => ({ t: Number(x.t), equity: String(x.equity), paid: String(x.paid) })),
  };
}

export async function mine(c: Ctx, u: User) {
  const { rows } = await c.db.query("SELECT * FROM mandates WHERE owner_user_id = $1 OR trader_user_id = $1 ORDER BY created_at DESC LIMIT 100", [u.id]);
  const out = { lent: [] as any[], trading: [] as any[] };
  for (const m of rows) {
    const p = { ...publicMandate(m), role: role(m, u), traderKey: m.trader_key, payout: m.payout, joined: m.trader_user_id !== null, expiresAt: Number(m.rules.expiresAt) };
    (p.role === "owner" ? out.lent : out.trading).push(p);
  }
  return out;
}

export async function history(c: Ctx, u: User, address: string) {
  const m = await row(c, address);
  if (!role(m, u)) throw notFound("No such mandate");
  await indexMandate(c, address).catch((e) => logError(c.db, "lend_index", e));
  const { rows } = await c.db.query("SELECT * FROM events WHERE vault = $1 ORDER BY COALESCE(block_time, created_at) DESC, id DESC LIMIT 100", [address]);
  return {
    items: rows.map((r) => ({
      id: Number(r.id), kind: r.kind, ok: r.ok, signature: r.sig, mint: r.mint, amount: r.amount, solAmount: r.sol_amount, side: r.side, fee: r.fee,
      error: r.error, time: new Date(r.block_time ?? r.created_at).toISOString(),
    })),
  };
}

/** Trades of a mandate: the indexer's classifier with the mandate as the trading account. */
export async function indexMandate(c: Ctx, address: string) {
  const { rows } = await c.db.query("SELECT index_cursor FROM mandates WHERE address = $1", [address]);
  const { sigs } = await newSignatures(c.chain.conn, new PublicKey(address), rows[0]?.index_cursor ?? undefined, 500, 4);
  if (!sigs.length) return;
  const pid = c.chain.program.programId.toBase58();
  for (const s of [...sigs].reverse()) {
    const tx = await c.chain.conn.getParsedTransaction(s.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    if (!tx) continue;
    for (const e of classify(tx, address, pid)) {
      if (e.kind !== "swap" && e.kind !== "rejected") continue;
      await c.db.query(
        `INSERT INTO events(vault, sig, ix, kind, ok, mint, amount, sol_amount, side, fee, session_key, error, slot, block_time)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, to_timestamp($14)) ON CONFLICT DO NOTHING`,
        [address, s.signature, e.ix, e.kind, e.ok, e.mint ?? null, e.amount ?? null, e.solAmount ?? null, e.side ?? null, e.fee ?? null, e.sessionKey ?? null, e.error ?? null,
          tx.slot, tx.blockTime ?? now()]);
    }
  }
  await c.db.query("UPDATE mandates SET index_cursor = $2 WHERE address = $1", [address, sigs[0].signature]);
}

// ---------------- trading (trader) ----------------
export async function quote(c: Ctx, u: User, address: string, b: { sessionKey: string; mint: string; side: "buy" | "sell"; amount: string; slippageBps: number }) {
  const m = await row(c, address);
  if (role(m, u) !== "trader") throw notFound("No such mandate");
  if (m.closed_at) throw ruleViolation("closed", "This mandate is closed");
  if (b.sessionKey !== m.trader_key) throw bad("Wrong key for this mandate");
  const { quote: q } = await import("./swap.ts");
  const o = (await c.db.query("SELECT id, privy_did, wallet, beta_tier FROM users WHERE id = $1", [m.owner_user_id])).rows[0];
  const owner: User = { id: Number(o.id), did: o.privy_did, wallet: o.wallet, wallets: o.wallet ? [o.wallet] : [], betaTier: o.beta_tier };
  return q(c, u, { vault: m.vault, ...b }, new PublicKey(address), owner);
}

/** Pay the trader's due share (trader or owner asks; the relayer pays the fee). */
export async function settle(c: Ctx, u: User, address: string) {
  const m = await row(c, address);
  if (!role(m, u)) throw notFound("No such mandate");
  liveCache.delete(address);
  const l = await live(c, address);
  if (!l.state || l.state.closed) throw ruleViolation("closed", "This mandate is closed");
  if (l.state.positions.length) throw ruleViolation("positions_open", "Close all positions first: the share is paid only from realized profit");
  if (l.due <= 0n) throw ruleViolation("nothing_due", "Nothing is due: the mandate is not above its high-water mark");
  const s = await c.settings.get();
  const sig = await c.relay.sendOwn([c.chain.program.mandateSettle(new PublicKey(address), new PublicKey(m.payout))], {
    cu: 20_000, priority: s.relayer.priorityMicroLamports, kind: "lend_settle", vault: m.vault, userId: u.id, budget: s.relayer.dailyBudgetLamports,
  });
  liveCache.delete(address);
  await snapshot(c, address).catch(() => {});
  return { signature: sig, paidLamports: l.due.toString() };
}

// ---------------- closing (owner: guardian signs) ----------------
export async function close(c: Ctx, u: User, address: string) {
  const m = await row(c, address);
  if (role(m, u) !== "owner") throw notFound("No such mandate");
  if (m.closed_at) throw new ApiError(409, "closed", "Already closed");
  const v = await ownedVault(c, u, m.vault);
  const s = await c.settings.get();
  const guardian = new PublicKey(v.guardian);
  // freeze the final numbers at the moment of closing (positions at liquidation value)
  liveCache.delete(address);
  const l = await live(c, address);
  const ix = c.chain.program.mandateClose(guardian, new PublicKey(m.vault), new PublicKey(address), new PublicKey(m.payout));
  const msg = await compile(c.chain, [ix], { cu: 30_000, priority: s.relayer.priorityMicroLamports });
  const ptx = await c.relay.park({
    kind: "lend_close", userId: u.id, vault: m.vault, message: Buffer.from(msg.serialize()).toString("base64"), signers: [guardian.toBase58()],
    estimateLamports: feeEstimate(msg, 30_000, s.relayer.priorityMicroLamports), meta: { mandate: address, equity: l.equity.toString(), paid: (l.state?.paid ?? 0n).toString(), volume: (l.state?.volume ?? 0n).toString(), trades: Number(l.state?.trades ?? 0) },
  });
  return { tx: { id: ptx.id, message: ptx.message, signers: ptx.signers }, positions: l.positions.length };
}

/** After the close tx landed: record the final numbers, move positions to the vault. */
export async function afterClose(c: Ctx, p: PendingTx) {
  const address = String(p.meta.mandate);
  await finalize(c, address, String(p.meta.equity), String(p.meta.paid), String(p.meta.volume), Number(p.meta.trades));
  liveCache.delete(address);
  await sweep(c, address).catch((e) => logError(c.db, "lend_sweep", e));
}

/** Final numbers of a closed mandate (the account itself is gone once swept). */
async function finalize(c: Ctx, address: string, equity: string, paid: string, volume: string, trades: number) {
  await c.db.query("INSERT INTO mandate_snapshots(mandate, equity, paid) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [address, equity, paid]);
  await c.db.query("UPDATE mandates SET closed_at = now(), last_equity = $2, last_paid = $3, volume = $4, trades = $5, max_dd_bps = $6 WHERE address = $1",
    [address, equity, paid, volume, trades, await drawdownBps(c, address)]);
}

/** Move every remaining position of a closed mandate to the vault (permissionless; relayer pays). */
export async function sweep(c: Ctx, address: string) {
  const m = await row(c, address);
  const pk = new PublicKey(address), vault = new PublicKey(m.vault);
  const s = await c.settings.get();
  for (let i = 0; i < 10; i++) {
    const info = await c.chain.conn.getAccountInfo(pk, "confirmed");
    if (!info || info.data[0] !== DISC.MANDATE) return { done: true };
    const st = decodeMandate(info.data);
    if (!st.closed) return { done: false };
    if (!st.positions.length) return { done: true };
    const mint = st.positions[0];
    const mi = await c.chain.conn.getAccountInfo(mint, "confirmed");
    const tp = mi?.owner ?? TOKEN_PROGRAM;
    const relayer = c.chain.relayer.publicKey;
    // right after the close a load-balanced RPC may still simulate on a node that has not seen it
    // (MANDATE_CLOSED in preflight): a rejected preflight costs nothing, so retry a few times
    for (let t = 0; ; t++) {
      try {
        await c.relay.sendOwn([createAtaIdempotent(relayer, vault, mint, tp), c.chain.program.mandateSweep(pk, vault, mint, tp)], {
          cu: 60_000, priority: s.relayer.priorityMicroLamports, kind: "lend_sweep", vault: m.vault, userId: null, budget: s.relayer.dailyBudgetLamports,
        });
        break;
      } catch (e) {
        if (!(e instanceof ApiError && e.code === "tx_rejected") || t >= 5) throw e;
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    c.poke(m.vault);
  }
  return { done: false };
}

// ---------------- background: snapshots, expiry ----------------
export async function snapshot(c: Ctx, address: string) {
  liveCache.delete(address);
  const l = await live(c, address);
  if (!l.state) return;
  await c.db.query("INSERT INTO mandate_snapshots(mandate, equity, paid) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [address, l.equity.toString(), l.state.paid.toString()]);
  const dd = await drawdownBps(c, address);
  await c.db.query("UPDATE mandates SET last_equity = $2, last_paid = $3, volume = $4, trades = $5, max_dd_bps = $6 WHERE address = $1",
    [address, l.equity.toString(), l.state.paid.toString(), l.state.volume.toString(), Number(l.state.trades), dd]);
}

/** Every few minutes: snapshot open mandates; close expired ones (anyone may) and sweep them. */
export async function tick(c: Ctx) {
  const { rows } = await c.db.query("SELECT address, rules, vault, payout FROM mandates WHERE closed_at IS NULL ORDER BY created_at LIMIT 200");
  const s = await c.settings.get();
  for (const m of rows) {
    try {
      await snapshot(c, m.address);
      if (Number(m.rules.expiresAt) <= now()) {
        const l = await live(c, m.address);
        if (!l.state) { await c.db.query("UPDATE mandates SET closed_at = now() WHERE address = $1", [m.address]); continue; }
        const relayer = c.chain.relayer.publicKey;
        await c.relay.sendOwn([c.chain.program.mandateClose(relayer, new PublicKey(m.vault), new PublicKey(m.address), new PublicKey(m.payout), false)], {
          cu: 30_000, priority: s.relayer.priorityMicroLamports, kind: "lend_close", vault: m.vault, userId: null, budget: s.relayer.dailyBudgetLamports,
        });
        await finalize(c, m.address, l.equity.toString(), l.state.paid.toString(), l.state.volume.toString(), Number(l.state.trades));
        await sweep(c, m.address);
        c.poke(m.vault);
      }
    } catch (e) { await logError(c.db, "lend_tick", e); }
  }
}

export function start(c: Ctx, everyMs = 5 * 60_000) {
  // runs even when the feature is switched off: expired mandates still go back to their owners
  const run = () => tick(c).catch((e) => logError(c.db, "lend_tick", e));
  const t = setInterval(run, everyMs);
  t.unref();
  return () => clearInterval(t);
}
