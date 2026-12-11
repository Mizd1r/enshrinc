#!/usr/bin/env bash
# API integration on a fresh localnet: throwaway Postgres + solana-test-validator (mock router at
# the Jupiter address) + real deploy of programs/enshrinc, then apps/api/test/localnet.ts drives
# the HTTP API in-process (dev auth, in-memory KV).
# Optional arg: another test file with the same interface (e.g. apps/api/test/lend-localnet.ts).
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH=$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:/usr/lib/postgresql/16/bin:$PATH
KEYS=${ENSHRINC_KEYS:-$HOME/.config/solana/enshrinc}
PGDIR=/tmp/enshrinc-api-pg; PGPORT=54329
(cd programs/enshrinc && cargo build-sbf --arch v3 >/dev/null 2>&1)
(cd tests/mock_router && cargo build-sbf --arch v3 >/dev/null 2>&1)
cargo build --release --offline -p shrincs-wasm --target wasm32-unknown-unknown >/dev/null 2>&1

pg_ctl -D "$PGDIR" stop >/dev/null 2>&1 || true
rm -rf "$PGDIR"; initdb -D "$PGDIR" -A trust -U postgres >/dev/null
pg_ctl -D "$PGDIR" -o "-p $PGPORT -k /tmp -c listen_addresses=''" -l /tmp/enshrinc-api-pg.log start >/dev/null
createdb -h /tmp -p $PGPORT -U postgres enshrinc_test

pkill -f "[s]olana-test-validator --ledger /tmp/enshrinc-api-ledger" 2>/dev/null || true; sleep 1
solana-test-validator --ledger /tmp/enshrinc-api-ledger --reset --quiet --rpc-port 8899 \
  --bpf-program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 tests/mock_router/target/deploy/mock_router.so >/tmp/validator-api.log 2>&1 &
VPID=$!
trap 'kill $VPID 2>/dev/null; pg_ctl -D "$PGDIR" stop >/dev/null 2>&1' EXIT
until solana cluster-version --url localhost >/dev/null 2>&1; do sleep 1; done
solana airdrop 20 -k "$KEYS/deployer.json" --url localhost >/dev/null
solana program deploy programs/enshrinc/target/deploy/enshrinc.so --program-id "$KEYS/program.json" -k "$KEYS/deployer.json" --url localhost | tail -1

DATABASE_URL="postgres://postgres@localhost:$PGPORT/enshrinc_test?host=/tmp" \
  node "${1:-apps/api/test/localnet.ts}" http://127.0.0.1:8899 "$KEYS/deployer.json" "$(solana-keygen pubkey "$KEYS/program.json")"
