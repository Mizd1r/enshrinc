# Deploying Enshrinc

How to run the whole platform yourself: the on-chain program, the API (relayer, indexer, admin), the web app
and the admin panel. Architecture: [`ARCHITECTURE.md`](ARCHITECTURE.md). Internal API: [`api/README.md`](api/README.md).

## What runs where

| Part | Source | Runs as | Public URL (production) |
|---|---|---|---|
| Program | `programs/enshrinc` | Solana BPF program | `HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT` (mainnet-beta) |
| API + relayer + indexer + monitor | `apps/api` | one Node.js process (pm2) | `https://api.enshrinc.com` |
| Web app | `apps/web` | static files (nginx) | `https://app.enshrinc.com` |
| Admin panel | `apps/admin` | static files served **by the API** under a secret path | `https://app.enshrinc.com/<ADMIN_PATH>/` |
| Database | — | PostgreSQL 16 | localhost only |
| Cache, locks, rate limits | — | Redis 7 | localhost only |

Reference host: Ubuntu 24.04, 2 vCPU / 8 GB, Node.js 22 LTS (the API also runs on 24), nginx, certbot, ufw (22/80/443 only).

## 1. Program

Requirements: Rust stable, Agave / Solana CLI 4.x (`cargo build-sbf`, platform-tools v1.57).

```bash
cd programs/enshrinc
cargo build-sbf --arch v3            # target/deploy/enshrinc.so, ~68 KB
ls -l target/deploy/enshrinc.so      # CI fails above 200 KB (deploy-cost budget)
```

Deploy with no spare space (rent is paid for every byte of `--max-len`):

```bash
solana program deploy target/deploy/enshrinc.so \
  --program-id <program-keypair.json> \
  --keypair <deployer.json> -u <rpc>
```

At ~68 KB the deploy costs about **0.18 SOL**. Upgrades need the upgrade authority (the deployer).
If you deploy under your own program ID, set it in `ENSHRINC_PROGRAM_ID` (API) and in
`packages/enshrinc-sdk` / `scripts/init-config.ts` defaults, or pass it through env.

### One-time `init_config`

The global `Config` account holds the **admin**, **treasury** and **relayer** keys and the pause flag.
Only the deployer can create it, once:

```bash
# dry run: prints what would be written and the current Config, if any
node scripts/init-config.ts <rpc> <deployer.json> <admin> <treasury> <relayer>
# write it
node scripts/init-config.ts <rpc> <deployer.json> <admin> <treasury> <relayer> --send
```

- `admin` — use the public key of the server's `ADMIN_KEYPAIR_PATH` key, so the admin panel's emergency-pause button can set the on-chain flag.
- `treasury` — receives platform fees. **Fund it with at least the rent minimum (~0.001 SOL)**: a fee transfer into an empty account fails, so every trade would fail. The monitor raises `treasury_unfunded` if it is empty.
- `relayer` — the API's fee payer (`RELAYER_KEYPAIR_PATH`). It must hold SOL: it pays network fees and vault / token-account rent.

The admin can only change `Config` (treasury, relayer, pause). It cannot touch vaults and cannot raise the fee above the
program's 1 % cap.

### Verified build

The mainnet program is a reproducible build checked by OtterSec. To rebuild and compare:

```bash
solana-verify build --library-name enshrinc --workspace-path programs/enshrinc --arch v3 \
  --base-image solanafoundation/solana-verifiable-build:4.4.1
solana-verify get-executable-hash programs/enshrinc/target/deploy/enshrinc.so
solana-verify get-program-hash -u https://api.mainnet-beta.solana.com HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT
```

After an upgrade, refresh the on-chain verification for the new public commit (the upgrade authority signs; the CLI
needs a Solana CLI config file to exist), then queue OtterSec's remote check:

```bash
solana-verify verify-from-repo https://github.com/Mizd1r/enshrinc -y -u https://api.mainnet-beta.solana.com \
  -k <upgrade-authority.json> --program-id HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT --library-name enshrinc \
  --workspace-path programs/enshrinc --commit-hash <commit> --arch v3 \
  --base-image solanafoundation/solana-verifiable-build:4.4.1
solana-verify remote submit-job --program-id HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT --uploader <upgrade-authority-pubkey>
```

Upgrades: `solana program write-buffer` + `solana program upgrade`. When the new build is larger, run
`solana program extend <PROGRAM_ID> <added bytes>` first (the upgrade does not extend by itself and fails with
"ProgramData account not large enough"), and send the upgrade in a later slot than the extend. Check that the buffer content matches the build before `upgrade`, and close leftover buffers
(`solana program show --buffers`, `solana program close <buffer>`).

## 2. Server packages

```bash
apt install -y postgresql-16 redis-server nginx certbot python3-certbot-nginx
# Node 22 LTS from NodeSource, then
npm i -g pm2
```

