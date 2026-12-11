// Admin panel API + static files, mounted only under the hidden prefix ADMIN_PATH and never in
// the public OpenAPI spec. Everything here changes runtime settings; nothing here can move user
// funds (the program has no such instruction for the admin key).
import { readFile } from "node:fs/promises";
import { join, normalize, extname } from "node:path";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Ctx } from "./ctx.ts";
import { ApiError, bad } from "./errors.ts";
import { audit, LIMITS } from "./adminauth.ts";
import { SETTINGS_KEYS, FEATURES, validate, featureVisible, type Settings } from "./settings.ts";
import { stats, chainStatus, notify, raise, onchainConfig, RANGES, type Range } from "./monitor.ts";
import { userTier } from "./tiers.ts";
import * as V from "./vaults.ts";
import { compile, feeEstimate } from "./chain.ts";
import { CFG_FIELD } from "../../../packages/enshrinc-sdk/src/index.ts";

const COOKIE = "ens_adm";
const MASK = "********";

const cookieOf = (req: FastifyRequest) => {
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return decodeURIComponent(v.join("="));
  }
  return undefined;
};

/** Settings as the panel sees them: secrets masked. */
export function masked(s: Settings) {
  return { ...s, alerts: { ...s.alerts, telegramBotToken: s.alerts.telegramBotToken ? MASK : "" } };
}

/** Hidden update gate for feature routes: 404 unless switched on (or admin-only and the caller has a preview token). */
export async function requireFeature(c: Ctx, req: FastifyRequest, id: (typeof FEATURES)[number]) {
  const s = await c.settings.get();
  if (!featureVisible(s.features[id], await c.admin.isPreview(req.headers["x-enshrinc-preview"]))) throw new ApiError(404, "not_found", "Not found");
}

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json" };

