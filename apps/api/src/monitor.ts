// Monitoring for the admin panel and alerts to the admin (Telegram and/or a webhook).
// Numbers come from our own tables (indexed events, relayer txs, logged errors) plus a few
// live RPC reads (relayer and treasury balances, on-chain config).
import type { Connection } from "@solana/web3.js";
import { PublicKey } from "@solana/web3.js";
import { decodeConfig, type ConfigState } from "../../../packages/enshrinc-sdk/src/index.ts";
import type { Ctx } from "./ctx.ts";
import type { Db } from "./db.ts";

export const RANGES = { "24h": 24, "7d": 24 * 7, "30d": 24 * 30 } as const;
export type Range = keyof typeof RANGES;

/** On-chain Config (admin, treasury, relayer, paused). null = not initialized. */
export async function onchainConfig(c: Ctx): Promise<ConfigState | null> {
  const acc = await c.chain.conn.getAccountInfo(c.chain.program.configPda(), "confirmed");
  return acc ? decodeConfig(acc.data) : null;
}

export async function stats(c: Ctx, range: Range) {
  const hours = RANGES[range];
  const since = `now() - interval '${hours} hours'`;
  const q = async (sql: string, args: unknown[] = []) => (await c.db.query(sql, args)).rows;
  const [ev] = await q(`SELECT
      count(*) FILTER (WHERE kind='deposit')::int deposits,
      COALESCE(sum(sol_amount) FILTER (WHERE kind='deposit' AND mint IS NULL),0)::text deposit_lamports,
      count(*) FILTER (WHERE kind='withdraw')::int withdrawals,
      COALESCE(sum(sol_amount) FILTER (WHERE kind='withdraw' AND mint IS NULL),0)::text withdraw_lamports,
      count(*) FILTER (WHERE kind='swap' AND ok)::int trades,
      COALESCE(sum(sol_amount) FILTER (WHERE kind='swap' AND ok),0)::text volume_lamports,
      COALESCE(sum(fee) FILTER (WHERE kind='swap' AND ok),0)::text fee_lamports,
      count(*) FILTER (WHERE kind='rejected' OR NOT ok)::int rejected_onchain,
      count(*) FILTER (WHERE kind='vault_create')::int vaults_created,
      count(DISTINCT vault) FILTER (WHERE kind='swap')::int active_traders
    FROM events WHERE COALESCE(block_time, created_at) > ${since}`);
  const [rel] = await q(`SELECT count(*)::int txs, count(*) FILTER (WHERE NOT ok)::int failed, COALESCE(sum(net_lamports),0)::text spent_lamports
    FROM relayer_txs WHERE created_at > ${since}`);
  const errBySource = await q(`SELECT split_part(source, ':', 1) AS source, count(*)::int n, max(created_at) AS last
    FROM app_errors WHERE created_at > ${since} GROUP BY 1 ORDER BY n DESC`);
  const recentErrors = await q(`SELECT id, source, message, created_at FROM app_errors WHERE created_at > ${since} ORDER BY id DESC LIMIT 50`);
  const recentRejected = await q(`(SELECT 'onchain' AS source, e.sig, e.vault, e.error, COALESCE(e.block_time, e.created_at) AS at FROM events e WHERE (e.kind='rejected' OR NOT e.ok) AND COALESCE(e.block_time, e.created_at) > ${since})
    UNION ALL (SELECT 'relayer', r.sig, r.vault, r.error, r.created_at FROM relayer_txs r WHERE NOT r.ok AND r.created_at > ${since})
    UNION ALL (SELECT 'simulation', NULL, NULL, a.message, a.created_at FROM app_errors a WHERE a.source LIKE 'tx_rejected%' AND a.created_at > ${since})
    ORDER BY at DESC LIMIT 50`);
  const daily = await q(`SELECT to_char(date_trunc('day', COALESCE(block_time, created_at)), 'YYYY-MM-DD') AS day,
      count(*) FILTER (WHERE kind='deposit')::int deposits, count(*) FILTER (WHERE kind='withdraw')::int withdrawals,
      count(*) FILTER (WHERE kind='swap' AND ok)::int trades, COALESCE(sum(sol_amount) FILTER (WHERE kind='swap' AND ok),0)::text volume_lamports,
      COALESCE(sum(fee) FILTER (WHERE kind='swap' AND ok),0)::text fee_lamports, count(*) FILTER (WHERE kind='rejected' OR NOT ok)::int rejected
    FROM events WHERE COALESCE(block_time, created_at) > now() - interval '${Math.max(hours, 24 * 14)} hours' GROUP BY 1 ORDER BY 1 DESC LIMIT 30`);
  const [users] = await q(`SELECT count(*)::int total, count(*) FILTER (WHERE created_at > ${since})::int new, count(*) FILTER (WHERE last_seen > ${since})::int active FROM users`);
  const simRejected = errBySource.find((e: any) => e.source === "tx_rejected")?.n ?? 0;
  const rpcErrors = errBySource.filter((e: any) => e.source === "rpc").reduce((s: number, e: any) => s + e.n, 0);
  const swapErrors = errBySource.filter((e: any) => e.source === "swap_route").reduce((s: number, e: any) => s + e.n, 0);
  return {
    range,
    deposits: { count: ev.deposits, solLamports: ev.deposit_lamports },
    withdrawals: { count: ev.withdrawals, solLamports: ev.withdraw_lamports },
    trades: { count: ev.trades, volumeLamports: ev.volume_lamports, activeVaults: ev.active_traders },
    rejected: { total: ev.rejected_onchain + rel.failed + simRejected, onchain: ev.rejected_onchain, relayerFailed: rel.failed, simulation: simRejected, recent: recentRejected },
    treasury: { feeLamports: ev.fee_lamports },
    relayer: { txs: rel.txs, failed: rel.failed, spentLamports: rel.spent_lamports },
    errors: { rpc: rpcErrors, swap: swapErrors, bySource: errBySource, recent: recentErrors },
    vaultsCreated: ev.vaults_created, users, daily,
  };
}

