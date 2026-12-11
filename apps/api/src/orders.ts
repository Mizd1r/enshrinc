// Limit / Take-profit / Stop-loss / Trailing-stop orders (hidden update "orders").
//
// An order lives here, not on chain. To fill it while the browser is closed, the owner trusts
// one session key to the server (sealed with AES-256-GCM under ORDERS_MASTER_KEY). That key can
// only do what any session key can: swap inside its own vault, under the rules the SHRINCS key
// signed (per-trade and daily SOL limits, allowed tokens, routes, slippage, expiry). It cannot
// move funds out; the program checks min_out, the rules and the balances before and after, as
// for every trade. Forgetting the key here, or revoking it on chain, stops every order using it.
//
// The worker polls prices (Jupiter Price, pump.fun curve / PumpSwap fallback for fresh coins)
// for the mints with active orders, and fills a triggered order exactly like a manual trade:
// quote (rules checked again) -> the key signs the exact bytes -> relayer co-signs -> Jito.
import { randomUUID, createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519";
import bs58 from "bs58";
import type { Ctx } from "./ctx.ts";
import type { User } from "./auth.ts";
import { ApiError, bad, notFound, paused, ruleViolation, limited } from "./errors.ts";
import { ownedVault } from "./vaults.ts";
import { logError } from "./db.ts";
import { decodeSession, MODE, WSOL_MINT } from "../../../packages/enshrinc-sdk/src/index.ts";

export const KINDS = ["limit_buy", "take_profit", "stop_loss", "trailing_stop"] as const;
export type Kind = (typeof KINDS)[number];
export type Status = "active" | "executing" | "filled" | "cancelled" | "failed" | "expired";
export const MAX_ACTIVE_PER_USER = 25;
export const MAX_LIFETIME_SEC = 30 * 86400;
export const MAX_ATTEMPTS = 3;

export interface Order {
  id: string; userId: number; vault: string; sessionKey: string; mint: string; kind: Kind;
  amount: bigint | null; sellBps: number | null; triggerPrice: number | null; trailBps: number | null; peakPrice: number | null; refPrice: number | null;
  slippageBps: number; groupId: string | null; status: Status; attempts: number; nextTryAt: number | null; error: string | null; signature: string | null;
  fillPrice: number | null; inAmount: string | null; outAmount: string | null; expiresAt: number; createdAt: number;
}
export const sideOf = (k: Kind) => (k === "limit_buy" ? "buy" : "sell") as "buy" | "sell";

// ---------------- pure logic ----------------

/** New peak for a trailing stop (only ever goes up). */
export const nextPeak = (o: Pick<Order, "kind" | "peakPrice">, price: number) => (o.kind === "trailing_stop" ? Math.max(o.peakPrice ?? price, price) : o.peakPrice);

/** Does `price` (USD) fire the order? Trailing stop: `o.peakPrice` must already include `price`. */
export function triggered(o: Pick<Order, "kind" | "triggerPrice" | "trailBps" | "peakPrice">, price: number): boolean {
  if (!(price > 0) || !Number.isFinite(price)) return false;
  switch (o.kind) {
    case "limit_buy": case "stop_loss": return o.triggerPrice !== null && price <= o.triggerPrice;
    case "take_profit": return o.triggerPrice !== null && price >= o.triggerPrice;
    case "trailing_stop": return o.peakPrice !== null && o.trailBps !== null && price <= o.peakPrice * (1 - o.trailBps / 10_000);
  }
}

/** The trigger price from what the user typed: an exact price, or a distance in % from the current price. */
export function resolveTrigger(kind: Kind, b: { triggerPrice?: number; triggerPct?: number }, current: number | null): number | null {
  if (kind === "trailing_stop") return null;
  if (b.triggerPrice !== undefined) {
    if (!(b.triggerPrice > 0) || !Number.isFinite(b.triggerPrice)) throw bad("Trigger price must be > 0");
    return b.triggerPrice;
  }
  if (b.triggerPct === undefined) throw bad("Give a trigger price or a % from the current price");
  if (!(b.triggerPct > 0) || !Number.isFinite(b.triggerPct)) throw bad("Trigger % must be > 0");
  if (current === null) throw new ApiError(503, "no_price", "No price for this token right now; set an exact trigger price");
  if (kind === "take_profit") return current * (1 + b.triggerPct / 100);
  if (b.triggerPct >= 100) throw bad("A price can't fall 100% or more");
  return current * (1 - b.triggerPct / 100);
}

/** Errors that will not go away by retrying: the order fails with this message. */
export function isPermanent(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  if (e.code === "rule_violation") return !["price_impact", "stealth_spread"].includes(String(e.details.rule));
  return ["not_found", "bad_request", "forbidden", "tier_limit", "key_missing"].includes(e.code);
}

// ---------------- sealed keys ----------------

const aad = (vault: string, pub: string) => Buffer.from(`enshrinc:orderkey:v1:${vault}:${pub}`);
export function masterKey(hex: string | undefined): Buffer | null {
  if (!hex) return null;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error("ORDERS_MASTER_KEY must be 64 hex chars (32 bytes)");
  return Buffer.from(hex, "hex");
}
export function sealSeed(master: Buffer, vault: string, pub: string, seed: Uint8Array) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", master, iv);
  c.setAAD(aad(vault, pub));
  const ct = Buffer.concat([c.update(seed), c.final(), c.getAuthTag()]);
  return { iv: iv.toString("base64"), ct: ct.toString("base64") };
}
export function openSeed(master: Buffer, vault: string, pub: string, s: { iv: string; ct: string }): Uint8Array {
  const raw = Buffer.from(s.ct, "base64");
  const d = createDecipheriv("aes-256-gcm", master, Buffer.from(s.iv, "base64"));
  d.setAAD(aad(vault, pub));
  d.setAuthTag(raw.subarray(raw.length - 16));
  return new Uint8Array(Buffer.concat([d.update(raw.subarray(0, raw.length - 16)), d.final()]));
}
/** base58 seed (32) or seed‖pubkey (64, wallet export format) -> seed + its public key. */
export function parseSecret(secret: string): { seed: Uint8Array; pub: string } {
  let raw: Uint8Array;
  try { raw = bs58.decode(secret.trim()); } catch { throw bad("The key is not base58"); }
  if (raw.length !== 64 && raw.length !== 32) throw bad("A session key is 64 bytes (base58)");
  const seed = new Uint8Array(raw.slice(0, 32));
  const pub = bs58.encode(ed25519.getPublicKey(seed));
  if (raw.length === 64 && pub !== bs58.encode(raw.slice(32))) throw bad("The key is corrupted");
  return { seed, pub };
}

