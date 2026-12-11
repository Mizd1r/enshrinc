# Architecture

Enshrinc has one rule: **only the owner's SHRINCS signature can move money out of a vault.** Everything below is built so
that the server, the relayer, the admin and the web app can all be compromised without breaking that rule. They can stop
working; they cannot steal.

```text
 Browser (app.enshrinc.com)                         Server                                  Solana
 ┌──────────────────────────────┐    HTTPS    ┌───────────────────────────────┐   RPC   ┌────────────────────────┐
 │ 24 words → SHRINCS key (WASM)│ ──────────► │ API (Fastify)                 │ ──────► │ Enshrinc program       │
 │ key encrypted in this browser│             │  ├ auth: Privy token → user   │         │  Config (admin,        │
 │ signs actions locally        │ ◄────────── │  ├ actions: SHRINCS courier   │         │   treasury, relayer,   │
 │ session keys (0 SOL)         │  unsigned   │  ├ swap: quotes, tx builder   │         │   pause)               │
 │ Privy wallet = guardian      │  v0 msgs    │  ├ relayer: fee payer, cosign │         │  Vault PDA per user    │
 │ checks every tx it signs     │             │  ├ indexer: history, balances │         │  SigBuffer PDA         │
 └──────────────────────────────┘             │  ├ tiers, token card, chart   │         │  SessionKey PDAs       │
                                              │  ├ monitor + alerts           │         └───────────┬────────────┘
 Admin panel (secret path) ─────────────────► │  └ admin API (settings only)  │                     │ CPI
                                              │ Postgres · Redis              │         Jupiter v6 · pump.fun · PumpSwap
                                              └───────────────────────────────┘
```

## On-chain program (`programs/enshrinc`)

Pinocchio, `no_std`, no allocator on the verify path, ~68 KB.

| Account | Seeds | Holds |
|---|---|---|
| `Config` | `["config"]` | admin, treasury, relayer, pause flag. Created once by the deployer. |
| `Vault` | `["vault", sha256(pubkey ‖ guardian ‖ shape ‖ depth)]` | the user's SOL (and owner of its token accounts), SHRINCS public key, `nonce`, `next_leaf`, guardian |
| `SigBuffer` | `["sigbuf", vault, authority]` | a SHRINCS signature uploaded in chunks before the action that consumes it |
| `SessionKey` | `["session", vault, key]` | session-key rules and today's spend |
| temp wSOL | `["wsol", vault]` | exists only inside a swap |

Instructions that move money out of a vault:

- `withdraw_sol`, `withdraw_spl` — require a SHRINCS signature over `program_id ‖ vault ‖ action ‖ nonce ‖ params`.
  They do not read `Config`, so the pause cannot block them.
- `session_swap` — signed by a session key, co-signed by the relayer (`Config.relayer`). The program checks the key's
  rules, CPIs into an allowed router with the vault as signer, then compares balances before and after: only `amount_in`
  and the capped fee (≤ 1 %, to `Config.treasury`) may leave; the output must land in the vault. Jupiter fills are bounded
  by `min_out` from the relayer's quote within the key's slippage; pump.fun / PumpSwap fills are priced from the venue's
  reserves read in the same instruction.

Details and the full threat table: [README → Security model](../README.md#security-model).

## SHRINCS in the browser (`crates/shrincs-wasm`, `packages/shrincs-js`)

The same Rust code that verifies on chain is compiled to WASM. The browser derives the key from 24 words, encrypts it
(Argon2id + AES-GCM) under a device password, and signs in a Web Worker so the page stays responsive. The key and the
words are never sent anywhere; the API has no field that could accept them.

Stateful (725 B) signatures need a one-time **leaf**. The leaf is reserved and burned on chain (`open_sig_buffer`)
before the browser signs, and the browser reads `next_leaf` from the chain itself, so a leaf is never signed twice even
across devices. Reservation needs the guardian's co-signature. The stateless path (5 777 B) needs no reservation and no
guardian.

## API (`apps/api`)

Fastify + PostgreSQL + Redis, one process. Spec: [`api/openapi.json`](api/openapi.json), live at
`https://api.enshrinc.com/v1/openapi.json`, Swagger UI at `/docs`. Guide for client authors: [`api/README.md`](api/README.md).

| Module | Does |
|---|---|
| `auth.ts` | Verifies Privy access tokens; the Privy Solana wallet becomes the vault guardian and the tier wallet. |
| `vaults.ts` | Creates vaults (relayer pays rent), balances, history, positions. |
| `actions.ts` | SHRINCS courier: `prepare` (nonce + leaf), `execute` (verify off-chain, upload the signature, send). Builds the bytes the guardian co-signs. |
| `swap.ts`, `router.ts`, `pump.ts` | Quotes (Jupiter, direct pump.fun curve, PumpSwap), rule checks with readable errors, transaction building. |
| `chain.ts` | Relayer: builds v0 messages with itself as fee payer, keeps them until the other signers sign the **exact** bytes, co-signs, sends and rebroadcasts until confirmed. Never signs a message it did not build. |
| `indexer.ts` | Deposits, withdrawals, trades, key changes and rejected txs per vault from RPC signatures (paged, no per-pass cap) + Helius webhook pushes. |
| `helius.ts` | Registers / syncs the Helius enhanced webhook with every vault and token account address. |
| `market.ts`, `chart.ts` | Token metadata and prices (Jupiter), candles (GeckoTerminal). Third-party text is cleaned and rendered as text only. |
| `tiers.ts` | Tier from $ENSHRINC held on the Privy wallet at the current USD price. No CA = beta (tier set by the admin). |
| `settings.ts` | Runtime settings in Postgres `settings` (validated, cached a few seconds). |
| `monitor.ts` | Stats for the admin panel and the alert loop (Telegram / webhook). |
| `admin.ts`, `adminauth.ts` | Admin API under the secret `ADMIN_PATH`; Argon2id password, lockouts, HttpOnly cookie sessions, audit log. |

Postgres tables: `users`, `vaults`, `token_accounts`, `events`, `relayer_txs`, `settings`, `app_errors`, `admin_audit`,
`alerts`, `admin_secret`, `schema_migrations`. None of them holds keys or anything that can move funds.

Redis: rate limits and daily counters, pending transactions (about 3 minutes, single use), quotes, caches, admin sessions
(stored as SHA-256 of the token).

## Web app (`apps/web`) and admin panel (`apps/admin`)

Vite + React single-page apps, served as static files. The web app is a thin client over the documented API, with two
exceptions on purpose: it reads the vault's `nonce` and `next_leaf` straight from a public RPC, and it decodes and checks
every server-built transaction before any key signs it (`apps/web/src/lib/txcheck.ts`: fee payer is the relayer, the
user's key is a read-only signer, only the expected instruction with the expected amounts).

The admin panel (Russian UI) only edits settings, views monitoring and users, and triggers the pause. The program has no
instruction that lets the admin key touch a vault.

## Trust summary

| If this is compromised | It can | It cannot |
|---|---|---|
| API server / database | stop service, show wrong data, refuse to relay | withdraw, swap without a session key, get a SHRINCS signature for another action (the browser builds the signed bytes itself) |
| Relayer key | waste its own SOL | move vault funds (it is only a fee payer and co-signer) |
| Admin key / panel | pause trading and new vaults, change treasury / relayer, change tier fees up to 1 % | touch vaults, block SHRINCS withdrawals |
| A session key | trade inside its rules (tokens, routes, caps, slippage, expiry) | withdraw, create keys, change rules |
| Privy account | revoke session keys, reserve signature slots | withdraw, create session keys |
| The 24 words | everything | — keep them offline |
