// JSON schemas for requests and responses; @fastify/swagger turns them into the OpenAPI spec
// (GET /v1/openapi.json, docs/api/openapi.json). Responses allow extra fields so serialization
// never drops data; nullable fields are declared nullable so they are not coerced.
type J = Record<string, unknown>;
export const str = (description?: string, extra: J = {}): J => ({ type: "string", ...(description ? { description } : {}), ...extra });
export const num = (description?: string): J => ({ type: "number", ...(description ? { description } : {}) });
export const int = (description?: string): J => ({ type: "integer", ...(description ? { description } : {}) });
export const bool = (description?: string): J => ({ type: "boolean", ...(description ? { description } : {}) });
export const nul = (s: J): J => ({ ...s, type: [s.type as string, "null"] });
export const arr = (items: J, description?: string): J => ({ type: "array", items, ...(description ? { description } : {}) });
export const obj = (properties: Record<string, J>, required: string[] = [], extra: J = {}): J => ({ type: "object", properties, required, additionalProperties: true, ...extra });
export const strict = (properties: Record<string, J>, required: string[] = []): J => ({ type: "object", properties, required, additionalProperties: false });

export const b58 = (d = "base58 address") => str(d, { pattern: "^[1-9A-HJ-NP-Za-km-z]{32,44}$" });
export const u64s = (d = "unsigned integer as decimal string") => str(d, { pattern: "^[0-9]{1,20}$" });

export const Err = obj({ error: str("machine code: bad_request | unauthorized | forbidden | not_found | limit | rule_violation | tier_limit | paused | tx_rejected | tx_failed | stale | quote_expired | no_route | ..."), message: str("human readable"), rule: str("for rule_violation: per_trade_limit | daily_limit | token_not_allowed | slippage | expired | route_not_allowed | price_impact") }, ["error", "message"]);

export const errors = { 400: Err, 401: Err, 403: Err, 404: Err, 409: Err, 422: Err, 429: Err, 502: Err, 503: Err };

export const Tier = obj({ id: str(), name: str(), minUsd: num("USD value of $ENSHRINC needed"), maxSessionKeys: int(), feeBps: int("platform fee per trade, basis points"), features: obj({}, [], { description: "feature id -> included (only features that are switched on)" }) });

export const Rules = strict({
  mode: str("allowlist = only `mints`; any = any token", { enum: ["allowlist", "any"] }),
  routes: int("bitmask: 1 Jupiter, 2 pump.fun curve, 4 PumpSwap"),
  maxSlippageBps: int(),
  perTradeLamports: u64s("max SOL per buy, lamports"),
  dailyLamports: u64s("max SOL bought per UTC day, lamports"),
  expiresAt: int("unix seconds"),
  mints: arr(b58(), "allowed token mints (allowlist mode), max 8"),
}, ["mode", "routes", "maxSlippageBps", "perTradeLamports", "dailyLamports", "expiresAt"]);

export const Action = {
  description: "Owner action. The browser builds the signed bytes itself with the SDK (`actionMessage`).",
  oneOf: [
    strict({ kind: str("", { enum: ["withdraw_sol"] }), to: b58(), amount: u64s("lamports") }, ["kind", "to", "amount"]),
    strict({ kind: str("", { enum: ["withdraw_spl"] }), mint: b58(), to: b58("recipient wallet (tokens go to its associated token account)"), amount: u64s("raw token units"), tokenProgram: b58() }, ["kind", "mint", "to", "amount"]),
    strict({ kind: str("", { enum: ["create_session"] }), key: b58("session public key (generated in the browser)"), rules: Rules }, ["kind", "key", "rules"]),
    strict({ kind: str("", { enum: ["update_session"] }), key: b58(), rules: Rules }, ["kind", "key", "rules"]),
    strict({ kind: str("", { enum: ["revoke_session"] }), key: b58() }, ["kind", "key"]),
  ],
};

export const TxToSign = obj({
  id: str("pending transaction id (valid ~3 min, single use)"),
  message: str("base64 v0 message; sign these exact bytes (VersionedTransaction)"),
  signers: arr(b58(), "who must sign besides the relayer"),
}, ["id", "message", "signers"]);

export const TokenInfo = obj({
  mint: str(), name: str("plain text, render as text only"), symbol: str(), decimals: int(), icon: nul(str("https URL or null")), tokenProgram: nul(str()),
  priceUsd: nul(num()), mcapUsd: nul(num()), liquidityUsd: nul(num()), stage: str("bonding_curve | graduated | amm | unknown"), launchpad: nul(str()),
  verified: bool(), priceChange24h: nul(num()),
  links: obj({ website: nul(str()), twitter: nul(str()), telegram: nul(str()) }),
});

export const VaultInfo = obj({
  address: str(), nonce: str(), nextLeaf: str("next stateful signature slot"), statefulLeft: int(), depth: int(), shape: int(), pubkey: str("SHRINCS public key, hex"),
  guardian: str(), lamports: str(), spendableLamports: str(), rentReserveLamports: str(),
});

export const Session = obj({
  address: str("session PDA"), key: str("session public key"), rules: obj({ mode: str(), routes: int(), maxSlippageBps: int(), perTradeLamports: str(), dailyLamports: str(), expiresAt: int(), mints: arr(str()) }),
  expired: bool(), dailyLeftLamports: str(), spentTodayLamports: str(), volumeLamports: str(), trades: int(),
});

export const Event = obj({
  id: int(), kind: str("deposit | withdraw | swap | session_create | session_update | session_revoke | vault_create | rejected"), ok: bool(), signature: str(),
  mint: nul(str("null = SOL")), amount: nul(str("raw token units")), solAmount: nul(str("lamports")), side: nul(str("buy | sell")), fee: nul(str("platform fee, lamports")),
  sessionKey: nul(str()), counterparty: nul(str("deposit source / withdrawal recipient")), error: nul(str()), slot: nul(int()), time: str("ISO time"),
});