const master = (c: Ctx) => {
  const m = masterKey(process.env.ORDERS_MASTER_KEY);
  if (!m) throw new ApiError(503, "not_configured", "Orders are not configured on this server");
  return m;
};

// ---------------- storage ----------------

const toOrder = (r: any): Order => ({
  id: r.id, userId: Number(r.user_id), vault: r.vault, sessionKey: r.session_key, mint: r.mint, kind: r.kind,
  amount: r.amount === null ? null : BigInt(r.amount), sellBps: r.sell_bps, triggerPrice: r.trigger_price, trailBps: r.trail_bps, peakPrice: r.peak_price, refPrice: r.ref_price,
  slippageBps: r.slippage_bps, groupId: r.group_id, status: r.status, attempts: r.attempts, nextTryAt: r.next_try_at ? new Date(r.next_try_at).getTime() : null,
  error: r.error, signature: r.signature, fillPrice: r.fill_price, inAmount: r.in_amount === null ? null : String(r.in_amount), outAmount: r.out_amount === null ? null : String(r.out_amount),
  expiresAt: new Date(r.expires_at).getTime(), createdAt: new Date(r.created_at).getTime(),
});

/** What the worker needs from the database (pg below; an in-memory one in the unit tests). */
export interface OrderStore {
  active(now: number): Promise<Order[]>;
  /** active -> executing, atomically; false if someone else took it or it was cancelled. */
  claim(id: string): Promise<boolean>;
  update(id: string, p: Partial<Pick<Order, "status" | "attempts" | "nextTryAt" | "error" | "signature" | "fillPrice" | "inAmount" | "outAmount" | "peakPrice">>): Promise<void>;
  /** Cancel the other active orders of a one-cancels-other group. */
  cancelGroup(groupId: string, except: string): Promise<void>;
  /** A key that no longer works: fail every active order using it. */
  failKey(vault: string, key: string, why: string): Promise<void>;
  expire(now: number): Promise<void>;
}

