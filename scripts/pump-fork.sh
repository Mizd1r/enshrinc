#!/usr/bin/env bash
# Direct pump.fun / PumpSwap routes end to end on a mainnet fork: solana-test-validator clones
# the pump and PumpSwap programs plus a live SOL-paired curve and PumpSwap pool from mainnet
# (picked by tests/fork/dump.ts), programs/enshrinc is deployed next to them, and
# apps/api/test/pump-fork.ts trades through the HTTP API (quote -> session key signs ->
# relayer co-signs -> real pump programs). Needs a mainnet RPC: MAINNET_RPC=<url>.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH=$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:/usr/lib/postgresql/16/bin:$PATH
RPC=${MAINNET_RPC:?set MAINNET_RPC to a mainnet RPC url}
KEYS=${ENSHRINC_KEYS:-$HOME/.config/solana/enshrinc}
FIX=tests/fork/fixtures
PGDIR=/tmp/enshrinc-fork-pg; PGPORT=54331; PORT=8919
(cd programs/enshrinc && cargo build-sbf --arch v3 >/dev/null 2>&1)
cargo build --release --offline -p shrincs-wasm --target wasm32-unknown-unknown >/dev/null 2>&1
node tests/fork/dump.ts "$RPC" 2>&1 | grep -E "^(curve|pool) |mint:|\.so " || true

pg_ctl -D "$PGDIR" stop >/dev/null 2>&1 || true
rm -rf "$PGDIR"; initdb -D "$PGDIR" -A trust -U postgres >/dev/null
pg_ctl -D "$PGDIR" -o "-p $PGPORT -k /tmp -c listen_addresses=''" -l /tmp/enshrinc-fork-pg.log start >/dev/null
createdb -h /tmp -p $PGPORT -U postgres enshrinc_fork

CLONES=()
while read -r a; do [ -n "$a" ] && CLONES+=(--maybe-clone "$a"); done < "$FIX/clone.txt"
pkill -f "[s]olana-test-validator --ledger /tmp/enshrinc-fork-ledger" 2>/dev/null || true; sleep 1
# warp past the coins' creation slot (pump's block-0 tax applies in the creation slot)
solana-test-validator --ledger /tmp/enshrinc-fork-ledger --reset --quiet --rpc-port $PORT --faucet-port 9919 --gossip-port 8020 --dynamic-port-range 8021-8060 \
  --url "$RPC" --clone-upgradeable-program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P --clone-upgradeable-program pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA \
  --clone-upgradeable-program MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e --clone-upgradeable-program pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ \
  "${CLONES[@]}" --warp-slot "$(( $(cat $FIX/slot.txt) + 1000 ))" >/tmp/validator-fork.log 2>&1 &
VPID=$!
trap 'kill $VPID 2>/dev/null; pg_ctl -D "$PGDIR" stop >/dev/null 2>&1' EXIT
for i in $(seq 1 90); do solana cluster-version --url http://127.0.0.1:$PORT >/dev/null 2>&1 && break; sleep 1; done
solana airdrop 20 -k "$KEYS/deployer.json" --url http://127.0.0.1:$PORT >/dev/null
solana program deploy programs/enshrinc/target/deploy/enshrinc.so --program-id "$KEYS/program.json" -k "$KEYS/deployer.json" --url http://127.0.0.1:$PORT | tail -1

if [ "${1:-}" != "--launch-only" ]; then
DATABASE_URL="postgres://postgres@localhost:$PGPORT/enshrinc_fork?host=/tmp" \
  node apps/api/test/pump-fork.ts http://127.0.0.1:$PORT "$KEYS/deployer.json" "$(solana-keygen pubkey "$KEYS/program.json")" "$FIX"
fi
# Enshrinc Launch through the API on the same fork (create_v2 with the vault as creator, first buy, limits, fees, buyback)
createdb -h /tmp -p $PGPORT -U postgres enshrinc_launch
DATABASE_URL="postgres://postgres@localhost:$PGPORT/enshrinc_launch?host=/tmp" \
  node apps/api/test/launch-fork.ts http://127.0.0.1:$PORT "$KEYS/deployer.json" "$(solana-keygen pubkey "$KEYS/program.json")" "$FIX"