export async function registerAdmin(app: FastifyInstance, c: Ctx, opts: { staticDir?: string } = {}) {
  const base = `/${c.env.adminPath}`;
  const secure = c.env.production;

  const headers = (reply: FastifyReply) => reply
    .header("cache-control", "no-store").header("x-robots-tag", "noindex, nofollow").header("referrer-policy", "no-referrer")
    .header("x-frame-options", "DENY").header("x-content-type-options", "nosniff");

  // ---------- static panel ----------
  if (opts.staticDir) {
    const root = normalize(opts.staticDir);
    const csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";
    const serve = async (rel: string, reply: FastifyReply) => {
      const file = normalize(join(root, rel));
      if (!file.startsWith(root)) return reply.status(404).send();
      let body: Buffer;
      try { body = await readFile(file); } catch { return reply.status(404).send({ error: "not_found", message: "Not found" }); }
      headers(reply).header("content-security-policy", csp).type(TYPES[extname(file)] ?? "application/octet-stream");
      if (rel.startsWith("assets/")) reply.header("cache-control", "public, max-age=31536000, immutable");
      return reply.send(body);
    };
    app.get(base, { schema: { hide: true } }, (_req, reply) => reply.redirect(`${base}/`));
    app.get(`${base}/`, { schema: { hide: true } }, (_req, reply) => serve("index.html", reply));
    app.get(`${base}/assets/*`, { schema: { hide: true } }, (req, reply) => serve(`assets/${(req.params as any)["*"]}`, reply));
    app.get(`${base}/favicon.svg`, { schema: { hide: true } }, (_req, reply) => serve("favicon.svg", reply));
  }

  // ---------- API ----------
  await app.register(async (r) => {
    r.addHook("onRequest", async (req, reply) => {
      headers(reply);
      // CSRF: SameSite=Strict cookie + a custom header a cross-site form cannot send
      if (req.method !== "GET" && req.headers["x-enshrinc-admin"] !== "1") throw new ApiError(403, "forbidden", "Missing admin header");
      if (req.routeOptions.url?.endsWith("/login")) return;
      const s = await c.admin.session(cookieOf(req));
      if (!s) throw new ApiError(401, "unauthorized", "Admin login required");
      (req as any).adminSession = s;
    });
    const ip = (req: FastifyRequest) => req.ip;
    const log = (req: FastifyRequest, action: string, detail?: unknown) => audit(c.db, action, detail, ip(req));
    const H = { schema: { hide: true } } as const;

    r.post("/login", { ...H, config: { rateLimit: { max: 10, timeWindow: 60_000 } } }, async (req, reply) => {
      const pw = (req.body as any)?.password;
      if (typeof pw !== "string") throw bad("password required");
      const res = await c.admin.login(pw, ip(req));
      if (!res.ok) {
        await log(req, res.reason === "locked" && !res.lockedNow ? "login_blocked" : "login_failed", { lockedNow: res.lockedNow ?? null });
        if (res.lockedNow) {
          await log(req, "lockout", { scope: res.lockedNow, minutes: LIMITS.ipLockSec / 60 });
          await raise(c, { key: res.lockedNow === "global" ? "lockout_global" : `lockout_ip:${ip(req)}`, level: res.lockedNow === "global" ? "critical" : "warn",
            message: res.lockedNow === "global" ? "Admin login locked for everyone for 15 min: too many wrong passwords from many IPs" : `Admin login locked for 15 min for IP ${ip(req)} after ${LIMITS.ipFailures} wrong passwords` }).catch(() => {});
        }
        if (res.reason === "locked") throw new ApiError(429, "locked", `Too many wrong passwords. Try again in ${Math.ceil((res.retryInSec ?? 60) / 60)} min.`, { retryInSec: res.retryInSec });
        throw new ApiError(401, "wrong_password", "Wrong password");
      }
      await log(req, "login");
      reply.header("set-cookie", `${COOKIE}=${res.token}; Path=${base}/api; HttpOnly; SameSite=Strict; Max-Age=${LIMITS.sessionMaxSec}${secure ? "; Secure" : ""}`);
      return { ok: true, preview: res.session.preview };
    });

    r.post("/logout", H, async (req, reply) => {
      await c.admin.logout(cookieOf(req));
      await log(req, "logout");
      reply.header("set-cookie", `${COOKIE}=; Path=${base}/api; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}`);
      return { ok: true };
    });

    r.get("/session", H, async (req) => {
      const s = (req as any).adminSession;
      return { ok: true, preview: s.preview, since: new Date(s.createdAt).toISOString(), idleMinutes: LIMITS.sessionIdleSec / 60 };
    });

    r.get("/overview", H, async () => {
      const [s, chain, alerts, lend] = await Promise.all([
        c.settings.get(), chainStatus(c),
        c.db.query("SELECT id, key, level, message, opened_at, notified FROM alerts WHERE resolved_at IS NULL ORDER BY id DESC").then((x) => x.rows),
        // Lend your bag: open mandates, SOL in them (last snapshot), paid to traders, public traders
        c.db.query(`SELECT COUNT(*) FILTER (WHERE closed_at IS NULL) AS open, COUNT(*) AS total, COALESCE(SUM(last_equity) FILTER (WHERE closed_at IS NULL), 0) AS equity,
                      COALESCE(SUM(last_paid), 0) AS paid, (SELECT COUNT(*) FROM trader_profiles WHERE public) AS traders FROM mandates`).then((x) => x.rows[0]).catch(() => null),
      ]);
      const lendStats = lend ? { open: Number(lend.open), total: Number(lend.total), equityLamports: String(lend.equity), paidLamports: String(lend.paid), traders: Number(lend.traders) } : null;
      return { settings: masked(s), chain, alerts, features: FEATURES, telegramFromEnv: !!c.env.telegramBotToken, lend: lendStats };
    });

    r.post("/settings/:key", H, async (req) => {
      const key = (req.params as any).key as keyof Settings;
      if (!(SETTINGS_KEYS as readonly string[]).includes(key)) throw bad("Unknown setting");
      const cur = await c.settings.get();
      let value: any = (req.body as any)?.value;
      if (key === "alerts" && value && typeof value === "object" && value.telegramBotToken === MASK) value = { ...value, telegramBotToken: cur.alerts.telegramBotToken };
      if (key !== "tiers" && value && typeof value === "object" && !Array.isArray(value)) value = { ...(cur as any)[key], ...value };
      try { validate(key, value); } catch (e: any) { throw bad(e.message); }
      if (key === "token" && value.ca) await checkMint(c, value.ca);
      if (key === "beta" && !cur.tiers.some((t) => t.id === value.defaultTier)) throw bad("No such tier");
      if (key === "tiers" && !value.some((t: any) => t.id === cur.beta.defaultTier)) throw bad(`Tier "${cur.beta.defaultTier}" is the beta default; change the default first`);
      await c.settings.set(key, value, "admin");
      // Enshrinc Launch: the buyback share and the $ENSHRINC CA live on chain too (launch config)
      let onchain: { signature?: string; skipped?: string; error?: string } | undefined;
      if (key === "launch" || (key === "token" && value.ca && value.ca !== cur.token.ca)) {
        const { syncLaunchConfig } = await import("./launch.ts");
        onchain = await syncLaunchConfig(c).catch((e: any) => ({ error: String(e?.message ?? e).slice(0, 300) }));
      }
      const before = key === "alerts" ? masked(cur).alerts : (cur as any)[key];
      const after = key === "alerts" ? masked({ ...cur, alerts: value }).alerts : value;
      await log(req, `settings.${key}`, { before, after, ...(onchain ? { onchain } : {}) });
      return { ok: true, settings: masked(await c.settings.get()), ...(onchain ? { onchain } : {}) };
    });

    // Emergency: one button. Off-chain: no new wallets, no session trading. On-chain (when this server
    // holds the Config admin key): set_config PAUSED, which the program checks in create_vault and
    // session_swap. SHRINCS withdrawals have no pause check anywhere and keep working.
    r.post("/pause", H, async (req) => {
      const b = (req.body ?? {}) as { trading?: boolean; deposits?: boolean; onchain?: boolean };
      if (typeof b.trading !== "boolean" || typeof b.deposits !== "boolean") throw bad("trading and deposits (true/false) required");
      await c.settings.set("pause", { trading: b.trading, deposits: b.deposits }, "admin");
      let onchain: { signature?: string; error?: string; skipped?: string } = { skipped: "not requested" };
      if (typeof b.onchain === "boolean") onchain = await setOnchainPause(c, b.onchain).catch((e: any) => ({ error: String(e?.message ?? e).slice(0, 300) }));
      await log(req, "pause", { trading: b.trading, deposits: b.deposits, onchain: b.onchain ?? null, result: onchain });
      return { ok: true, pause: (await c.settings.get()).pause, onchain };
    });

    r.get("/users", H, async (req) => {
      const q = req.query as { q?: string; offset?: string; tier?: string };
      const args: unknown[] = [];
      let where = "TRUE";
      if (q.q && q.q.trim()) {
        args.push(q.q.trim());
        where = `(u.wallet = $1 OR u.privy_did = $1 OR u.id::text = $1 OR EXISTS (SELECT 1 FROM vaults v2 WHERE v2.user_id = u.id AND v2.address = $1))`;
      }
      args.push(Math.max(0, Number(q.offset) || 0));
      const { rows } = await c.db.query(
        `SELECT u.id, u.privy_did, u.wallet, u.beta_tier, u.created_at, u.last_seen,
           (SELECT count(*) FROM vaults v WHERE v.user_id = u.id)::int vaults,
           (SELECT COALESCE(sum(e.sol_amount),0) FROM events e JOIN vaults v ON v.address = e.vault WHERE v.user_id = u.id AND e.kind='swap' AND e.ok)::text turnover,
           (SELECT count(*) FROM events e JOIN vaults v ON v.address = e.vault WHERE v.user_id = u.id AND e.kind='swap' AND e.ok)::int trades,
           (SELECT count(*) FROM users)::int total
         FROM users u WHERE ${where} ORDER BY u.id DESC LIMIT 50 OFFSET $${args.length}`, args);
      const s = await c.settings.get();
      return {
        total: rows[0]?.total ?? 0, beta: !s.token.ca,
        items: rows.map((r) => ({
          id: Number(r.id), did: r.privy_did, wallet: r.wallet, betaTier: r.beta_tier, tier: !s.token.ca ? (r.beta_tier ?? s.beta.defaultTier) : null,
          vaults: r.vaults, trades: r.trades, turnoverLamports: r.turnover, createdAt: r.created_at, lastSeen: r.last_seen,
        })),
      };
    });

    r.get("/users/:id", H, async (req) => {
      const id = Number((req.params as any).id);
      if (!Number.isSafeInteger(id)) throw bad("Bad id");
      const { rows } = await c.db.query("SELECT * FROM users WHERE id = $1", [id]);
      if (!rows[0]) throw new ApiError(404, "not_found", "No such user");
      const u = rows[0];
      const user = { id, did: u.privy_did, wallet: u.wallet, wallets: u.wallet ? [u.wallet] : [], betaTier: u.beta_tier };
      const vaults = (await c.db.query("SELECT address, pubkey, guardian, depth, created_at FROM vaults WHERE user_id = $1 ORDER BY created_at", [id])).rows;
      const [tier, sessions, events, sums] = await Promise.all([
        userTier(c, user).catch(() => null),
        Promise.all(vaults.map((v) => V.sessions(c, v.address).catch(() => []))),
        c.db.query(`SELECT e.* FROM events e WHERE e.vault = ANY($1) ORDER BY COALESCE(e.block_time, e.created_at) DESC LIMIT 40`, [vaults.map((v) => v.address)]).then((x) => x.rows),
        c.db.query(`SELECT COALESCE(sum(sol_amount) FILTER (WHERE kind='swap' AND ok),0)::text turnover, COALESCE(sum(fee) FILTER (WHERE kind='swap' AND ok),0)::text fees,
            count(*) FILTER (WHERE kind='swap' AND ok)::int trades FROM events WHERE vault = ANY($1)`, [vaults.map((v) => v.address)]).then((x) => x.rows[0]),
      ]);
      return {
        user: { id, did: u.privy_did, wallet: u.wallet, betaTier: u.beta_tier, createdAt: u.created_at, lastSeen: u.last_seen },
        tier, turnoverLamports: sums.turnover, feesLamports: sums.fees, trades: sums.trades,
        vaults: vaults.map((v, i) => ({ address: v.address, guardian: v.guardian, depth: v.depth, createdAt: v.created_at, sessions: sessions[i] })),
        events: events.map((e) => ({ id: Number(e.id), vault: e.vault, kind: e.kind, ok: e.ok, sig: e.sig, mint: e.mint, amount: e.amount, solAmount: e.sol_amount, side: e.side, fee: e.fee, error: e.error, time: e.block_time ?? e.created_at })),
      };
    });

    r.post("/users/:id/tier", H, async (req) => {
      const id = Number((req.params as any).id);
      const tier = (req.body as any)?.tier ?? null;
      const s = await c.settings.get();
      if (s.token.ca) throw bad("The CA is set: tiers now come from $ENSHRINC holdings. Manual tiers work only in beta (empty CA).");
      if (tier !== null && !s.tiers.some((t) => t.id === tier)) throw bad("No such tier");
      const { rowCount, rows } = await c.db.query("UPDATE users SET beta_tier = $2 WHERE id = $1 RETURNING (SELECT beta_tier FROM users WHERE id = $1) AS before", [id, tier]);
      if (!rowCount) throw new ApiError(404, "not_found", "No such user");
      await log(req, "user.tier", { user: id, before: rows[0].before, after: tier });
      return { ok: true };
    });

    r.get("/audit", H, async (req) => {
      const before = Number((req.query as any).before) || null;
      const { rows } = await c.db.query(`SELECT id, action, detail, ip, created_at FROM admin_audit ${before ? "WHERE id < $1" : ""} ORDER BY id DESC LIMIT 100`, before ? [before] : []);
      return { items: rows.map((r) => ({ ...r, id: Number(r.id) })), next: rows.length === 100 ? Number(rows[99].id) : null };
    });

    r.get("/monitor", H, async (req) => {
      const range = ((req.query as any).range ?? "24h") as Range;
      if (!(range in RANGES)) throw bad("range: 24h | 7d | 30d");
      const [st, chain] = await Promise.all([stats(c, range), chainStatus(c)]);
      return { ...st, chain };
    });

    r.get("/alerts", H, async () => {
      const { rows } = await c.db.query("SELECT id, key, level, message, opened_at, resolved_at, notified FROM alerts ORDER BY id DESC LIMIT 100");
      return { items: rows.map((r) => ({ ...r, id: Number(r.id) })) };
    });

    r.post("/alerts/test", H, async (req) => {
      const res = await notify(c, "test alert from the admin panel. If you see this, alerts work.");
      await log(req, "alerts.test", res);
      return res;
    });

    r.post("/password", { ...H, config: { rateLimit: { max: 5, timeWindow: 60_000 } } }, async (req, reply) => {
      const b = (req.body ?? {}) as { current?: string; next?: string };
      try { await c.admin.changePassword(String(b.current ?? ""), String(b.next ?? "")); } catch (e: any) { throw bad(e.message); }
      await log(req, "password");
      reply.header("set-cookie", `${COOKIE}=; Path=${base}/api; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}`);
      return { ok: true, relogin: true };
    });
  }, { prefix: `${base}/api` });
}

