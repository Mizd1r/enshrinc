# Enshrinc internal API

Base URL `https://api.enshrinc.com`. Full spec: [`openapi.json`](openapi.json) (live: `/v1/openapi.json`, Swagger UI: `/docs`).
Source: `apps/api` (Fastify + Postgres + Redis). The web app is a thin client over this API.

## Rules the client must follow

- **The SHRINCS key never leaves the browser.** Nothing in this API accepts a seed, a secret key or a mnemonic.
- **Build the signed bytes yourself.** For owner actions, `prepare` returns `nonce` and `leaf`; build the message with the SDK
  (`actionMessage(program, vault, BigInt(nonce), actionFromJson(action))`) and sign *that*. The `message` field in the response
  is informational. A compromised server cannot get a different action signed.
- **Session keys and the Privy wallet sign only what they are shown.** Two-step endpoints return
  `tx = { id, message, signers }`. `message` is a base64 v0 message: deserialize it (`VersionedMessage.deserialize`), check it
  (fee payer = relayer from `/v1/config`), sign it, then `POST /v1/tx/{id}/submit`. A pending tx lives about 3 minutes and can be submitted once.
- Amounts are decimal strings in base units (lamports or raw token units).
- Token metadata (`name`, `symbol`, `icon`, links) comes from third parties. It is cleaned on the server, but render it as text only.

## Auth

`Authorization: Bearer <Privy access token>`. The Privy Solana wallet is the vault **guardian**: it co-signs stateful
signature-slot reservations and can revoke session keys. It cannot withdraw. Tier holdings are read from this wallet.

## Flows

**First login.** `GET /v1/config` → `GET /v1/me`. If `vaults` is empty: generate 24 words and the SHRINCS key in the browser, then
`POST /v1/vaults { pubkey }`. The relayer pays the rent.

**New device.** Enter the 24 words, derive the public key, then `POST /v1/vaults { pubkey }`. This links the existing vault (`created: false`).

**Owner action** (withdraw SOL/SPL, create/update/revoke a session key):
1. `POST /v1/actions/prepare { vault, action, minLeaf? }` returns `{ id, nonce, leaf, mode }`. Pass `minLeaf` = (highest
   stateful slot this device ever signed) + 1: a slot is then never signed twice, even if an earlier action never landed
   (the program accepts any slot at or above its counter). Check the vault's `next_leaf` on chain yourself, not only here.
2. Sign in the browser: `shrincs.sign(actionMessage(...), DOMAIN, sk, leaf)` (`leaf = null` means stateless).
3. `POST /v1/actions/execute { id, signature }`. The server verifies the signature off-chain first.
   - `status: "done"` (stateless): the response includes `signature`.
   - `status: "needs_guardian"` (stateful): sign `tx.message` with the Privy wallet, then `POST /v1/tx/{id}/submit`. The response includes the final `signature`.
   - `503 relayer_unavailable` (`selfPay: true`): the relayer cannot pay right now. Nothing was sent. Run the same action
     with the guardian (Privy wallet) as fee payer and signature-buffer authority, straight to an RPC: the program accepts
     any signer there. The web app does this in `apps/web/src/lib/selfpay.ts`; the SHRINCS signature can be reused if
     the vault nonce and slot did not move.

Withdrawals (`withdraw_sol`, `withdraw_spl`) are not limited by the relayer's daily budget or the per-account daily
transaction count; only the per-IP rate limit and the off-chain signature check apply. The exceptions answer
`relayer_unavailable`: the relayer wallet is low on SOL, or a token withdrawal must create the recipient's token account
(rent the relayer never gets back) and the daily budget is used up.

**Session keys.** The browser generates the session keypair and keeps it; it holds 0 SOL. Create it with the owner action `create_session`
(`rules`: `mode` any/allowlist, `routes` bitmask, `maxSlippageBps`, `perTradeLamports`, `dailyLamports`, `expiresAt`, `mints`).
List keys with `GET /v1/vaults/{vault}/sessions`, which includes today's remaining limit.
Revoke with SHRINCS (`revoke_session`) or with the Privy wallet (`POST /v1/sessions/revoke-guardian`, then submit).