Create a Postgres role and database (`enshrinc`), keep Postgres and Redis on `127.0.0.1`. Run the API as an unprivileged
user (`enshrinc`) and register pm2 with systemd (`pm2 startup systemd -u enshrinc`).

Keys generated **on the server**, never copied off it, `root:enshrinc 640`:

```bash
solana-keygen new --no-bip39-passphrase -o /etc/enshrinc/relayer-keypair.json
solana-keygen new --no-bip39-passphrase -o /etc/enshrinc/admin-keypair.json
```

## 3. API environment

One env file, e.g. `/etc/enshrinc/enshrinc.env` (`root:enshrinc 640`), loaded with `node --env-file`.
Back it up before every change (`cp enshrinc.env enshrinc.env.bak-$(date +%s)`).

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `NODE_ENV` | yes | — | `production`. Refuses to start with `DEV_AUTH=1`. |
| `PORT` / `HOST` | no | `8787` / `127.0.0.1` | Listen address. Keep it on localhost behind nginx. |
| `DATABASE_URL` | yes | `postgres://localhost/enshrinc` | PostgreSQL. Migrations run on every start (`schema_migrations`). |
| `REDIS_URL` | yes in prod | empty = in-memory | Rate limits, quotes, pending txs, admin sessions. In-memory is for tests only. |
| `HELIUS_RPC_URL` or `SOLANA_RPC_URL` | yes | `http://127.0.0.1:8899` | Solana RPC for reads, simulation and sending. `SOLANA_RPC_URL` wins if both are set. A paid RPC is strongly recommended (the indexer reads signatures per vault). |
| `ENSHRINC_PROGRAM_ID` | no | mainnet ID | Program to talk to. |
| `RELAYER_KEYPAIR_PATH` | yes | — | 64-byte JSON keypair. Must equal `Config.relayer` on chain (the admin panel flags a mismatch). |
| `JUPITER_API_BASE` | no | `https://lite-api.jup.ag` | Jupiter swap/tokens/price API. |
| `JUPITER_API_KEY` | no | empty | For `api.jup.ag` (paid tier). |
| `PRIVY_APP_ID` / `PRIVY_APP_SECRET` | yes | — | Verifies Privy access tokens and reads the user's linked Solana wallet. |
| `CORS_ORIGINS` | no | `https://app.enshrinc.com` | Comma-separated allowed origins for the web app. |
| `TRUST_PROXY` | no | on | Set `0` if the API is **not** behind a reverse proxy (otherwise rate limits use `X-Forwarded-For`). |
| `INDEXER_INTERVAL_MS` | no | `10000` | Indexer poll step. |
| `HELIUS_WEBHOOK_SECRET` | no | empty | Enables `POST /v1/hooks/helius` (instant indexing of deposits). Without it, polling only. |
| `HELIUS_API_KEY` | no | the `api-key` of the RPC URL | With `HELIUS_WEBHOOK_SECRET`, the API registers an enhanced mainnet Helius webhook on `${API_PUBLIC_URL}/v1/hooks/helius` for every vault and its token accounts (found by URL, created if missing, re-synced every 30 min) and adds new ones as they appear. Active vaults are then polled once a minute instead of every pass. `HELIUS_WEBHOOK=0` turns this off. |
| `JITO_URLS` | no | Jito mainnet block engines | Comma-separated block engines for swap sends. Swaps and the Launch first buy go out as Jito bundle-only transactions with a tip paid by the relayer (admin: Relayer → Jito tip, 0 = off). If no block engine accepts one it falls back to the RPC and logs `jito_fallback`. |
| `SHRINCS_WASM_PATH` | no | `target/wasm32-unknown-unknown/release/shrincs_wasm.wasm` | Verifier used to check SHRINCS signatures off-chain before sending. |
| `ADMIN_PATH` | no | empty = admin off | Secret URL prefix of the admin panel, 16–64 chars `A-Z a-z 0-9 _ -`. Not in the public OpenAPI spec. |
| `ADMIN_PASSWORD_HASH` | with admin | — | Argon2id PHC string of the first admin password (see below). A password changed in the panel overrides it. |
| `ADMIN_KEYPAIR_PATH` | no | — | On-chain `Config.admin` key. Only used for the emergency pause (`set_config`). Without it the pause works in the API only. |
| `ADMIN_STATIC_DIR` | no | `apps/admin/dist` | Built admin panel. |
| `TELEGRAM_BOT_TOKEN` | no | empty | Alert bot. Can also be set in the panel (Alerts). |
| `INDEXER` / `MONITOR` | no | on | `0` disables the indexer / the alert loop in this process (e.g. a second read-only instance). |
| `DEV_AUTH` | never in prod | off | Tests only: accepts `Authorization: Dev <did>:<wallet>` instead of Privy. |

Admin password hash (the password is read from stdin, so it never lands in shell history):

```bash
printf '%s' "$PASSWORD" | npm run -s hash-password -w @enshrinc/api
```