async function checkMint(c: Ctx, ca: string) {
  let pk: PublicKey;
  try { pk = new PublicKey(ca); } catch { throw bad("CA is not a valid address"); }
  const acc = await c.chain.conn.getAccountInfo(pk, "confirmed").catch(() => undefined);
  if (acc === undefined) throw new ApiError(502, "rpc", "Could not check the CA on chain right now; try again");
  const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", T22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
  if (!acc || ![TOKEN, T22].includes(acc.owner.toBase58()) || acc.data.length < 82) throw bad("This address is not a token mint on this network");
}

/** set_config(PAUSED) signed by the server-held admin key; the relayer pays the fee. */
export async function setOnchainPause(c: Ctx, paused: boolean): Promise<{ signature?: string; skipped?: string }> {
  if (!c.adminKey) return { skipped: "this server does not hold the on-chain admin key" };
  const cfg = await onchainConfig(c);
  if (!cfg) return { skipped: "program config is not initialized" };
  if (!cfg.admin.equals(c.adminKey.publicKey)) return { skipped: `on-chain admin is ${cfg.admin.toBase58()}, not this server's key` };
  if (cfg.paused === paused) return { skipped: `already ${paused ? "paused" : "running"} on chain` };
  const s = await c.settings.get();
  const ix = c.chain.program.setConfig(c.adminKey.publicKey, CFG_FIELD.PAUSED, paused);
  const msg = await compile(c.chain, [ix], { cu: 10_000, priority: s.relayer.priorityMicroLamports });
  const reserved = feeEstimate(msg, 10_000, s.relayer.priorityMicroLamports);
  // an emergency stop must not be blocked by the daily budget
  await c.relay.reserve(reserved, Number.MAX_SAFE_INTEGER);
  const tx = new VersionedTransaction(msg);
  tx.sign([c.chain.relayer, c.adminKey]);
  return { signature: await c.relay.send(tx, { kind: "admin_pause", vault: null, userId: null, reserved }) };
}