const COLS: Record<string, string> = { status: "status", attempts: "attempts", nextTryAt: "next_try_at", error: "error", signature: "signature", fillPrice: "fill_price", inAmount: "in_amount", outAmount: "out_amount", peakPrice: "peak_price" };
export function pgStore(c: Ctx): OrderStore {
  const q = (sql: string, a: unknown[] = []) => c.db.query(sql, a);
  return {
    async active(now) {
      const { rows } = await q("SELECT * FROM orders WHERE status = 'active' AND (next_try_at IS NULL OR next_try_at <= $1) ORDER BY created_at LIMIT 1000", [new Date(now)]);
      return rows.map(toOrder);
    },
    async claim(id) { return !!(await q("UPDATE orders SET status = 'executing', updated_at = now() WHERE id = $1 AND status = 'active'", [id])).rowCount; },
    async update(id, p) {
      const keys = Object.keys(p).filter((k) => k in COLS);
      if (!keys.length) return;
      const vals = keys.map((k) => { const v = (p as any)[k]; return k === "nextTryAt" && v !== null ? new Date(v) : v; });
      await q(`UPDATE orders SET ${keys.map((k, i) => `${COLS[k]} = $${i + 2}`).join(", ")}, updated_at = now() WHERE id = $1`, [id, ...vals]);
    },
    async cancelGroup(g, except) { await q("UPDATE orders SET status = 'cancelled', error = 'The other order of the pair filled', updated_at = now() WHERE group_id = $1 AND id <> $2 AND status = 'active'", [g, except]); },
    async failKey(vault, key, why) { await q("UPDATE orders SET status = 'failed', error = $3, updated_at = now() WHERE vault = $1 AND session_key = $2 AND status IN ('active')", [vault, key, why]); },
    async expire(now) { await q("UPDATE orders SET status = 'expired', updated_at = now() WHERE status = 'active' AND expires_at <= $1", [new Date(now)]); },
  };
}

// ---------------- worker ----------------

export interface FillResult { signature: string; inAmount: string; outAmount: string }
export interface WorkerDeps {
  store: OrderStore;
  prices(mints: string[]): Promise<Map<string, number>>;
  fill(o: Order): Promise<FillResult>;
  /** false while trading is paused or the update is off: nothing fires. */
  enabled(): Promise<boolean>;
  log(source: string, e: unknown): Promise<void>;
  /** Told about every order that filled or failed for good (Telegram notifications). */
  notify?(o: Order, r: { filled: FillResult; price: number } | { failed: string }): Promise<void>;
  now?: () => number;
}

/** One pass: expire, price the active mints, move trailing peaks, fill what fired. Returns ids filled. */
export async function tick(d: WorkerDeps): Promise<string[]> {
  if (!(await d.enabled())) return [];
  const now = (d.now ?? Date.now)();
  await d.store.expire(now);
  const list = (await d.store.active(now)).filter((o) => o.expiresAt > now);
  if (!list.length) return [];
  const prices = await d.prices([...new Set(list.map((o) => o.mint))]);
  const filled: string[] = [];
  const doneGroups = new Set<string>();
  for (const o of list) {
    const price = prices.get(o.mint);
    if (price === undefined || !(price > 0)) continue;
    if (o.groupId && doneGroups.has(o.groupId)) continue;
    const peak = nextPeak(o, price);
    if (peak !== o.peakPrice) { await d.store.update(o.id, { peakPrice: peak }); o.peakPrice = peak; }
    if (!triggered(o, price)) continue;
    if (!(await d.store.claim(o.id))) continue;
    try {
      const r = await d.fill(o);
      await d.store.update(o.id, { status: "filled", signature: r.signature, inAmount: r.inAmount, outAmount: r.outAmount, fillPrice: price, error: null });
      if (o.groupId) { doneGroups.add(o.groupId); await d.store.cancelGroup(o.groupId, o.id); }
      filled.push(o.id);
      await d.notify?.(o, { filled: r, price }).catch(() => {});
    } catch (e) {
      const msg = String((e as Error)?.message ?? e).slice(0, 300);
      if (e instanceof ApiError && e.code === "paused") { await d.store.update(o.id, { status: "active" }); continue; }
      const attempts = o.attempts + 1;
      if (isPermanent(e) || attempts >= MAX_ATTEMPTS) {
        await d.store.update(o.id, { status: "failed", attempts, error: msg });
        await d.notify?.(o, { failed: msg }).catch(() => {});
        if (e instanceof ApiError && (e.code === "key_missing" || (e.code === "not_found" && /Session key/.test(msg)) || (e.code === "rule_violation" && e.details.rule === "expired")))
          await d.store.failKey(o.vault, o.sessionKey, msg);
      } else {
        await d.store.update(o.id, { status: "active", attempts, error: msg, nextTryAt: now + 15_000 * attempts });
      }
      await d.log("orders_fill", `${o.id} ${o.kind} ${o.mint}: ${msg}`);
    }
  }
  return filled;
}

