#!/usr/bin/env bash
# Web app on a fresh localnet: throwaway Postgres + validator (mock router at the Jupiter address) +
# real program deploy + API (DEV_AUTH) on :8787 + the app built with `--mode localnet` on :5174.
#   bash scripts/web-localnet.sh          # start and keep running (open http://127.0.0.1:5174)
#   WEB_PORT=5176 bash scripts/web-localnet.sh --e2e   # when :5174 is taken
#   bash scripts/web-localnet.sh --e2e    # run the browser e2e (desktop + phone) and exit
#   bash scripts/web-localnet.sh --admin-e2e   # admin panel browser e2e and exit
#   bash scripts/web-localnet.sh --lend-e2e    # Lend your bag browser e2e (off / admin / on, desktop + phone) and exit
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH=$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:/usr/lib/postgresql/16/bin:$PATH
KEYS=${ENSHRINC_KEYS:-$HOME/.config/solana/enshrinc}
PGDIR=/tmp/enshrinc-web-pg; PGPORT=54330
(cd programs/enshrinc && cargo build-sbf --arch v3 >/dev/null 2>&1)
(cd tests/mock_router && cargo build-sbf --arch v3 >/dev/null 2>&1)
cargo build --release --offline -p shrincs-wasm --target wasm32-unknown-unknown >/dev/null 2>&1

pg_ctl -D "$PGDIR" stop >/dev/null 2>&1 || true
rm -rf "$PGDIR"; initdb -D "$PGDIR" -A trust -U postgres >/dev/null
pg_ctl -D "$PGDIR" -o "-p $PGPORT -k /tmp -c listen_addresses=''" -l /tmp/enshrinc-web-pg.log start >/dev/null
createdb -h /tmp -p $PGPORT -U postgres enshrinc_web

pkill -f "[s]olana-test-validator --ledger /tmp/enshrinc-web-ledger" 2>/dev/null || true; sleep 1
solana-test-validator --ledger /tmp/enshrinc-web-ledger --reset --quiet --rpc-port 8899 \
  --bpf-program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 tests/mock_router/target/deploy/mock_router.so >/tmp/validator-web.log 2>&1 &
VPID=$!
PIDS="$VPID"
cleanup() { kill $PIDS 2>/dev/null || true; pg_ctl -D "$PGDIR" stop >/dev/null 2>&1 || true; }
trap cleanup EXIT
until solana cluster-version --url localhost >/dev/null 2>&1; do sleep 1; done
solana airdrop 50 -k "$KEYS/deployer.json" --url localhost >/dev/null
solana program deploy programs/enshrinc/target/deploy/enshrinc.so --program-id "$KEYS/program.json" -k "$KEYS/deployer.json" --url localhost | tail -1

rm -f /tmp/enshrinc-web-localnet.json /tmp/enshrinc-web-sellrate
npm run build -w @enshrinc/admin >/tmp/enshrinc-admin-build.log 2>&1
DATABASE_URL="postgres://postgres@localhost:$PGPORT/enshrinc_web?host=/tmp" \
  node apps/web/test/localnet-server.ts http://127.0.0.1:8899 "$KEYS/deployer.json" "$(solana-keygen pubkey "$KEYS/program.json")" >/tmp/enshrinc-web-api.log 2>&1 &
PIDS="$PIDS $!"
until [ -f /tmp/enshrinc-web-localnet.json ]; do sleep 1; kill -0 $! 2>/dev/null || { cat /tmp/enshrinc-web-api.log; exit 1; }; done

(cd apps/web && node scripts/copy-wasm.mjs && npx vite build --mode localnet --outDir dist-localnet >/tmp/enshrinc-web-build.log 2>&1)
(cd apps/web && npx vite preview --mode localnet --outDir dist-localnet --port "${WEB_PORT:-5174}" --strictPort >/tmp/enshrinc-web-preview.log 2>&1) &
PIDS="$PIDS $!"
until curl -sf http://127.0.0.1:${WEB_PORT:-5174} >/dev/null; do sleep 1; done
echo "app: http://127.0.0.1:${WEB_PORT:-5174}  api: http://127.0.0.1:8787  admin: http://127.0.0.1:8787/ctl-localnet-e2e-0001/"

if [ "${1:-}" = "--e2e" ]; then
  node apps/web/test/e2e.ts http://127.0.0.1:${WEB_PORT:-5174}
elif [ "${1:-}" = "--lend-e2e" ]; then
  node apps/web/test/lend-e2e.ts http://127.0.0.1:${WEB_PORT:-5174}
elif [ "${1:-}" = "--admin-e2e" ]; then
  node apps/admin/test/e2e.ts http://127.0.0.1:${WEB_PORT:-5174}
else
  wait
fi
