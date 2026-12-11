#!/usr/bin/env bash
# Enshrinc Launch in the browser on a mainnet fork: validator with the real pump.fun programs
# (like scripts/pump-fork.sh) + API (DEV_AUTH) on :8787 + the app built `--mode localnet` on :5174,
# then apps/web/test/launch-e2e.ts (desktop + phone; off / admin-only / on). MAINNET_RPC=<url>.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH=$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:/usr/lib/postgresql/16/bin:$PATH
RPC=${MAINNET_RPC:?set MAINNET_RPC to a mainnet RPC url}
KEYS=${ENSHRINC_KEYS:-$HOME/.config/solana/enshrinc}
FIX=tests/fork/fixtures
PGDIR=/tmp/enshrinc-lweb-pg; PGPORT=54332; PORT=8899
(cd programs/enshrinc && cargo build-sbf --arch v3 >/dev/null 2>&1)
cargo build --release --offline -p shrincs-wasm --target wasm32-unknown-unknown >/dev/null 2>&1
[ -f "$FIX/clone.txt" ] || node tests/fork/dump.ts "$RPC" >/dev/null
pg_ctl -D "$PGDIR" stop >/dev/null 2>&1 || true
rm -rf "$PGDIR"; initdb -D "$PGDIR" -A trust -U postgres >/dev/null
pg_ctl -D "$PGDIR" -o "-p $PGPORT -k /tmp -c listen_addresses=''" -l /tmp/enshrinc-lweb-pg.log start >/dev/null
createdb -h /tmp -p $PGPORT -U postgres enshrinc_lweb
CLONES=()
while read -r a; do [ -n "$a" ] && CLONES+=(--maybe-clone "$a"); done < "$FIX/clone.txt"
pkill -f "[s]olana-test-validator --ledger /tmp/enshrinc-lweb-ledger" 2>/dev/null || true; sleep 1
solana-test-validator --ledger /tmp/enshrinc-lweb-ledger --reset --quiet --rpc-port $PORT --faucet-port 9920 --gossip-port 8120 --dynamic-port-range 8121-8160 \
  --url "$RPC" --clone-upgradeable-program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P --clone-upgradeable-program pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA \
  --clone-upgradeable-program MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e --clone-upgradeable-program pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ \
  "${CLONES[@]}" --warp-slot "$(( $(cat $FIX/slot.txt) + 1000 ))" >/tmp/validator-lweb.log 2>&1 &
PIDS="$!"
cleanup() { kill $PIDS 2>/dev/null || true; pg_ctl -D "$PGDIR" stop >/dev/null 2>&1 || true; }
trap cleanup EXIT
for i in $(seq 1 90); do solana cluster-version --url http://127.0.0.1:$PORT >/dev/null 2>&1 && break; sleep 1; done
solana airdrop 50 -k "$KEYS/deployer.json" --url http://127.0.0.1:$PORT >/dev/null
solana program deploy programs/enshrinc/target/deploy/enshrinc.so --program-id "$KEYS/program.json" -k "$KEYS/deployer.json" --url http://127.0.0.1:$PORT | tail -1

rm -f /tmp/enshrinc-launch-e2e.json
npm run build -w @enshrinc/admin >/tmp/enshrinc-admin-build.log 2>&1
DATABASE_URL="postgres://postgres@localhost:$PGPORT/enshrinc_lweb?host=/tmp" \
  node apps/web/test/launch-server.ts http://127.0.0.1:$PORT "$KEYS/deployer.json" "$(solana-keygen pubkey "$KEYS/program.json")" >/tmp/enshrinc-lweb-api.log 2>&1 &
APID=$!
PIDS="$PIDS $APID"
until [ -f /tmp/enshrinc-launch-e2e.json ]; do sleep 1; kill -0 $APID 2>/dev/null || { cat /tmp/enshrinc-lweb-api.log; exit 1; }; done
(cd apps/web && node scripts/copy-wasm.mjs && VITE_RPC_URL=http://127.0.0.1:$PORT npx vite build --mode localnet --outDir dist-localnet >/tmp/enshrinc-web-build.log 2>&1)
(cd apps/web && npx vite preview --mode localnet --outDir dist-localnet --port 5174 --strictPort >/tmp/enshrinc-web-preview.log 2>&1) &
PIDS="$PIDS $!"
until curl -sf http://127.0.0.1:5174 >/dev/null; do sleep 1; done
echo "app: http://127.0.0.1:5174  api: http://127.0.0.1:8787"
if [ "${1:-}" = "--keep" ]; then wait; else node apps/web/test/launch-e2e.ts http://127.0.0.1:5174; fi
