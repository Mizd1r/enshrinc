// HTTP API (Fastify). The front end is a thin client over these routes; the spec is served at
// /v1/openapi.json and Swagger UI at /docs.
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import { timingSafeEqual } from "node:crypto";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import type { Ctx } from "./ctx.ts";
import { ApiError, bad } from "./errors.ts";
import { featureVisible } from "./settings.ts";
import { registerAdmin } from "./admin.ts";
import { userTier } from "./tiers.ts";
import * as V from "./vaults.ts";
import * as A from "./actions.ts";
import * as W from "./swap.ts";
import * as L from "./launch.ts";
import * as Lend from "./lend.ts";
import * as St from "./stealth.ts";
import * as Ord from "./orders.ts";
import * as Sc from "./scan.ts";
import * as Tg from "./tgbot.ts";
import { requireFeature } from "./admin.ts";
import { tokenChart, CHART_RANGES, type ChartRange } from "./chart.ts";
import { WSOL_MINT } from "../../../packages/enshrinc-sdk/src/index.ts";
import { str, int, num, bool, nul, arr, obj, strict, b58, u64s, errors, Tier, Action, TxToSign, TokenInfo, VaultInfo, Session, Event } from "./schemas.ts";

export const VERSION = "0.1.0";

export async function buildApp(c: Ctx, opts: { logger?: boolean; redis?: unknown } = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: c.env.trustProxy, bodyLimit: 64 * 1024, ajv: { customOptions: { removeAdditional: false, coerceTypes: "array" } } });

  await app.register(cors, { origin: c.env.production ? c.env.corsOrigins : true, methods: ["GET", "POST"], maxAge: 600 });
  await app.register(rateLimit, {
    global: true, max: async () => (await c.settings.get()).relayer.perIpPerMinute, timeWindow: 60_000,
    ...(opts.redis ? { redis: opts.redis as any, nameSpace: "enshrinc:rl:" } : {}),
    errorResponseBuilder: (_req, ctx) => ({ statusCode: 429, error: "limit", message: `Too many requests; retry in ${Math.ceil(ctx.ttl / 1000)}s` }),
  });
  await app.register(swagger, {
    openapi: {
      openapi: "3.0.3",
      info: {
        title: "Enshrinc internal API", version: VERSION,
        description: [
          "Backend for the Enshrinc web app: SHRINCS wallet (vault) creation, owner actions signed by SHRINCS in the browser, session-key trading through the relayer, balances, history, tiers.",
          "",
          "Security model: funds move only with a SHRINCS signature (built and signed in the browser) or a session-key swap whose result returns to the same vault; the on-chain program enforces both. This API is a courier and fee payer: it never holds a key that can move funds out of a vault (session keys a user trusts to it for limit/TP/SL orders can only trade inside the vault under their on-chain rules).",
          "",
          "Auth: `Authorization: Bearer <Privy access token>`. Amounts are decimal strings in base units (lamports / raw token units).",
          "",
          "Two-step transactions: endpoints that need an outside signature return `tx` = { id, message, signers }. Deserialize `message` (base64 v0 message), sign it with the listed key(s) and call `POST /v1/tx/{id}/submit`.",
        ].join("\n"),
      },
      servers: [{ url: "https://api.enshrinc.com" }],
      components: { securitySchemes: { privy: { type: "http", scheme: "bearer", description: "Privy access token" } } },
      tags: [
        { name: "public" }, { name: "account" }, { name: "vault" }, { name: "actions", description: "SHRINCS-signed owner actions" },
        { name: "trading", description: "Session-key swaps through the relayer" }, { name: "token", description: "$ENSHRINC" }, { name: "hooks" },
      ],
    },
  });
  await app.register(swaggerUi, { routePrefix: "/docs" });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof ApiError) return reply.status(err.status).send({ error: err.code, message: err.message, ...err.details });
    if (err.validation) return reply.status(400).send({ error: "bad_request", message: err.message });
    if (err.statusCode === 429) return reply.status(429).send({ error: "limit", message: err.message });
    req.log.error(err);
    return reply.status(500).send({ error: "internal", message: "Internal error" });
  });

  const auth = (req: FastifyRequest) => c.auth.user(req);
  const sec = [{ privy: [] }];
  const vaultParam = strict({ address: b58("vault address") }, ["address"]);
  const owned = async (req: FastifyRequest) => {
    const u = await auth(req);
    const { address } = req.params as { address: string };
    await V.ownedVault(c, u, address);
    return { u, address };
  };

  app.get("/v1/openapi.json", { schema: { hide: true } }, async () => (app as any).swagger());

  // ---------------- public ----------------
  app.get("/health", { schema: { hide: true } }, async () => {
    const [db, slot] = await Promise.all([c.db.query("SELECT 1").then(() => true).catch(() => false), c.chain.conn.getSlot().catch(() => null)]);
    return { ok: db && slot !== null, db, slot, version: VERSION };
  });

  app.get("/v1/config", {
    schema: {
      tags: ["public"], summary: "Public settings the app needs on load",
      response: {
        200: obj({
          programId: str(), relayer: str(), network: str(), version: str(),
          token: obj({ ca: nul(str("null = beta: no price, no buy, tiers chosen by admin")), symbol: str(), priceUsd: nul(num()) }),
          beta: bool(), tiers: arr(Tier), routes: obj({ jupiter: bool(), pumpfun: bool(), pumpswap: bool() }),
          pause: obj({ trading: bool(), deposits: bool() }), features: obj({}, [], { description: "hidden updates that are switched on: id -> true" }),
          preview: bool("true when the request carries a valid admin preview token (admin-only updates included)"),
        }),
      },
    },
  }, async (req) => {
    const s = await c.settings.get();
    const preview = await c.admin.isPreview(req.headers["x-enshrinc-preview"]);
    const price = s.token.ca ? (await c.market.prices([s.token.ca]).catch(() => new Map())).get(s.token.ca) ?? null : null;
    const features = Object.fromEntries(Object.entries(s.features).filter(([, v]) => featureVisible(v, preview)).map(([k]) => [k, true]));
    return {
      programId: c.chain.program.programId.toBase58(), relayer: c.chain.relayer.publicKey.toBase58(), network: c.env.rpcUrl.includes("devnet") ? "devnet" : c.env.rpcUrl.includes("127.0.0.1") || c.env.rpcUrl.includes("localhost") ? "localnet" : "mainnet-beta",
      version: VERSION, token: { ca: s.token.ca, symbol: s.token.symbol, priceUsd: price }, beta: !s.token.ca,
      tiers: s.tiers.map((t) => ({ ...t, features: Object.fromEntries(Object.entries(t.features).filter(([k]) => featureVisible((s.features as any)[k] ?? "off", preview))) })),
      routes: s.routes, pause: s.pause, features, preview,
    };
  });

  app.get("/v1/tokens/search", {
    schema: { tags: ["public"], summary: "Search tokens by name, symbol or mint", querystring: strict({ q: str("", { minLength: 1, maxLength: 64 }) }, ["q"]), response: { 200: obj({ items: arr(TokenInfo) }), ...errors } },
  }, async (req) => ({ items: await c.market.search((req.query as any).q) }));

  app.get("/v1/tokens/:mint", {
    schema: { tags: ["public"], summary: "Token card: price, market cap, liquidity, stage", params: strict({ mint: b58() }, ["mint"]), response: { 200: TokenInfo, ...errors } },
  }, async (req) => {
    const { mint } = req.params as { mint: string };
    const t = (await c.market.tokens([mint])).get(mint);
    if (!t) throw new ApiError(404, "not_found", "Token not found");
    return t;
  });

  app.get("/v1/tokens/:mint/chart", {
    schema: {
      tags: ["public"], summary: "Price chart (USD candles of the deepest pool)",
      params: strict({ mint: b58() }, ["mint"]), querystring: strict({ range: str("time range", { enum: Object.keys(CHART_RANGES) }) }),
      response: { 200: obj({ pool: nul(str()), candles: arr(arr(num()), "[unix time, open, high, low, close, volume USD], oldest first") }), ...errors },
    },
  }, async (req) => {
    const { mint } = req.params as { mint: string };
    try { new PublicKey(mint); } catch { throw bad("Bad mint"); }
    try { return await tokenChart(c.kv, mint, ((req.query as any).range ?? "24h") as ChartRange); }
    catch { return { pool: null, candles: [] }; }
  });

  app.get("/v1/prices", {
    schema: { tags: ["public"], summary: "USD prices", querystring: strict({ mints: str("comma-separated mints, max 50") }, ["mints"]), response: { 200: obj({ prices: obj({}) }), ...errors } },
  }, async (req) => {
    const mints = String((req.query as any).mints).split(",").filter(Boolean).slice(0, 50);
    for (const m of mints) try { new PublicKey(m); } catch { throw bad(`Bad mint ${m}`); }
    return { prices: Object.fromEntries(await c.market.prices(mints)) };
  });

  // ---------------- account ----------------
  app.get("/v1/me", {
    schema: {
      tags: ["account"], security: sec, summary: "Current user, vaults and tier", querystring: strict({ fresh: str("1 = re-read holdings now (after buying $ENSHRINC)", { enum: ["0", "1", "true", "false"] }) }),
      response: {
        200: obj({
          user: obj({ id: int(), wallet: nul(str("Privy Solana wallet: guardian + tier holdings")), wallets: arr(str()) }),
          vaults: arr(obj({ address: str(), pubkey: str(), guardian: str(), depth: int(), createdAt: str() })),
          tier: obj({ tier: Tier, beta: bool(), priceUsd: nul(num()), holdings: nul(obj({ amount: str(), decimals: int(), usd: num() })), next: nul(obj({ tier: Tier, usdMissing: num() })) }),
        }),
        ...errors,
      },
    },
  }, async (req) => {
    const u = await auth(req);
    const [vaults, tier] = await Promise.all([V.listVaults(c, u), userTier(c, u, ["1", "true"].includes((req.query as any).fresh))]);
    for (const v of vaults) c.poke(v.address);
    return { user: { id: u.id, wallet: u.wallet, wallets: u.wallets }, vaults, tier };
  });

  // ---------------- vault ----------------
  app.post("/v1/vaults", {
    schema: {
      tags: ["vault"], security: sec, summary: "Create the SHRINCS wallet (relayer pays) or link an existing one (recovery)",
      description: "The vault address is derived from the SHRINCS public key and the guardian (Privy wallet). Same 24 words + same Privy login on a new device = same vault, which is linked instead of created.",
      body: strict({ pubkey: str("SHRINCS public key, 48 bytes hex", { pattern: "^[0-9a-fA-F]{96}$" }), guardian: b58("one of your Privy Solana wallets (default: primary)"), depth: int() }, ["pubkey"]),
      response: { 200: obj({ address: str(), created: bool(), signature: nul(str()) }), ...errors },
    },
  }, async (req) => V.createOrLinkVault(c, await auth(req), req.body as any));

  app.get("/v1/vaults/:address", { schema: { tags: ["vault"], security: sec, summary: "On-chain vault state (nonce, signature slots, SOL)", params: vaultParam, response: { 200: VaultInfo, ...errors } } },
    async (req) => { const { address } = await owned(req); return V.vaultInfo(c, address); });

  app.get("/v1/vaults/:address/balances", {
    schema: {
      tags: ["vault"], security: sec, summary: "SOL and token balances in USD", params: vaultParam,
      response: {
        200: obj({
          vault: VaultInfo, totalUsd: num(), sol: obj({ lamports: str("spendable (minus rent reserve)"), priceUsd: nul(num()), usd: nul(num()) }),
          tokens: arr(obj({ mint: str(), amount: str(), decimals: int(), uiAmount: num(), tokenProgram: str(), accounts: arr(str()), symbol: nul(str()), name: nul(str()), icon: nul(str()), priceUsd: nul(num()), usd: nul(num()) })),
        }),
        ...errors,
      },
    },
  }, async (req) => { const { address } = await owned(req); c.poke(address); return V.balances(c, address); });

  app.get("/v1/vaults/:address/sessions", { schema: { tags: ["vault"], security: sec, summary: "Session keys with rules and today's remaining limit", params: vaultParam, response: { 200: obj({ items: arr(Session) }), ...errors } } },
    async (req) => { const { address } = await owned(req); return { items: await V.sessions(c, address) }; });

  app.get("/v1/vaults/:address/history", {
    schema: {
      tags: ["vault"], security: sec, summary: "Deposits, withdrawals, trades (per key), key changes, rejected txs", params: vaultParam,
      querystring: strict({ before: int("cursor from `next`"), limit: int(), kind: str() }), response: { 200: obj({ items: arr(Event), next: nul(int()) }), ...errors },
    },
  }, async (req) => { const { address } = await owned(req); return V.history(c, address, req.query as any); });

  app.get("/v1/vaults/:address/positions", {
    schema: {
      tags: ["trading"], security: sec, summary: "Open positions and PnL (average cost, SOL)", params: vaultParam,
      response: { 200: obj({ positions: arr(obj({ mint: str(), symbol: nul(str()), icon: nul(str()), decimals: nul(int()), amount: str(), trades: int(), costBasisLamports: num(), valueLamports: nul(num()), realizedPnlLamports: num(), unrealizedPnlLamports: nul(num()), feesLamports: num() })) }), ...errors },
    },
  }, async (req) => { const { address } = await owned(req); return V.positions(c, address); });

  // ---------------- SHRINCS actions ----------------
  app.post("/v1/actions/prepare", {
    schema: {
      tags: ["actions"], security: sec, summary: "Step 1: nonce and signature slot for an owner action",
      description: "Returns the vault nonce and the stateful leaf to sign with. `message` is informational: the browser must rebuild the bytes with the SDK (`actionMessage(program, vault, nonce, action)`) and sign those, so a compromised server cannot get a different action signed.",
      body: strict({ vault: b58(), action: Action as any, mode: str("default: stateful while slots remain", { enum: ["stateful", "stateless"] }), minLeaf: u64s("lowest stateful slot to use: pass (highest slot this device ever signed) + 1, so a slot is never signed twice") }, ["vault", "action"]),
      response: { 200: obj({ id: str(), nonce: str(), leaf: nul(str("stateful leaf to sign with; null = stateless")), mode: str(), message: str("hex, informational"), domain: str() }), ...errors },
    },
  }, async (req) => A.prepare(c, await auth(req), req.body as any));

  app.post("/v1/actions/execute", {
    schema: {
      tags: ["actions"], security: sec, summary: "Step 2: submit the SHRINCS signature",
      description: "Verified off-chain, then relayed. Stateful signatures reserve (burn) a leaf on chain, which needs the guardian: the response is `needs_guardian` with `tx` to sign with the Privy wallet and submit via /v1/tx/{id}/submit. Stateless: `done`. Withdrawals ignore the relayer's daily budget and the per-account tx count; `503 relayer_unavailable` (`selfPay: true`) means the relayer cannot pay: send the same action from the guardian wallet as fee payer.",
      body: strict({ id: str(), signature: str("SHRINCS signature, base64") }, ["id", "signature"]),
      response: { 200: obj({ status: str("needs_guardian | done"), tx: TxToSign, signature: str("final transaction (done)") }), ...errors },
    },
  }, async (req) => A.execute(c, await auth(req), req.body as any));

  app.post("/v1/sessions/revoke-guardian", {
    schema: {
      tags: ["actions"], security: sec, summary: "Revoke a session key with the Privy wallet (no SHRINCS needed)",
      body: strict({ vault: b58(), key: b58("session public key") }, ["vault", "key"]), response: { 200: obj({ tx: TxToSign }), ...errors },
    },
  }, async (req) => A.revokeByGuardian(c, await auth(req), req.body as any));

  app.post("/v1/tx/:id/submit", {
    schema: {
      tags: ["actions", "trading"], security: sec, summary: "Submit signatures for a prepared transaction",
      description: "Send either `signatures` ({ signerPubkey: base58 ed25519 signature over the message }) or `signedTx` (base64 VersionedTransaction with the same message). The relayer co-signs and sends. For an action_open tx this also uploads the SHRINCS signature and runs the action.",
      params: strict({ id: str() }, ["id"]),
      body: strict({ signatures: obj({}), signedTx: str() }),
      response: { 200: obj({ signature: str("final transaction signature") }), ...errors },
    },
  }, async (req) => A.submitParked(c, await auth(req), (req.params as any).id, req.body as any));

  // ---------------- trading ----------------
  app.post("/v1/swap/quote", {
    schema: {
      tags: ["trading"], security: sec, summary: "Quote and build a session-key swap",
      description: "Checks the key's rules (clear `rule_violation` errors), gets a route, builds the tx with the relayer as fee payer. Sign `tx.message` with the session key and submit within `expiresInSec`.",
      body: strict({ vault: b58(), sessionKey: b58(), mint: b58("token to buy/sell against SOL"), side: str("", { enum: ["buy", "sell"] }), amount: u64s("buy: lamports in; sell: raw token units in"), slippageBps: int() }, ["vault", "sessionKey", "mint", "side", "amount", "slippageBps"]),
      response: {
        200: obj({
          tx: TxToSign,
          quote: obj({ side: str(), mint: str(), inAmount: str(), outAmount: str(), minOut: str(), priceImpactPct: num(), route: arr(str()), routeId: int("1 Jupiter, 2 pump.fun curve, 4 PumpSwap"), feeBps: int(), platformFeeLamports: str(), expiresInSec: int() }),
        }),
        ...errors,
      },
    },
  }, async (req) => {
    const u = await auth(req);
    const b = req.body as any;
    // Stealth: a vault that switched it on trades from its rotating sub-wallets
    if (await St.isOn(c, b.vault)) return St.quote(c, u, b);
    return W.quote(c, u, b);
  });

  // ---------------- $ENSHRINC ----------------
  app.post("/v1/token/buy", {
    schema: {
      tags: ["token"], security: sec, summary: "Build a SOL -> $ENSHRINC swap for the Privy wallet",
      description: "Only when the CA is set. Returns an unsigned transaction paid and signed by the user's Privy wallet; send it from the wallet, then call GET /v1/me?fresh=1 to refresh the tier.",
      body: strict({ lamports: u64s(), slippageBps: int() }, ["lamports"]),
      response: { 200: obj({ transaction: str("base64 VersionedTransaction"), outAmount: str(), priceImpactPct: num() }), ...errors },
    },
  }, async (req) => {
    const u = await auth(req);
    const s = await c.settings.get();
    if (!s.token.ca) throw new ApiError(404, "not_found", "Token is not live yet");
    if (!u.wallet) throw bad("No Privy Solana wallet");
    const b = req.body as { lamports: string; slippageBps?: number };
    const qs = new URLSearchParams({ inputMint: WSOL_MINT.toBase58(), outputMint: s.token.ca, amount: b.lamports, slippageBps: String(b.slippageBps ?? 100) });
    const headers: Record<string, string> = { "content-type": "application/json", ...(c.env.jupiterKey ? { "x-api-key": c.env.jupiterKey } : {}) };
    const q: any = await (await fetch(`${c.env.jupiterBase}/swap/v1/quote?${qs}`, { headers, signal: AbortSignal.timeout(8000) })).json();
    if (!q.outAmount) throw new ApiError(502, "no_route", "No route to $ENSHRINC right now");
    const sw: any = await (await fetch(`${c.env.jupiterBase}/swap/v1/swap`, {
      method: "POST", headers, signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ quoteResponse: q, userPublicKey: u.wallet, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, prioritizationFeeLamports: "auto" }),
    })).json();
    if (!sw.swapTransaction) throw new ApiError(502, "no_route", "Could not build the swap");
    return { transaction: sw.swapTransaction, outAmount: q.outAmount, priceImpactPct: Math.abs(Number(q.priceImpactPct ?? 0)) * 100 };
  });

  app.post("/v1/token/send", {
    schema: {
      tags: ["token"], security: sec, summary: "Broadcast the $ENSHRINC buy signed by the Privy wallet",
      description: "The transaction from POST /v1/token/buy after the Privy wallet signed it. Only transactions paid by your own Privy wallet are relayed; the relayer signs nothing.",
      body: strict({ signedTx: str("base64 VersionedTransaction") }, ["signedTx"]),
      response: { 200: obj({ signature: str() }), ...errors },
    },
  }, async (req) => {
    const u = await auth(req);
    let tx: VersionedTransaction;
    try { tx = VersionedTransaction.deserialize(Buffer.from((req.body as { signedTx: string }).signedTx, "base64")); } catch { throw bad("Bad transaction"); }
    const payer = tx.message.staticAccountKeys[0]?.toBase58();
    if (!payer || !u.wallets.includes(payer)) throw bad("The transaction must be paid by your Privy wallet");
    if (tx.signatures.length !== tx.message.header.numRequiredSignatures || tx.signatures.some((s) => s.every((b) => b === 0))) throw bad("The transaction is not fully signed");
    try {
      const sig = await c.chain.conn.sendRawTransaction(tx.serialize(), { maxRetries: 5 });
      return { signature: sig };
    } catch (e: any) {
      throw new ApiError(422, "tx_failed", String(e?.message ?? e).split("\n")[0].slice(0, 200));
    }
  });

  // ---------------- Enshrinc Launch (hidden update) ----------------
  // Kept out of the public OpenAPI spec (hide) while hidden updates must leave no trace; every route 404s unless switched on.
  const launchOn = (req: FastifyRequest) => requireFeature(c, req, "launch");
  app.post("/v1/launch/metadata", {
    onRequest: launchOn,
    bodyLimit: 1_600_000,
    schema: {
      hide: true, tags: ["launch"], security: sec, summary: "Upload coin metadata (name, ticker, image, links)", description: "Hosted by this API; returns the `uri` for the launch.",
      body: strict({ name: str(), symbol: str(), description: str(), website: str(), twitter: str(), telegram: str(), image: str("data:image/...;base64,...") }, ["name", "symbol", "image"]),
      response: { 200: obj({ uri: str(), image: str() }), ...errors },
    },
  }, async (req) => { return L.uploadMeta(c, await auth(req), req.body as any); });

  // short path: the uri is stored on chain inside the launch tx (size-bound)
  app.get("/l/:id", { schema: { hide: true } }, async (req, reply) => {
    const a = await L.asset(c, (req.params as any).id);
    return reply.header("cache-control", "public, max-age=31536000, immutable").header("access-control-allow-origin", "*").type(a.mime).send(a.body);
  });

  app.post("/v1/launch/quote", {
    onRequest: launchOn,
    schema: {
      hide: true, tags: ["launch"], security: sec, summary: "Build the launch transaction (create on pump.fun with the vault as creator + first buy)",
      description: "Sign `tx.message` with the session key AND the new mint keypair, then POST /v1/tx/{id}/submit.",
      body: strict({ vault: b58(), sessionKey: b58(), mint: b58("new mint keypair's public key"), name: str(), symbol: str(), uri: str(), buyLamports: u64s(), sellBps: int("max % of supply (bps) the dev may sell/withdraw per day"), noWithdraw: bool(), slippageBps: int() },
        ["vault", "sessionKey", "mint", "name", "symbol", "uri", "buyLamports", "sellBps", "noWithdraw", "slippageBps"]),
      response: { 200: obj({ tx: TxToSign, quote: obj({ createBudgetLamports: str(), buyLamports: str(), outAmount: str(), minOut: str(), feeBps: int(), expiresInSec: int() }) }), ...errors },
    },
  }, async (req) => { return L.quoteLaunch(c, await auth(req), req.body as any); });

  app.post("/v1/launch/tighten", {
    onRequest: launchOn,
    schema: {
      hide: true, tags: ["launch"], security: sec, summary: "Tighten a launch's rules (Privy wallet signs; can never loosen)",
      body: strict({ vault: b58(), mint: b58(), sellBps: int(), noWithdraw: bool() }, ["vault", "mint", "sellBps", "noWithdraw"]), response: { 200: obj({ tx: TxToSign }), ...errors },
    },
  }, async (req) => { return L.tighten(c, await auth(req), req.body as any); });

  app.post("/v1/launch/claim", {
    onRequest: launchOn,
    schema: {
      hide: true, tags: ["launch"], security: sec, summary: "Collect creator fees into the vault (buyback share goes to the $ENSHRINC buyback)",
      body: strict({ vault: b58() }, ["vault"]), response: { 200: obj({ signature: str(), lamports: str() }), ...errors },
    },
  }, async (req) => { return L.claim(c, await auth(req), req.body as any); });

  app.get("/v1/vaults/:address/launches", {
    onRequest: launchOn,
    schema: {
      hide: true, tags: ["launch"], security: sec, summary: "Coins launched from this vault and claimable creator fees", params: vaultParam,
      response: { 200: obj({ claimableLamports: str(), items: arr(obj({ mint: str(), name: nul(str()), symbol: nul(str()), image: nul(str()), createdAt: str(), rules: nul(obj({ sellBps: int(), noWithdraw: bool() })) })) }), ...errors },
    },
  }, async (req) => { const u = await auth(req); return L.myLaunches(c, u, (req.params as any).address); });

  app.get("/v1/launch/:mint", {
    onRequest: launchOn,
    schema: {
      hide: true, tags: ["launch", "public"], summary: "Public coin page data: dev wallet rules, what the dev sold, transactions",
      params: strict({ mint: b58() }, ["mint"]),
      response: { 200: obj({}, [], { additionalProperties: true }), ...errors },
    },
  }, async (req) => { return L.publicLaunch(c, (req.params as any).mint); });

  // Link previews for X: nginx sends app.enshrinc.com/c/<mint> here; the SPA's index.html with the coin's OG tags.
  app.get("/c/:mint", { schema: { hide: true } }, async (req, reply) => {
    const visible = await requireFeature(c, req, "launch").then(() => true, () => false);
    const html = await L.coinPageHtml(c, String((req.params as any).mint), visible);
    return reply.header("cache-control", "public, max-age=60").type("text/html; charset=utf-8").send(html);
  });

  // ---------------- Quantum Exposure Scanner (hidden update, public, no login) ----------------
  const scanDeps = Sc.scanDeps(c);
  const scanParam = strict({ address: b58("any Solana address") }, ["address"]);
  const scanLimit = { rateLimit: { max: Sc.SCAN.perIpPerMinute, timeWindow: 60_000 } };
  app.get("/v1/scan/:address", {
    config: scanLimit,
    schema: { hide: true, tags: ["public"], summary: "Quantum exposure report for any address", params: scanParam, response: { 200: obj({}, [], { additionalProperties: true }), ...errors } },
  }, async (req, reply) => {
    await requireFeature(c, req, "scanner");
    const r = await Sc.scan(scanDeps, (req.params as any).address);
    reply.header("cache-control", "public, max-age=60");
    return { ...r, headline: Sc.headline(r) };
  });
  app.get("/v1/scan/:address/card.png", {
    config: { rateLimit: { max: 60, timeWindow: 60_000 } }, schema: { hide: true, params: scanParam },
  }, async (req, reply) => {
    await requireFeature(c, req, "scanner");
    const r = await Sc.scan(scanDeps, (req.params as any).address);
    const k = `scan:png:${r.address}:${r.scannedAt}`;
    const hit = await c.kv.get(k);
    const png = hit ? Buffer.from(hit, "base64") : await Sc.cardPng(r);
    if (!hit) await c.kv.set(k, png.toString("base64"), Sc.SCAN.cacheSec);
    return reply.header("cache-control", "public, max-age=900").type("image/png").send(png);
  });
  // Link previews for X: nginx sends app.enshrinc.com/scan[/<address>] here; the SPA's index.html with OG tags.
  const scanPage = async (req: FastifyRequest, reply: any) => {
    const visible = await requireFeature(c, req, "scanner").then(() => true, () => false);
    const raw = (req.params as any)?.address as string | undefined;
    let address: string | null = null;
    try { if (raw) address = new PublicKey(raw).toBase58(); } catch { /* bad address: page without a report */ }
    const report = visible && address ? await Sc.scan(scanDeps, address).catch(() => null) : null;
    const html = await Sc.scanPageHtml(c, address, visible, report);
    return reply.header("cache-control", "public, max-age=60").type("text/html; charset=utf-8").send(html);
  };
  app.get("/scan", { config: scanLimit, schema: { hide: true } }, scanPage);
  app.get("/scan/:address", { config: scanLimit, schema: { hide: true } }, scanPage);

  // ---------------- Lend your bag (hidden update) ----------------
  // Hidden from the OpenAPI spec; every route 404s unless switched on (or admin-only with a preview token).
  const lendOn = (req: FastifyRequest) => requireFeature(c, req, "lend");
  const mParam = strict({ address: b58("mandate address") }, ["address"]);
  const any = obj({}, [], { additionalProperties: true });
  const H = (summary: string, extra: Record<string, unknown> = {}) => ({ hide: true, tags: ["lend"], summary, response: { 200: any, ...errors }, ...extra });
  const LendRules = (Action as any).oneOf[2].properties.rules;

  app.get("/v1/lend/traders", { onRequest: lendOn, schema: H("Showcase: traders with a public profile and their on-chain results", { querystring: strict({ sort: str("", { enum: ["pnl", "volume", "drawdown"] }) }, []) }) },
    async (req) => Lend.traders(c, req.query as any));
  app.get("/v1/lend/traders/:handle", { onRequest: lendOn, schema: H("Trader profile and their mandates", { params: strict({ handle: str() }, ["handle"]) }) },
    async (req) => Lend.trader(c, (req.params as any).handle));
  app.get("/v1/lend/profile", { onRequest: lendOn, schema: H("Your trader profile", { security: sec }) }, async (req) => Lend.getProfile(c, await auth(req)));
  app.post("/v1/lend/profile", {
    onRequest: lendOn,
    schema: H("Create / update your trader profile", { security: sec, body: strict({ handle: str(), bio: str(), payout: b58("where your share is paid (default: your Privy wallet)"), public: bool(), accepting: bool("take requests from owners") }, ["handle", "public", "accepting"]) }),
  }, async (req) => Lend.saveProfile(c, await auth(req), req.body as any));

  app.get("/v1/lend/requests", { onRequest: lendOn, schema: H("Open requests you sent (owner) and received (trader)", { security: sec }) }, async (req) => Lend.listRequests(c, await auth(req)));
  app.post("/v1/lend/requests", {
    onRequest: lendOn,
    schema: H("Owner asks a trader to manage a mandate", { security: sec, body: strict({ vault: b58(), trader: str("handle"), amount: u64s("lamports"), shareBps: int(), rules: LendRules, note: str() }, ["vault", "trader", "amount", "shareBps", "rules"]) }),
  }, async (req) => Lend.createRequest(c, await auth(req), req.body as any));
  app.post("/v1/lend/requests/:id", {
    onRequest: lendOn,
    schema: H("Trader accepts (with the public key their browser generated) or declines; owner cancels", { security: sec, params: strict({ id: str() }, ["id"]), body: strict({ accept: bool(), key: b58() }, ["accept"]) }),
  }, async (req) => Lend.answerRequest(c, await auth(req), (req.params as any).id, req.body as any));

  app.post("/v1/lend/prepare", {
    onRequest: lendOn,
    schema: H("Step 1 of a SHRINCS-signed mandate (then /v1/actions/execute)", {
      security: sec,
      body: strict({
        vault: b58(), mode: str("", { enum: ["stateful", "stateless"] }), minLeaf: u64s(),
        action: strict({ kind: str("", { enum: ["create_mandate"] }), key: b58("trader's session public key"), payout: b58("trader's payout address"), amount: u64s("lamports"), shareBps: int(), rules: LendRules, requestId: str() },
          ["kind", "key", "payout", "amount", "shareBps", "rules"]),
      }, ["vault", "action"]),
    }),
  }, async (req) => A.prepare(c, await auth(req), req.body as any));

  app.get("/v1/lend/mandates", { onRequest: lendOn, schema: H("Mandates you lent (owner) and trade (trader)", { security: sec }) }, async (req) => Lend.mine(c, await auth(req)));
  app.get("/v1/lend/invite/:address", { onRequest: lendOn, schema: H("Invite link preview: the mandate's terms", { params: mParam }) }, async (req) => Lend.invite(c, (req.params as any).address));
  app.get("/v1/lend/mandates/:address", { onRequest: lendOn, schema: H("Mandate: live state, positions at liquidation value, PnL, drawdown", { security: sec, params: mParam }) },
    async (req) => Lend.view(c, await auth(req), (req.params as any).address));
  app.get("/v1/lend/mandates/:address/history", { onRequest: lendOn, schema: H("Mandate trades", { security: sec, params: mParam }) },
    async (req) => Lend.history(c, await auth(req), (req.params as any).address));
  app.get("/v1/lend/mandates/:address/claim", { onRequest: lendOn, schema: H("Message the invite link's key signs to join", { security: sec, params: mParam }) },
    async (req) => { const u = await auth(req); return { message: Lend.claimMessage((req.params as any).address, u.id) }; });
  app.post("/v1/lend/mandates/:address/claim", { onRequest: lendOn, schema: H("Join a mandate from an invite link (ed25519 signature of the claim message, base58)", { security: sec, params: mParam, body: strict({ signature: str() }, ["signature"]) }) },
    async (req) => Lend.claim(c, await auth(req), (req.params as any).address, req.body as any));
  app.post("/v1/lend/mandates/:address/quote", {
    onRequest: lendOn,
    schema: H("Trader: build a swap of the mandate (sign tx with the mandate key, then /v1/tx/{id}/submit)", {
      security: sec, params: mParam,
      body: strict({ sessionKey: b58(), mint: b58(), side: str("", { enum: ["buy", "sell"] }), amount: u64s(), slippageBps: int() }, ["sessionKey", "mint", "side", "amount", "slippageBps"]),
    }),
  }, async (req) => Lend.quote(c, await auth(req), (req.params as any).address, req.body as any));
  app.post("/v1/lend/mandates/:address/settle", { onRequest: lendOn, schema: H("Pay the trader's due share (no open positions, above the high-water mark)", { security: sec, params: mParam }) },
    async (req) => Lend.settle(c, await auth(req), (req.params as any).address));
  app.post("/v1/lend/mandates/:address/close", { onRequest: lendOn, schema: H("Owner: close (Privy wallet signs); SOL back now, positions swept to the wallet", { security: sec, params: mParam }) },
    async (req) => Lend.close(c, await auth(req), (req.params as any).address));
  app.post("/v1/lend/mandates/:address/sweep", { onRequest: lendOn, schema: H("Owner: retry moving a closed mandate's positions to the wallet", { security: sec, params: mParam }) },
    async (req) => { await Lend.ownerOf(c, await auth(req), (req.params as any).address); return Lend.sweep(c, (req.params as any).address); });

  // ---------------- Stealth (hidden update) ----------------
  // Hidden from the OpenAPI spec; every route 404s unless switched on (or admin-only with a preview token).
  const stealthOn = (req: FastifyRequest) => requireFeature(c, req, "stealth");
  const SH = (summary: string, extra: Record<string, unknown> = {}) => ({ hide: true, tags: ["stealth"], security: sec, summary, response: { 200: any, ...errors }, ...extra });
  app.get("/v1/stealth/:address", { onRequest: stealthOn, schema: SH("Stealth state of a vault: on/off, sub-wallets and their balances", { params: vaultParam }) },
    async (req) => St.status(c, await auth(req), (req.params as any).address));
  app.post("/v1/stealth/toggle", { onRequest: stealthOn, schema: SH("Switch Stealth on/off: a tx for the Privy wallet (guardian) to sign, then /v1/tx/{id}/submit", { body: strict({ vault: b58(), on: bool() }, ["vault", "on"]) }) },
    async (req) => St.toggle(c, await auth(req), req.body as any));
  app.post("/v1/stealth/gather", { onRequest: stealthOn, schema: SH("Move everything (or one token) from the sub-wallets back into the vault; relayer pays", { body: strict({ vault: b58(), mint: b58() }, ["vault"]) }) },
    async (req) => St.gather(c, await auth(req), req.body as any));

  // ---------------- Limit / TP / SL orders (hidden update) ----------------
  const ordersOn = (req: FastifyRequest) => requireFeature(c, req, "orders");
  const OH = (summary: string, extra: Record<string, unknown> = {}) => ({ hide: true, tags: ["orders"], security: sec, summary, response: { 200: any, ...errors }, ...extra });
  app.get("/v1/orders/keys/:address", { onRequest: ordersOn, schema: OH("Session keys of this vault the server may use to fill orders", { params: vaultParam }) },
    async (req) => Ord.trustedKeys(c, await auth(req), (req.params as any).address));
  app.post("/v1/orders/keys", { onRequest: ordersOn, schema: OH("Trust a session key to the server (sealed at rest) so orders fill while the app is closed; it still trades only under its on-chain rules", { body: strict({ vault: b58(), secret: str("base58 session key (64-byte export format)", { maxLength: 100 }) }, ["vault", "secret"]) }) },
    async (req) => Ord.trustKey(c, await auth(req), req.body as any));
  app.post("/v1/orders/keys/forget", { onRequest: ordersOn, schema: OH("Remove a trusted key from the server; its active orders are cancelled", { body: strict({ vault: b58(), key: b58() }, ["vault", "key"]) }) },
    async (req) => Ord.forgetKey(c, await auth(req), req.body as any));
  app.get("/v1/orders/list/:address", { onRequest: ordersOn, schema: OH("Orders of a vault: active (default) or done (filled, cancelled, failed, expired)", { params: vaultParam, querystring: strict({ status: str("", { enum: ["active", "done"] }) }) }) },
    async (req) => Ord.list(c, await auth(req), (req.params as any).address, (req.query as any).status ?? "active"));
  app.post("/v1/orders", {
    onRequest: ordersOn,
    schema: OH("Place an order. limit_buy: buy `amount` lamports when price <= trigger. take_profit / stop_loss: sell `amount` raw units or `sellBps` of the holding when price >= / <= trigger. trailing_stop: sell when price falls `trailBps` from its peak. Trigger: `triggerPrice` (USD) or `triggerPct` from the current price.", {
      body: strict({
        vault: b58(), sessionKey: b58(), mint: b58(), kind: str("", { enum: [...Ord.KINDS] }), amount: u64s(), sellBps: int(), triggerPrice: num(), triggerPct: num(), trailBps: int(),
        slippageBps: int(), expiresInSec: int(), ocoWith: str("id of an active sell order of the same token: the first to fill cancels the other"),
      }, ["vault", "sessionKey", "mint", "kind", "slippageBps"]),
    }),
  }, async (req) => Ord.create(c, await auth(req), req.body as any));
  app.post("/v1/orders/:id/cancel", { onRequest: ordersOn, schema: OH("Cancel an active order", { params: strict({ id: str() }, ["id"]) }) },
    async (req) => Ord.cancel(c, await auth(req), (req.params as any).id));

  // ---------------- Telegram trading bot (hidden update) ----------------
  const tgOn = (req: FastifyRequest) => requireFeature(c, req, "tgbot");
  app.get("/v1/tg/links/:address", { onRequest: tgOn, schema: OH("Telegram chats linked to this vault, and the bot's username", { params: vaultParam }) },
    async (req) => Tg.linksOf(c, await auth(req), (req.params as any).address));
  app.post("/v1/tg/link", { onRequest: tgOn, schema: OH("One-time t.me link (10 min) that connects a Telegram chat to this vault and a session key already trusted for orders", { body: strict({ vault: b58(), sessionKey: b58() }, ["vault", "sessionKey"]) }) },
    async (req) => Tg.createLink(c, await auth(req), req.body as any));
  app.post("/v1/tg/unlink", { onRequest: tgOn, schema: OH("Disconnect every Telegram chat of this vault", { body: strict({ vault: b58() }, ["vault"]) }) },
    async (req) => Tg.unlink(c, await auth(req), req.body as any));

  // ---------------- hooks ----------------
  app.post("/v1/hooks/telegram", { config: { rateLimit: false }, schema: { tags: ["hooks"], hide: true } }, async (req, reply) => {
    if (!c.env.tgBotToken || !Tg.secretOk(Tg.webhookSecret(c.env.tgBotToken, c.env.tgWebhookSecret), req.headers["x-telegram-bot-api-secret-token"])) return reply.status(401).send({ error: "unauthorized", message: "bad secret" });
    Tg.onUpdate(c, req.body);
    return { ok: true };
  });
  app.post("/v1/hooks/helius", { schema: { tags: ["hooks"], summary: "Helius webhook: re-index touched vaults", hide: true } }, async (req, reply) => {
    const secret = c.env.heliusWebhookSecret;
    const got = String(req.headers.authorization ?? "");
    if (!secret || got.length !== secret.length || !timingSafeEqual(Buffer.from(got), Buffer.from(secret))) return reply.status(401).send({ error: "unauthorized", message: "bad secret" });
    const txs = Array.isArray(req.body) ? (req.body as any[]) : [];
    const addrs = new Set<string>();
    for (const t of txs.slice(0, 100)) for (const a of t?.accountData ?? []) if (typeof a?.account === "string") addrs.add(a.account);
    if (addrs.size) {
      const { rows } = await c.db.query("SELECT address FROM vaults WHERE address = ANY($1) UNION SELECT vault FROM token_accounts WHERE address = ANY($1) UNION SELECT vault FROM stealth_subs WHERE address = ANY($1)", [[...addrs]]);
      for (const r of rows) c.poke(r.address ?? r.vault);
    }
    return { ok: true };
  });

  if (c.env.adminPath) await registerAdmin(app, c, { staticDir: c.env.adminStaticDir });

  return app;
}
