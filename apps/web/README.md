# Enshrinc web app (app.enshrinc.com)

Vite + React SPA, a thin client over the internal API ([docs/api](../../docs/api/README.md)). Static files, no server code.

## What lives where

| Path | What |
| --- | --- |
| `src/lib/signer.worker.ts` | SHRINCS key and signing in a Web Worker (WASM from `crates/shrincs-wasm`). The page never holds the secret key. |
| `src/lib/keystore.ts` | Key at rest: Argon2id (64 MiB, t=3) + AES-256-GCM, public key bound as associated data. IndexedDB. |
| `src/lib/actions.ts` | Owner actions: the browser rebuilds the signed bytes itself, never signs a stateful slot twice (`minLeaf` + on-chain check), Privy co-signs only the checked slot reservation. |
| `src/lib/txcheck.ts` | Checks every server-built transaction before any key signs it (fee payer, read-only signer, exact instruction, amounts). |
| `src/lib/sessions.ts` | Session keys (ed25519), encrypted with a non-extractable device key. |
| `src/lib/privy.tsx` | Privy login: Solana only (`walletChainType: 'solana-only'`), embedded Solana wallet created on login, EVM off. |
| `src/pages/*` | Wallet (balances, Receive/QR, Send), Terminal (CA/search, token card + chart, Buy/Sell, positions/PnL), Keys (Safe/Degen presets, revoke, show key, import), History, Tier ($ENSHRINC purchase), Security. |

Token metadata (names, symbols, icons, links) is untrusted: rendered as text only, links must be https, icons load with no referrer.

## Commands

```bash
npm run dev -w @enshrinc/web                 # against https://api.enshrinc.com (needs VITE_PRIVY_APP_ID)
VITE_PRIVY_APP_ID=... npm run build -w @enshrinc/web   # -> apps/web/dist
npm test -w @enshrinc/web                    # unit tests (keystore, tx checks, amounts)
bash scripts/web-localnet.sh                 # full local stack: validator + program + API (dev login) + app on :5174
bash scripts/web-localnet.sh --e2e           # browser e2e, desktop + phone (Playwright, real program)
node apps/web/test/live-smoke.ts             # deployed app: loads, Privy modal, no CSP errors
```

`--mode localnet` builds swap Privy for a throwaway local signer (`src/lib/devaccount.tsx`); production builds do not contain it.
Build settings are in `.env` / `.env.localnet` (public values only; the CSP `connect-src` comes from `VITE_CSP_CONNECT`).
