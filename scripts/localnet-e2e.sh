#!/usr/bin/env bash
# Fresh solana-test-validator, mock router at the Jupiter address, real upgradeable deploy of
# programs/enshrinc with the deployer key, then scripts/e2e.ts (WASM signing, live txs).
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH=$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:$PATH
KEYS=${ENSHRINC_KEYS:-$HOME/.config/solana/enshrinc}
(cd programs/enshrinc && cargo build-sbf --arch v3 >/dev/null 2>&1)
(cd tests/mock_router && cargo build-sbf --arch v3 >/dev/null 2>&1)
cargo build --release --offline -p shrincs-wasm --target wasm32-unknown-unknown >/dev/null 2>&1
pkill -f "[s]olana-test-validator --ledger /tmp/enshrinc-ledger" 2>/dev/null || true; sleep 1
solana-test-validator --ledger /tmp/enshrinc-ledger --reset --quiet \
  --bpf-program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 tests/mock_router/target/deploy/mock_router.so >/tmp/validator.log 2>&1 &
VPID=$!; trap 'kill $VPID 2>/dev/null' EXIT
until solana cluster-version --url localhost >/dev/null 2>&1; do sleep 1; done
solana airdrop 10 -k "$KEYS/deployer.json" --url localhost >/dev/null
PID=$(solana-keygen pubkey "$KEYS/program.json")
solana program deploy programs/enshrinc/target/deploy/enshrinc.so --program-id "$KEYS/program.json" -k "$KEYS/deployer.json" --url localhost | tail -1
node scripts/e2e.ts http://127.0.0.1:8899 "$KEYS/deployer.json" "$PID" --mock-router