/** Raw token units of `mint` the vault holds (its own accounts + Stealth sub-wallets). */
export async function holding(c: Ctx, vault: string, mint: string): Promise<bigint> {
  const r = await c.chain.conn.getParsedTokenAccountsByOwner(new PublicKey(vault), { mint: new PublicKey(mint) }, "confirmed");
  let n = r.value.reduce((a, x) => a + BigInt(x.account.data.parsed?.info?.tokenAmount?.amount ?? 0), 0n);
  const St = await import("./stealth.ts");
  if (await St.isOn(c, vault)) n += (await St.mergeInto(c, vault)).tokens.filter((t) => t.mint === mint).reduce((a, t) => a + t.amount, 0n);
  return n;
}

export async function userById(c: Ctx, id: number): Promise<User> {
  const { rows } = await c.db.query("SELECT * FROM users WHERE id = $1", [id]);
  const o = rows[0];
  if (!o) throw notFound("User not found");
  return { id: Number(o.id), did: o.privy_did, wallet: o.wallet, wallets: o.wallet ? [o.wallet] : [], betaTier: o.beta_tier };
}

/**
 * One swap signed by a session key the owner trusted to the server: the same path as a manual
 * trade (rules checked in the quote, the key signs those exact bytes, relayer co-signs, Jito).
 * Orders and the Telegram bot both trade through here; it can only build swaps.
 * `amount` null = `sellBps` of what the vault holds (sell only).
 */
export async function tradeWithKey(c: Ctx, t: { userId: number; vault: string; sessionKey: string; mint: string; side: "buy" | "sell"; amount: bigint | null; sellBps?: number | null; slippageBps: number }): Promise<FillResult> {
  const { rows } = await c.db.query("SELECT iv, ct FROM order_keys WHERE pubkey = $1 AND vault = $2", [t.sessionKey, t.vault]);
  if (!rows[0]) throw new ApiError(404, "key_missing", "The session key was removed from the server");
  const seed = openSeed(master(c), t.vault, t.sessionKey, rows[0]);
  try {
    const u = await userById(c, t.userId);
    let amount = t.amount;
    if (amount === null) {
      if (t.side !== "sell") throw bad("Amount must be > 0");
      const held = await holding(c, t.vault, t.mint);
      amount = (held * BigInt(t.sellBps ?? 10_000)) / 10_000n;
      if (amount <= 0n) throw bad("No tokens left to sell");
    }
    const W = await import("./swap.ts");
    const St = await import("./stealth.ts");
    const A = await import("./actions.ts");
    const body = { vault: t.vault, sessionKey: t.sessionKey, mint: t.mint, side: t.side, amount: amount.toString(), slippageBps: t.slippageBps };
    const stealth = await St.isOn(c, t.vault);
    let q;
    try { q = stealth ? await St.quote(c, u, body) : await W.quote(c, u, body); } catch (e) {
      // Stealth spread the tokens over several addresses: sell the largest part now, the rest stays
      if (stealth && t.side === "sell" && e instanceof ApiError && e.details.rule === "stealth_spread" && e.details.max) q = await St.quote(c, u, { ...body, amount: String(e.details.max) });
      else throw e;
    }
    const sig = ed25519.sign(Buffer.from(q.tx.message, "base64"), seed);
    const r: any = await A.submitParked(c, u, q.tx.id, { signatures: { [t.sessionKey]: bs58.encode(sig) } });
    return { signature: r.signature, inAmount: q.quote.inAmount, outAmount: q.quote.outAmount };
  } finally { seed.fill(0); }
}

