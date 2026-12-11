#!/usr/bin/env bash
# All checks: BIP vectors (Rust + WASM), program tests on Mollusk (CU table, attacks), localnet E2E.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH=$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:$PATH
export CC_x86_64_unknown_linux_gnu=$PWD/scripts/cc-wrap.sh AR_x86_64_unknown_linux_gnu=$PWD/scripts/ar-wrap.sh RUST_LOG=error
echo "== 1. shrincs-verify: BIP vectors + negatives (native)"
cargo test --release --offline -p shrincs-verify --features sign -- --nocapture 2>&1 | grep -E "^test |vector|keygen|test result: .* [1-9][0-9]* passed"
echo "== 2. shrincs-wasm unit"
cargo test --release --offline -p shrincs-wasm 2>&1 | grep -E "^test |test result: .* [1-9][0-9]* passed"
echo "== 3. WASM build + BIP vectors in Node"
cargo build --release --offline -p shrincs-wasm --target wasm32-unknown-unknown 2>&1 | grep -E "^error" || true
node packages/shrincs-js/test.ts 2>&1 | grep -v ExperimentalWarning
echo "== 4. program build (sbf v3, Pinocchio) + mock router + Mollusk tests"
(cd programs/enshrinc && cargo build-sbf --arch v3 2>&1 | grep -E "^error|Error:" || true)
(cd tests/mock_router && cargo build-sbf --arch v3 2>&1 | grep -E "^error|Error:" || true)
echo "so_bytes=$(stat -c%s programs/enshrinc/target/deploy/enshrinc.so)"
cargo test --release --offline -p wallet-tests --test program -- --nocapture --test-threads=1 2>&1 | grep -E "^test |CU|bytes|rejected|test result"
echo "== 4a. Enshrinc Launch (launch_create/tighten/claim/admin, buyback_burn, launch rules)"
cargo test --release --offline -p wallet-tests --test launch -- --nocapture --test-threads=1 2>&1 | grep -E "^test |CU|rejected|test result"
echo "== 4a2. Lend your bag + Stealth (mandates; sub-wallets: fund/collect/withdraw, trades under the vault's key)"
for t in lend stealth; do cargo test --release --offline -p wallet-tests --test $t -- --nocapture --test-threads=1 2>&1 | grep -E "^test |CU|rejected|test result"; done
echo "== 4b. direct pump.fun / PumpSwap routes on a mainnet fork (real pump programs in Mollusk)"
[ -f tests/fork/fixtures/pump.so ] || echo "   (no fixtures: node tests/fork/dump.ts <mainnet-rpc>; full API e2e: MAINNET_RPC=... bash scripts/pump-fork.sh)"
cargo test --release --offline -p wallet-tests --test fork -- --nocapture --test-threads=1 2>&1 | grep -E "^test |SKIP|reserve ideal|test result"
echo "== 5. API: typecheck + unit tests"
(cd apps/api && npx tsc -p . && node --test test/unit.test.ts 2>&1 | grep -E "^(✔|✖)|^ℹ (pass|fail)")
echo "== 6. API on localnet (Postgres + validator + relayer flows): bash scripts/api-localnet.sh"