/** Live chain numbers; each read is independent so one failing RPC call does not hide the rest. */
export async function chainStatus(c: Ctx) {
  const conn = c.chain.conn;
  const s = await c.settings.get();
  const cfg = await onchainConfig(c).catch(() => undefined);
  const bal = async (k: PublicKey | undefined) => (k ? await conn.getBalance(k, "confirmed").catch(() => null) : null);
  const t0 = Date.now();
  const slot = await conn.getSlot("confirmed").catch(() => null);
  const rpcMs = Date.now() - t0;
  const [relayerBal, treasuryBal] = await Promise.all([bal(c.chain.relayer.publicKey), bal(cfg?.treasury)]);
  return {
    rpc: { ok: slot !== null, slot, latencyMs: rpcMs },
    relayer: {
      address: c.chain.relayer.publicKey.toBase58(), balanceLamports: relayerBal, lowBalanceAlertLamports: s.relayer.lowBalanceAlertLamports,
      spentTodayLamports: await c.relay.spentToday(), dailyBudgetLamports: s.relayer.dailyBudgetLamports,
      matchesOnchain: cfg ? cfg.relayer.equals(c.chain.relayer.publicKey) : null,
    },
    onchain: cfg === undefined ? { error: "RPC error" } : cfg === null ? { initialized: false } : {
      initialized: true, paused: cfg.paused, admin: cfg.admin.toBase58(), treasury: cfg.treasury.toBase58(), relayer: cfg.relayer.toBase58(),
      treasuryBalanceLamports: treasuryBal, serverHoldsAdminKey: !!c.adminKey && cfg.admin.equals(c.adminKey.publicKey),
    },
    adminKey: c.adminKey?.publicKey.toBase58() ?? null,
    programId: c.chain.program.programId.toBase58(),
  };
}

// ---------------- RPC error capture ----------------

