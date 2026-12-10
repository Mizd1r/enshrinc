#!/usr/bin/env bash
# Build, start a fresh solana-test-validator, deploy enshrinc_wallet (upgradeable loader), run scripts/e2e.ts.
set -euo pipefail
export PATH=$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:$PATH
cd "$(dirname "$0")/.."
(cd programs/enshrinc_wallet && cargo build-sbf --arch v3 >/dev/null 2>&1)
cargo build --release --offline -p shrincs-wasm --target wasm32-unknown-unknown >/dev/null 2>&1
SO=programs/enshrinc_wallet/target/deploy/enshrinc_wallet.so
KP=programs/enshrinc_wallet/deploy-keys/enshrinc_wallet-keypair.json
L=/tmp/enshrinc-ledger; PAYER=/tmp/enshrinc-localnet-payer.json
[ -f /tmp/enshrinc-validator.pid ] && kill "$(cat /tmp/enshrinc-validator.pid)" 2>/dev/null || true; sleep 1
solana-test-validator --reset --quiet --ledger $L --rpc-port 8899 --faucet-port 9911 >/tmp/enshrinc-validator.log 2>&1 & echo $! > /tmp/enshrinc-validator.pid
for i in $(seq 1 40); do solana cluster-version -u http://127.0.0.1:8899 >/dev/null 2>&1 && break; sleep 1; done
[ -f $PAYER ] || solana-keygen new --no-bip39-passphrase --silent -o $PAYER >/dev/null
solana airdrop 100 -k $PAYER -u http://127.0.0.1:8899 >/dev/null
B0=$(solana balance -k $PAYER -u http://127.0.0.1:8899 --lamports | cut -d' ' -f1)
solana program deploy -u http://127.0.0.1:8899 -k $PAYER --program-id $KP $SO 2>&1 | grep -E "Program Id|Error"
B1=$(solana balance -k $PAYER -u http://127.0.0.1:8899 --lamports | cut -d' ' -f1)
echo "so_bytes=$(stat -c%s $SO) deploy_cost_lamports=$((B0-B1)) (localnet uses the old 6960 lamports/byte rent; mainnet/devnet now 2575)"
solana program show -u http://127.0.0.1:8899 -k $PAYER $(solana address -k $KP)
node scripts/e2e.ts http://127.0.0.1:8899 $PAYER
kill "$(cat /tmp/enshrinc-validator.pid)" 2>/dev/null || true
