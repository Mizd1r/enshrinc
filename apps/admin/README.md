# Enshrinc admin panel

A small React app served by the API under a hidden path (`ADMIN_PATH`), together with its API at
`/<ADMIN_PATH>/api/*`. Neither appears in the public OpenAPI spec; any other path returns 404.

What it manages (all without a redeploy): token CA and beta mode, tiers (thresholds, key counts,
fees up to the 1% program cap, feature x tier table), relayer limits and swap routes, the three
hidden updates (off / admin only / on), users (manual tier in beta), the emergency pause, the
action journal, monitoring and alerts. Nothing in the panel can move user funds: the program has no
instruction for that.

## Security

- One password, stored only as an Argon2id hash (m=19 MiB, t=2, p=1). Bootstrap hash comes from
  `ADMIN_PASSWORD_HASH`; a password changed in the panel is stored in Postgres and wins.
- Brute force: 10 login requests/min per IP, 5 wrong passwords from one IP lock it for 15 min,
  30 wrong passwords from anywhere in an hour lock login for everyone for 15 min. Lockouts raise an
  alert and go to the journal.
- Session: random token in an `HttpOnly; Secure; SameSite=Strict` cookie scoped to the admin API
  path, 1 h idle / 12 h absolute. Writes also need the `x-enshrinc-admin: 1` header (CSRF).
  Changing the password ends every session.
- "Admin only" preview: the panel puts a separate preview token in the app's localStorage (same
  origin). It only makes admin-only updates visible and ends with the admin session.
- Emergency pause: off-chain flags (no new wallets, no session trading) plus on-chain
  `set_config(PAUSED)` when the server holds the Config admin key (`ADMIN_KEYPAIR_PATH`); the
  relayer pays the fee and the daily budget does not apply. SHRINCS withdrawals have no pause check.

## Environment (API)

| Variable | Meaning |
| --- | --- |
| `ADMIN_PATH` | Hidden prefix, 16-64 chars `A-Za-z0-9_-`. Empty = panel off. |
| `ADMIN_PASSWORD_HASH` | Argon2id PHC string: `printf '%s' "$PW" \| npm run -s hash-password -w @enshrinc/api` |
| `ADMIN_KEYPAIR_PATH` | Optional. On-chain Config admin key (Solana JSON keypair) for the pause button. |
| `ADMIN_STATIC_DIR` | Built panel (`apps/admin/dist`, default). |
| `TELEGRAM_BOT_TOKEN` | Optional; otherwise set in the panel (Alerts). |
| `MONITOR=0` | Disable the 60 s alert loop. |

## Monitoring and alerts

Deposits, withdrawals, trades, treasury income (platform fees), rejected transactions (on chain,
relayer, simulation), relayer balance and spend, RPC and swap errors, per day. Alert checks every
minute: low relayer balance, RPC down, error spike, failing relayer transactions, 80% of the daily
budget, relayer key mismatch, login lockouts. Delivery: Telegram bot and/or an https webhook.

## Tests

- `npm test -w @enshrinc/api` (password hashing, lockout, alert rules, settings validation)
- `bash scripts/api-localnet.sh` (admin API against the real program, incl. on-chain pause)
- `bash scripts/web-localnet.sh --admin-e2e` (browser, desktop + phone)