/** Log failed JSON-RPC calls to app_errors (source "rpc"), at most one row per method every 5 s. */
export function instrumentRpc(conn: Connection, db: Db) {
  const anyConn = conn as any;
  const last = new Map<string, number>();
  const note = (method: string, msg: string) => {
    const now = Date.now();
    if ((last.get(method) ?? 0) > now - 5000) return;
    last.set(method, now);
    db.query("INSERT INTO app_errors(source, message) VALUES ($1, $2)", [`rpc:${method}`, msg.slice(0, 500)]).catch(() => {});
  };
  // -32002 = preflight simulation failed (a rejected user tx, logged separately), -32004/-32007/-32009 = slot skipped / not available yet
  const benign = new Set([-32002, -32003, -32004, -32007, -32009, -32015]);
  const wrap = (orig: any, batch: boolean) => async (...args: any[]) => {
    const method = batch ? "batch" : String(args[0]);
    try {
      const r = await orig(...args);
      const errs = (batch ? r : [r]).map((x: any) => x?.error).filter((e: any) => e && !benign.has(e.code));
      if (errs.length) note(method, `${errs[0].code}: ${errs[0].message}`);
      return r;
    } catch (e: any) {
      note(method, String(e?.message ?? e));
      throw e;
    }
  };
  if (typeof anyConn._rpcRequest === "function") anyConn._rpcRequest = wrap(anyConn._rpcRequest, false);
  if (typeof anyConn._rpcBatchRequest === "function") anyConn._rpcBatchRequest = wrap(anyConn._rpcBatchRequest, true);
}

// ---------------- alerts ----------------

export interface AlertSignal { key: string; level: "warn" | "critical"; message: string }
/** Rent-exempt minimum of a 0-byte system account. */
export const TREASURY_RENT_MIN = 890_880;
const sol = (l: number) => `${(l / 1e9).toFixed(4)} SOL`;

/** What is wrong right now. Pure inputs -> list, so it is unit-testable. */
export function evaluate(i: {
  rpcOk: boolean; relayerBalance: number | null; lowBalance: number; errors10m: number; errorsLimit: number; txFail10m: number; txFailLimit: number;
  spentToday: number; budget: number; relayerMatches: boolean | null; dbOk: boolean;
  /** null = unknown (RPC error / no config); absent in old callers = not checked */
  treasuryBalance?: number | null;
}): AlertSignal[] {
  const out: AlertSignal[] = [];
  if (!i.dbOk) out.push({ key: "db_down", level: "critical", message: "Database is not answering" });
  if (!i.rpcOk) out.push({ key: "rpc_down", level: "critical", message: "Solana RPC is not answering" });
  if (i.relayerBalance !== null && i.relayerBalance < i.lowBalance)
    out.push({ key: "relayer_low", level: i.relayerBalance < i.lowBalance / 4 ? "critical" : "warn", message: `Relayer balance is low: ${sol(i.relayerBalance)} (alert below ${sol(i.lowBalance)}). New wallets and trades stop when it runs out.` });
  if (i.errors10m >= i.errorsLimit) out.push({ key: "errors", level: "warn", message: `${i.errors10m} errors in the last 10 minutes (RPC / swaps / indexer). See Monitoring.` });
  if (i.txFail10m >= i.txFailLimit) out.push({ key: "tx_failures", level: "critical", message: `${i.txFail10m} relayer transactions failed on chain in the last 10 minutes` });
  if (i.budget > 0 && i.spentToday >= i.budget * 0.8) out.push({ key: "budget", level: "warn", message: `Relayer used ${Math.round((i.spentToday / i.budget) * 100)}% of today's budget (${sol(i.spentToday)} of ${sol(i.budget)})` });
  // the fee transfer into an empty treasury would leave it below rent: every trade then fails
  if (i.treasuryBalance != null && i.treasuryBalance < TREASURY_RENT_MIN)
    out.push({ key: "treasury_unfunded", level: "critical", message: `Treasury holds ${sol(i.treasuryBalance)}, below the rent minimum ${sol(TREASURY_RENT_MIN)}: every trade fails until it is funded` });
  if (i.relayerMatches === false) out.push({ key: "relayer_mismatch", level: "critical", message: "The server's relayer key is not the relayer in the on-chain config: trades will fail" });
  return out;
}

export async function notify(c: Ctx, text: string): Promise<{ telegram: boolean | null; webhook: boolean | null }> {
  const a = (await c.settings.get()).alerts;
  const token = c.env.telegramBotToken || a.telegramBotToken;
  const res = { telegram: null as boolean | null, webhook: null as boolean | null };
  if (token && a.telegramChatId) {
    res.telegram = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ chat_id: a.telegramChatId, text: `Enshrinc: ${text}`, disable_web_page_preview: true }),
    }).then((r) => r.ok).catch(() => false);
  }
  if (a.webhookUrl) {
    res.webhook = await fetch(a.webhookUrl, {
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(8000), redirect: "error",
      body: JSON.stringify({ source: "enshrinc", text }),
    }).then((r) => r.ok).catch(() => false);
  }
  return res;
}