/** Fill one order like a manual trade, signed by the trusted session key. */
export const fill = (c: Ctx, o: Order): Promise<FillResult> =>
  tradeWithKey(c, { userId: o.userId, vault: o.vault, sessionKey: o.sessionKey, mint: o.mint, side: sideOf(o.kind), amount: o.amount, sellBps: o.sellBps, slippageBps: o.slippageBps });

let running = false;
export function start(c: Ctx, everyMs = 5_000) {
  // a fill cut off by a restart may or may not have landed: never retry it blindly (double buy)
  c.db.query("UPDATE orders SET status = 'failed', error = 'Interrupted while filling; check your history for the trade', updated_at = now() WHERE status = 'executing' AND updated_at < now() - interval '2 minutes'")
    .catch((e) => logError(c.db, "orders_recover", e));
  const deps: WorkerDeps = {
    store: pgStore(c),
    prices: (m) => c.market.prices(m),
    fill: (o) => fill(c, o),
    enabled: async () => { const s = await c.settings.get(); return s.features.orders !== "off" && !s.pause.trading && !!process.env.ORDERS_MASTER_KEY; },
    log: (src, e) => logError(c.db, src, e),
    notify: async (o, r) => (await import("./tgbot.ts")).notifyOrder(c, o, r),
  };
  const run = async () => {
    if (running) return;
    running = true;
    try { await tick(deps); } catch (e) { await logError(c.db, "orders_tick", e); } finally { running = false; }
  };
  const t = setInterval(run, everyMs);
  t.unref();
  return () => clearInterval(t);
}

// ---------------- API ----------------

export async function sessionOf(c: Ctx, vault: string, key: string) {
  let v: PublicKey, k: PublicKey;
  try { v = new PublicKey(vault); k = new PublicKey(key); } catch { throw bad("Bad address"); }
  const info = await c.chain.conn.getAccountInfo(c.chain.program.sessionPda(v, k), "confirmed");
  if (!info) throw notFound("Session key not found on chain (revoked?)");
  return decodeSession(info.data);
}

/** Trust a session key to the server so it can fill orders while the app is closed. */
export async function trustKey(c: Ctx, u: User, b: { vault: string; secret: string }) {
  await ownedVault(c, u, b.vault);
  const m = master(c);
  const { seed, pub } = parseSecret(b.secret);
  try {
    const sess = await sessionOf(c, b.vault, pub);
    if (Number(sess.rules.expiresAt) <= Math.floor(Date.now() / 1000)) throw ruleViolation("expired", "This session key has expired");
    const s = sealSeed(m, b.vault, pub, seed);
    await c.db.query(
      "INSERT INTO order_keys(pubkey, vault, user_id, iv, ct) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (pubkey) DO UPDATE SET iv = EXCLUDED.iv, ct = EXCLUDED.ct WHERE order_keys.vault = EXCLUDED.vault AND order_keys.user_id = EXCLUDED.user_id",
      [pub, b.vault, u.id, s.iv, s.ct],
    );
    return { key: pub };
  } finally { seed.fill(0); }
}

/** Remove a trusted key from the server; its active orders are cancelled. */
export async function forgetKey(c: Ctx, u: User, b: { vault: string; key: string }) {
  await ownedVault(c, u, b.vault);
  await c.db.query("UPDATE orders SET status = 'cancelled', error = 'Key removed from the server', updated_at = now() WHERE vault = $1 AND session_key = $2 AND status = 'active'", [b.vault, b.key]);
  await c.db.query("DELETE FROM tg_links WHERE vault = $1 AND session_key = $2 AND user_id = $3", [b.vault, b.key, u.id]);
  await c.db.query("DELETE FROM order_keys WHERE vault = $1 AND pubkey = $2 AND user_id = $3", [b.vault, b.key, u.id]);
  return { ok: true };
}