Everything that changes **without a redeploy** (token CA, tiers, fees, relayer limits, routes, pause, alerts) lives in the
Postgres `settings` table and is edited in the admin panel, not in env. Defaults: `apps/api/src/settings.ts`.

## 4. Install and run the API

The API needs the WASM verifier and the workspace manifests:

```bash
# on the build machine
cargo build --release -p shrincs-wasm --target wasm32-unknown-unknown
npm ci && npm run build -w @enshrinc/admin
rsync -a package.json package-lock.json apps/api apps/web/package.json apps/admin/package.json apps/admin/dist \
  packages/enshrinc-sdk packages/shrincs-js target/wasm32-unknown-unknown/release/shrincs_wasm.wasm \
  <server>:/srv/enshrinc/api/ --relative

# on the server, as the service user
cd /srv/enshrinc/api
npm ci --omit=dev --workspace=@enshrinc/api --include-workspace-root
cd apps/api && pm2 start "node --env-file=/etc/enshrinc/enshrinc.env src/main.ts" --name enshrinc-api && pm2 save
curl -s https://api.enshrinc.com/health
```

Redeploy: back up the current tree (`tar czf /root/backups/api-<ts>.tgz -C /srv/enshrinc api`), rsync, `npm ci` as above,
`pm2 restart enshrinc-api`, check `/health` and `/v1/config`. Rollback: restore the tarball and restart.

## 5. Build and publish the web app

```bash
VITE_PRIVY_APP_ID=<privy app id> npm run build -w @enshrinc/web     # apps/web/dist
```

| Build variable | Default | Meaning |
|---|---|---|
| `VITE_PRIVY_APP_ID` | — | Privy app (public by design). Login shows Solana wallets only. |
| `VITE_API_URL` | `https://api.enshrinc.com` | API base (committed in `apps/web/.env`). |
| `VITE_CSP_CONNECT` | API + public mainnet RPC | Extra `connect-src` origins for the page CSP. |
| `VITE_RPC_URL` | public RPC of the API's network | Read-only RPC the browser uses to check the vault's nonce and next signature slot itself. |
| `VITE_EXPLORER_CLUSTER` | from the API | Explorer cluster for links (localnet tests). |

Publish as immutable releases with a `current` symlink, so a rollback is one command:

```bash
R=/srv/enshrinc/web/releases/$(date -u +%Y%m%dT%H%M%SZ)
rsync -a apps/web/dist/ <server>:$R/ && ssh <server> "chmod -R a+rX $R && ln -sfn $R /srv/enshrinc/web/current"
# rollback: ln -sfn <previous release> /srv/enshrinc/web/current
```

In Privy, add the app origin to **Allowed origins** and enable Solana embedded wallets (`createOnLogin`).

## 6. nginx

- `api.<domain>` → `proxy_pass http://127.0.0.1:8787`, but return **404** for `/<ADMIN_PATH>/`.
- `app.<domain>` → `root /srv/enshrinc/web/current` with SPA fallback (`try_files $uri /index.html`), `Cache-Control: no-cache`
  on the shell and `immutable` on `/assets/`; proxy `/<ADMIN_PATH>/` to `127.0.0.1:8787` (same origin as the app, so the
  admin cookie stays `SameSite=Strict`).
- Security headers on both: HSTS, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `frame-ancestors 'none'`, `Referrer-Policy: strict-origin-when-cross-origin`.
- TLS with certbot (`certbot --nginx -d app.<domain> -d api.<domain>`), HTTP → HTTPS 301.

## 7. Operations

- **Backups**: nightly `pg_dump | gzip` with 14-day retention. The database holds no keys and no funds; losing it loses
  history and settings, not money (vaults live on chain and are re-indexed).
- **Relayer balance**: keep it above the alert threshold (admin panel → Relayer). It fronts rent for new vaults and token
  accounts; most of that rent comes back when the accounts close.
- **Alerts**: low relayer balance, RPC down, error spikes, failing relayer transactions, 80 % of the daily relayer budget,
  empty treasury, relayer key not matching the program, database down, admin-login lockout. Sent to Telegram and/or a webhook, configured in the panel.
- **Emergency pause**: the admin panel's button stops new vaults and session trading in the API **and** on chain.
  SHRINCS withdrawals never read the pause flag, so users can always leave.
- **Logs**: `pm2 logs enshrinc-api`. Secrets are never logged.

## 8. Tests before a deploy

```bash
bash scripts/test-all.sh                     # verifier, WASM, program (Mollusk)
npm test -w @enshrinc/api                    # API unit tests
bash scripts/api-localnet.sh                 # every API flow on solana-test-validator
bash scripts/web-localnet.sh --e2e           # web app in a real browser, desktop + phone
bash scripts/web-localnet.sh --admin-e2e     # admin panel in a real browser
MAINNET_RPC=<rpc> bash scripts/pump-fork.sh  # direct pump.fun / PumpSwap routes on a mainnet clone
```