/** Open a one-off alert (e.g. login lockout); it resolves itself after `ttlMin`. */
export async function raise(c: Ctx, s: AlertSignal) {
  const { rows } = await c.db.query("INSERT INTO alerts(key, level, message) VALUES ($1,$2,$3) ON CONFLICT (key) WHERE resolved_at IS NULL DO NOTHING RETURNING id", [s.key, s.level, s.message]);
  if (rows[0]) {
    const r = await notify(c, `${s.level === "critical" ? "CRITICAL" : "Warning"}: ${s.message}`);
    await c.db.query("UPDATE alerts SET notified = $2 WHERE id = $1", [rows[0].id, !!(r.telegram || r.webhook)]);
  }
}

export class Monitor {
  c: Ctx;
  private timer: NodeJS.Timeout | null = null;
  constructor(c: Ctx) { this.c = c; }

  async check() {
    const c = this.c;
    const s = await c.settings.get();
    const dbOk = await c.db.query("SELECT 1").then(() => true).catch(() => false);
    const st = await chainStatus(c);
    const num = async (sql: string) => Number((await c.db.query(sql).catch(() => ({ rows: [{ n: 0 }] }))).rows[0].n);
    const signals = evaluate({
      dbOk, rpcOk: st.rpc.ok, relayerBalance: st.relayer.balanceLamports, lowBalance: s.relayer.lowBalanceAlertLamports,
      errors10m: await num("SELECT count(*)::int n FROM app_errors WHERE created_at > now() - interval '10 minutes' AND source NOT LIKE 'tx_rejected%'"),
      errorsLimit: s.alerts.errorsPer10Min,
      txFail10m: await num("SELECT count(*)::int n FROM relayer_txs WHERE NOT ok AND created_at > now() - interval '10 minutes'"),
      txFailLimit: s.alerts.txFailuresPer10Min, spentToday: st.relayer.spentTodayLamports, budget: s.relayer.dailyBudgetLamports,
      relayerMatches: st.relayer.matchesOnchain,
      treasuryBalance: "treasuryBalanceLamports" in st.onchain ? st.onchain.treasuryBalanceLamports : null,
    });
    if (!dbOk) { await notify(c, "CRITICAL: Database is not answering").catch(() => {}); return signals; }
    for (const sig of signals) await raise(c, sig);
    // resolve what is no longer firing (one-off alerts resolve after 30 min)
    const firing = signals.map((x) => x.key);
    const { rows } = await c.db.query(
      `UPDATE alerts SET resolved_at = now() WHERE resolved_at IS NULL AND
        ((key = ANY($1::text[]) AND NOT (key = ANY($2::text[]))) OR (NOT (key = ANY($1::text[])) AND opened_at < now() - interval '30 minutes'))
       RETURNING key, message, notified`,
      [["db_down", "rpc_down", "relayer_low", "errors", "tx_failures", "budget", "relayer_mismatch", "treasury_unfunded"], firing],
    );
    for (const r of rows) if (r.notified && ["rpc_down", "relayer_low", "tx_failures", "relayer_mismatch", "treasury_unfunded"].includes(r.key)) await notify(c, `Resolved: ${r.message}`);
    return signals;
  }

  start(everyMs = 60_000) {
    let n = 0;
    const tick = async () => {
      await this.check().catch((e) => this.c.db.query("INSERT INTO app_errors(source, message) VALUES ('monitor', $1)", [String(e?.message ?? e).slice(0, 500)]).catch(() => {}));
      // Enshrinc Launch: buy back and burn $ENSHRINC with accumulated creator-fee shares (every ~10 min)
      if (n++ % 10 === 9) {
        const { buybackTick } = await import("./launch.ts");
        await buybackTick(this.c, { minLamports: 50_000_000, maxLamports: 1_000_000_000 })
          .catch((e) => this.c.db.query("INSERT INTO app_errors(source, message) VALUES ('buyback', $1)", [String(e?.message ?? e).slice(0, 500)]).catch(() => {}));
      }
      this.timer = setTimeout(tick, everyMs);
    };
    this.timer = setTimeout(tick, 5000);
  }
  stop() { if (this.timer) clearTimeout(this.timer); }
}