**Trade.** `POST /v1/swap/quote { vault, sessionKey, mint, side, amount, slippageBps }` returns `{ tx, quote }`.
Sign `tx.message` with the session key, then `POST /v1/tx/{id}/submit` within `quote.expiresInSec`. The relayer pays the network fee and
the platform fee (`quote.feeBps`, set by tier) goes to the treasury on chain.

**Before any key signs a server-built transaction**, decode it and check it: fee payer = relayer, your key is a read-only
signer, only the expected program instruction (slot reservation for *your* message hash and slot, one revoke, or one swap
with the amount and `minOut` you were quoted). `apps/web/src/lib/txcheck.ts` is the reference implementation.

**Token card.** `GET /v1/tokens/{mint}` (price, market cap, liquidity, stage, links) and `GET /v1/tokens/{mint}/chart?range=1h|6h|24h|7d`
(USD candles `[time, open, high, low, close, volume]` of the deepest pool, oldest first; empty when there is no pool yet).

**Balances and history.** `GET /v1/vaults/{vault}/balances` returns SOL, tokens and USD. `/history` lists deposits, withdrawals, trades
(per key), key changes and rejected txs, with a cursor. `/positions` gives average cost and PnL in SOL.

**$ENSHRINC tier.** `GET /v1/me` → `tier`. If `/v1/config` has `token.ca`: call `POST /v1/token/buy { lamports }`, which returns a transaction
for the Privy wallet to sign; broadcast it with `POST /v1/token/send { signedTx }` (only transactions paid by your own Privy wallet
are accepted; the relayer signs nothing). After that, `GET /v1/me?fresh=1` shows the new tier at once. If there is no CA, the app is in
beta mode and the tier is set by the admin.

## Errors

`{ error, message, ... }` with an HTTP status:

| status | error | meaning |
| --- | --- | --- |
| 400 | `bad_request` | invalid input |
| 401 | `unauthorized` | no or expired Privy token |
| 403 / 404 | `forbidden` / `not_found` | not your vault / unknown |
| 409 | `stale`, `quote_expired`, `already_submitted` | state moved, so prepare or quote again |
| 422 | `rule_violation` + `rule` | the trade breaks a session-key rule: `per_trade_limit`, `daily_limit`, `token_not_allowed`, `slippage`, `expired`, `route_not_allowed`, `price_impact` |
| 422 | `tier_limit` | too many active session keys for the tier |
| 422 | `bad_signature`, `tx_rejected`, `tx_failed` | SHRINCS signature invalid / simulation or on-chain failure (message is readable) |
| 429 | `limit` | rate limit, per-account or per-key daily limit, relayer daily budget (`scope: relayer_budget`) |
| 502 | `no_route` | no swap route |
| 503 | `paused` | trading or new wallets paused by the admin (SHRINCS withdrawals are never paused) |
| 503 | `relayer_unavailable` + `selfPay` | the relayer cannot pay for this owner action; send it from the Privy wallet instead (see owner actions) |

## Relayer limits (admin settings, no redeploy)

Requests per IP per minute, relayer-paid transactions per account and per session key per day, new vaults per account per day,
the relayer's daily budget (net lamports out, since refunded rent counts back), priority fee, and allowed routes.
Withdrawals count toward the budget but are never refused by it or by the per-account count (see owner actions).

## Tests

- `npm test -w @enshrinc/api`: unit tests (rounding vs the program's slippage rule, wSOL substitution, tiers, metadata cleaning, indexer, co-signing).
- `bash scripts/web-localnet.sh --e2e`: the web app in a real browser (desktop + phone) against the same localnet stack.
- `bash scripts/api-localnet.sh`: every flow above over HTTP against the real program on a local validator (mock router at the Jupiter address).
- `node apps/api/test/jupiter-dryrun.ts <mainnet-rpc>`: builds real Jupiter session swaps (buy/sell) and checks size and accounts. Sends nothing.
