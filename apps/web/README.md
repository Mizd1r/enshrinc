# Enshrinc web app (app.enshrinc.com)

Vite + React SPA, a thin client over the internal API ([docs/api](../../docs/api/README.md)). Static files, no server code.
Design: the approved prototype from `apps/dashboard` (BoardUI Pro + Tailwind v4, tokens in `styles/`, accent ramp `#7C42FA`),
light by default with a dark theme switch.

## What lives where

| Path | What |
| --- | --- |
| `src/lib/signer.worker.ts` | SHRINCS key and signing in a Web Worker (WASM from `crates/shrincs-wasm`). The page never holds the secret key. |
| `src/lib/keystore.ts` | Key at rest: Argon2id (64 MiB, t=3) + AES-256-GCM, public key bound as associated data. IndexedDB. |
| `src/lib/actions.ts` | Owner actions: the browser rebuilds the signed bytes itself, never signs a stateful slot twice (`minLeaf` + on-chain check), Privy co-signs only the checked slot reservation. |
| `src/lib/txcheck.ts` | Checks every server-built transaction before any key signs it (fee payer, read-only signer, exact instruction, amounts). |
| `src/lib/sessions.ts` | Session keys (ed25519), encrypted with a non-extractable device key. |
| `src/lib/privy.tsx` | Privy login: email + Solana wallets only (`walletChainType: 'solana-only'`, explicit `walletList` Phantom/Solflare/Backpack + detected Solana wallets, WalletConnect off), embedded Solana wallet created on login, EVM off. |
| `src/screens/*` | One chunk per screen: Home (balance, assets, allocation, activity, positions), Trade (CA/search, token card, market-cap chart, Buy/Sell with key rules explained, positions, your trades), Keys (Safe/Degen/Custom wizard, revoke with SHRINCS or Privy, reveal/copy, import), History (filters, Load more, CSV), Tier, Security, Login, Onboarding, Launch + public coin page; Lend and Stealth previews (only when their feature flag is on). |
| `src/ui/` | `frame.tsx` (first paint: auth frame, splash), `shell.tsx` (header, phone tab bar, banners, footer), `flows.tsx` (Receive, Send, Unlock, SHRINCS signing stepper), `kit.tsx`. |
| `components/`, `styles/`, `utils/` | BoardUI components and tokens actually used (copied from `apps/dashboard`). |

Token metadata (names, symbols, icons, links) is untrusted: rendered as text only, links must be https, icons load with no referrer.

## Commands

```bash
npm run dev -w @enshrinc/web                 # against https://api.enshrinc.com (needs VITE_PRIVY_APP_ID)
VITE_PRIVY_APP_ID=... npm run build -w @enshrinc/web   # -> apps/web/dist
npm test -w @enshrinc/web                    # unit tests (keystore, tx checks, amounts)
bash scripts/web-localnet.sh                 # full local stack: validator + program + API (dev login) + app on :5174
bash scripts/web-localnet.sh --e2e           # browser e2e, desktop + phone (Playwright, real program)
node apps/web/test/live-smoke.ts             # deployed app: loads, Privy modal, no CSP errors
node apps/web/test/live-login.ts https://app.enshrinc.com/login   # real Privy login: /login opens Privy at once, new user -> onboarding
node apps/web/test/site-links.ts             # every link on enshrinc.com + /docs, desktop and phone
node apps/web/test/landing-shots.ts          # (localnet) screenshots for apps/landing/public/shots
```

`--mode localnet` builds swap Privy for a throwaway local signer (`src/lib/devaccount.tsx`); production builds do not contain it.
Build settings are in `.env` / `.env.localnet` (public values only; the CSP `connect-src` comes from `VITE_CSP_CONNECT`).

## Login entry

`/login` (or `?login=1`) opens the Privy window right away; the landing page's "Open app" links there. A new user goes on
to wallet creation, a user with a wallet to the dashboard (or "Restore with 24 words" on a new device), a logged-in user
straight to the dashboard. The production build prerenders the login screen into `index.html`
(`src/entry-login.tsx`, `scripts/prerender-login.mjs`); `public/boot.js` hides it for returning users.
The login screen follows the Tailark `sign-up-1` layout on a dark brand gradient (pure CSS, `.login-*` in `src/app.css`):
"Continue with Solana wallet" opens Privy's wallet list, the email form opens Privy's email code with the address prefilled.