export async function trustedKeys(c: Ctx, u: User, vault: string) {
  await ownedVault(c, u, vault);
  const { rows } = await c.db.query("SELECT pubkey, created_at FROM order_keys WHERE vault = $1 ORDER BY created_at", [vault]);
  return { keys: rows.map((r: any) => ({ key: r.pubkey, since: new Date(r.created_at).toISOString() })) };
}

export interface CreateBody {
  vault: string; sessionKey: string; mint: string; kind: Kind; amount?: string; sellBps?: number;
  triggerPrice?: number; triggerPct?: number; trailBps?: number; slippageBps: number; expiresInSec?: number; ocoWith?: string;
}

/**
 * Checks what can be checked now (the key's rules for this token and size, a trigger that makes
 * sense) so a bad order fails here with a clear message, not hours later. The daily limit and the
 * balance are checked again when it fires.
 */
export async function create(c: Ctx, u: User, b: CreateBody) {
  await ownedVault(c, u, b.vault);
  const s = await c.settings.get();
  if (s.pause.trading) throw paused("Trading is paused. Withdrawals keep working.");
  if (!KINDS.includes(b.kind)) throw bad("Unknown order type");
  try { new PublicKey(b.mint); } catch { throw bad("Bad mint"); }
  if (b.mint === WSOL_MINT.toBase58()) throw bad("Pick a token other than SOL");
  const side = sideOf(b.kind);
  const { rows: kr } = await c.db.query("SELECT 1 FROM order_keys WHERE pubkey = $1 AND vault = $2", [b.sessionKey, b.vault]);
  if (!kr[0]) throw new ApiError(422, "key_missing", "Let the server use this session key for orders first");
  const sess = await sessionOf(c, b.vault, b.sessionKey);
  const r = sess.rules;
  const nowSec = Math.floor(Date.now() / 1000);
  if (Number(r.expiresAt) <= nowSec) throw ruleViolation("expired", "This session key has expired");
  if (r.mode === MODE.ALLOWLIST && !r.mints.some((m) => m.toBase58() === b.mint)) throw ruleViolation("token_not_allowed", "This token is not in the key's allowed list");
  if (!Number.isInteger(b.slippageBps) || b.slippageBps < 1 || b.slippageBps > 5000) throw bad("slippageBps must be 1..5000");
  if (b.slippageBps > r.maxSlippageBps) throw ruleViolation("slippage", `Slippage above the key's maximum (${r.maxSlippageBps / 100}%)`, { max: r.maxSlippageBps });

  let amount: bigint | null = null;
  let sellBps: number | null = null;
  if (side === "buy") {
    try { amount = BigInt(b.amount ?? "0"); } catch { throw bad("Bad amount"); }
    if (amount <= 0n) throw bad("Amount must be > 0");
    if (amount > r.perTradeLamports) throw ruleViolation("per_trade_limit", `Over the key's per-trade limit (${Number(r.perTradeLamports) / 1e9} SOL)`, { max: r.perTradeLamports.toString() });
    if (amount > r.dailyLamports) throw ruleViolation("daily_limit", `Over the key's daily limit (${Number(r.dailyLamports) / 1e9} SOL)`, { max: r.dailyLamports.toString() });
  } else if (b.amount !== undefined) {
    try { amount = BigInt(b.amount); } catch { throw bad("Bad amount"); }
    if (amount <= 0n) throw bad("Amount must be > 0");
  } else {
    sellBps = b.sellBps ?? 10_000;
    if (!Number.isInteger(sellBps) || sellBps < 1 || sellBps > 10_000) throw bad("sellBps must be 1..10000");
  }

  let trailBps: number | null = null;
  if (b.kind === "trailing_stop") {
    trailBps = b.trailBps ?? 0;
    if (!Number.isInteger(trailBps) || trailBps < 50 || trailBps > 9000) throw bad("Trailing distance must be 0.5%..90%");
  }
  const price = (await c.market.prices([b.mint]).catch(() => new Map<string, number>())).get(b.mint) ?? null;
  if (b.kind === "trailing_stop" && price === null) throw new ApiError(503, "no_price", "No price for this token right now; a trailing stop needs one to start from");
  const trigger = resolveTrigger(b.kind, b, price);

  const life = b.expiresInSec ?? 7 * 86400;
  if (!Number.isInteger(life) || life < 60 || life > MAX_LIFETIME_SEC) throw bad("Order lifetime must be 1 minute..30 days");
  const expiresAt = Math.min(nowSec + life, Number(r.expiresAt));

  const { rows: cnt } = await c.db.query("SELECT count(*)::int AS n FROM orders WHERE user_id = $1 AND status = 'active'", [u.id]);
  if (cnt[0].n >= MAX_ACTIVE_PER_USER) throw limited(`At most ${MAX_ACTIVE_PER_USER} active orders; cancel one first`);

  let groupId: string | null = null;
  if (b.ocoWith) {
    const { rows } = await c.db.query("SELECT id, group_id, vault, mint, kind FROM orders WHERE id = $1 AND user_id = $2 AND status = 'active'", [b.ocoWith, u.id]).catch(() => ({ rows: [] as any[] }));
    const o = rows[0];
    if (!o || o.vault !== b.vault || o.mint !== b.mint || o.kind === "limit_buy" || side === "buy") throw bad("ocoWith must be an active sell order of the same wallet and token");
    groupId = o.group_id ?? o.id;
    if (!o.group_id) await c.db.query("UPDATE orders SET group_id = $1 WHERE id = $1", [o.id]);
  }

  const id = randomUUID();
  await c.db.query(
    `INSERT INTO orders(id, user_id, vault, session_key, mint, kind, amount, sell_bps, trigger_price, trail_bps, peak_price, ref_price, slippage_bps, group_id, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [id, u.id, b.vault, b.sessionKey, b.mint, b.kind, amount?.toString() ?? null, sellBps, trigger, trailBps, b.kind === "trailing_stop" ? price : null, price, b.slippageBps, groupId, new Date(expiresAt * 1000)],
  );
  return view((await c.db.query("SELECT * FROM orders WHERE id = $1", [id])).rows.map(toOrder)[0]);
}

export async function cancel(c: Ctx, u: User, id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw notFound("Order not found");
  const { rows } = await c.db.query("UPDATE orders SET status = 'cancelled', updated_at = now() WHERE id = $1 AND user_id = $2 AND status = 'active' RETURNING *", [id, u.id]);
  if (!rows[0]) {
    const { rows: r2 } = await c.db.query("SELECT status FROM orders WHERE id = $1 AND user_id = $2", [id, u.id]);
    if (!r2[0]) throw notFound("Order not found");
    throw new ApiError(409, "not_active", r2[0].status === "executing" ? "This order is being filled right now" : `This order is already ${r2[0].status}`);
  }
  return view(toOrder(rows[0]));
}

export async function list(c: Ctx, u: User, vault: string, which: "active" | "done" = "active") {
  await ownedVault(c, u, vault);
  const { rows } = await c.db.query(
    which === "active"
      ? "SELECT * FROM orders WHERE vault = $1 AND status IN ('active', 'executing') ORDER BY created_at DESC LIMIT 100"
      : "SELECT * FROM orders WHERE vault = $1 AND status NOT IN ('active', 'executing') ORDER BY updated_at DESC LIMIT 100",
    [vault],
  );
  return { items: rows.map(toOrder).map(view) };
}

export const view = (o: Order) => ({
  id: o.id, vault: o.vault, sessionKey: o.sessionKey, mint: o.mint, kind: o.kind, side: sideOf(o.kind),
  amount: o.amount?.toString() ?? null, sellBps: o.sellBps, triggerPrice: o.triggerPrice, trailBps: o.trailBps, peakPrice: o.peakPrice, refPrice: o.refPrice,
  stopPrice: o.kind === "trailing_stop" && o.peakPrice !== null && o.trailBps !== null ? o.peakPrice * (1 - o.trailBps / 10_000) : null,
  slippageBps: o.slippageBps, groupId: o.groupId, status: o.status, attempts: o.attempts, error: o.error, signature: o.signature,
  fillPrice: o.fillPrice, inAmount: o.inAmount, outAmount: o.outAmount, expiresAt: new Date(o.expiresAt).toISOString(), createdAt: new Date(o.createdAt).toISOString(),
});
