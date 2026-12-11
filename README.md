<p align="center">
  <img src="docs/github/banner.png" alt="Enshrinc — Quantum-safe wallet on Solana" width="100%">
</p>

<p align="center">
  <a href="https://github.com/Mizd1r/enshrinc/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Mizd1r/enshrinc/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-7c5cff.svg"></a>
  <a href="https://explorer.solana.com/address/HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT"><img alt="Solana program" src="https://img.shields.io/badge/solana-HQgo…YHGT-9945FF?logo=solana&logoColor=white"></a>
  <a href="https://verify.osec.io/status/HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT"><img alt="Verified build" src="https://img.shields.io/badge/verified%20build-OtterSec%20%E2%9C%93-2ea44f"></a>
  <img alt="Program size" src="https://img.shields.io/badge/.so-68%20KB-7c5cff">
  <img alt="Pinocchio" src="https://img.shields.io/badge/built%20with-Pinocchio-black">
  <a href="https://app.enshrinc.com"><img alt="App" src="https://img.shields.io/badge/app-app.enshrinc.com-111?logo=googlechrome&logoColor=white"></a>
</p>

<p align="center">
  <b>Enshrinc is a Solana wallet that can only be spent with a post-quantum signature.</b><br>
  The first SHRINCS platform on Solana: the key lives in your browser, the program enforces every spend path.
</p>

<p align="center">
  <a href="https://app.enshrinc.com">App</a> ·
  <a href="#how-shrincs-works">How it works</a> ·
  <a href="#security-model">Security model</a> ·
  <a href="docs/user/README.md">User guide</a> ·
  <a href="docs/api/README.md">API</a> ·
  <a href="docs/DEPLOY.md">Deploy</a> ·
  <a href="#build-and-test">Build</a> ·
  <a href="#roadmap">Roadmap</a> ·
  <a href="SECURITY.md">Report a vulnerability</a>
</p>

---

## Contents

- [What is Enshrinc](#what-is-enshrinc)
- [Why quantum-safe](#why-quantum-safe)
- [How SHRINCS works](#how-shrincs-works)
- [Architecture](#architecture)
- [Security model](#security-model)
- [Repository layout](#repository-layout)
- [Build and test](#build-and-test)
- [Program address and verified build](#program-address-and-verified-build)
- [Roadmap](#roadmap)
- [Docs](#docs)
- [License](#license)

## What is Enshrinc

Enshrinc is a **vault program on Solana** whose funds move only when a **SHRINCS** signature says so. SHRINCS is the hash-based, post-quantum signature scheme proposed for Bitcoin ([`SHRINCS/shrincs-bip`](https://github.com/SHRINCS/shrincs-bip)). Enshrinc verifies it fully on-chain, in a single transaction.

- 🔐 **Your key, your browser.** A 24-word phrase derives the SHRINCS key locally (WASM). It never touches a server.
- ⚛️ **Quantum-safe withdrawals.** `withdraw_sol` / `withdraw_spl` require a SHRINCS signature. No ed25519 key, admin or relayer can move vault funds.
- ⚡ **Fast trading with session keys.** A SHRINCS signature can authorise an ed25519 *session key* with hard on-chain limits (tokens, routes, per-trade and daily caps, slippage, expiry) to swap through Jupiter, pump.fun or PumpSwap.
- 🪶 **Small and cheap.** Written in [Pinocchio](https://github.com/anza-xyz/pinocchio), no Anchor, no alloc: the program is **68 KB** (deploy ≈ 0.18 SOL), a stateful SHRINCS withdrawal costs **~57k CU**.

## Why quantum-safe

Every normal Solana account is an **ed25519** public key. A large enough quantum computer running Shor's algorithm can derive the private key from a public key, and on Solana the public key *is* the address. Every balance is exposed the day such a machine exists, and there is no way to migrate funds that someone else can already sign for.

Hash-based signatures do not rely on elliptic curves or factoring. Their security reduces to the preimage and collision resistance of a hash function (here SHA-256), which quantum computers only weaken quadratically (Grover). Holding funds in an Enshrinc vault means that **the only key that can withdraw is a hash-based one**.

## How SHRINCS works

SHRINCS combines two hash-based signature paths under one 48-byte public key:

| Path | Construction | Size | Use |
|---|---|---|---|
| **Stateful** | WOTS+C one-time signatures in an XMSS-style Merkle tree (Enshrinc uses **BXMSS-12**: 4 096 leaves) | **725 B**, constant | Everyday withdrawals and key management. Each leaf signs **exactly one** message. |
| **Stateless** | SPHINCS+-like hypertree (5 × XMSS h=9) + FORS (k=10, a=13) | **5 777 B** | Fallback forever: works after the 4 096 stateful leaves are used, or if state is lost. |

```text
24 words ──► seed ──► SHRINCS key = pk_seed ‖ stateless_root ‖ stateful_root   (48 B public key)
                         │
        message = program_id ‖ vault ‖ action ‖ nonce ‖ params,   ctx = "enshrinc:v1"
                         │
        ┌────────────────┴────────────────┐
   stateful leaf #i (725 B)        stateless (5 777 B)
        └────────────────┬────────────────┘
                         ▼
         on-chain verify via sol_sha256 (~180 CU per hash)
```

On-chain cost (Mollusk, full `withdraw_sol` instruction):

| Signature | Bytes | Compute units |
|---|---:|---:|
| Stateful BXMSS-12, any leaf | 725 | ~57 000 |
| Stateless (measured range) | 5 777 | 276 000 – 335 000 |
| Stateless, theoretical worst case | 5 777 | ~530 000 (limit is 1.4M) |

The verifier (`crates/shrincs-verify`) is `no_std`, has no allocator on the verify path, and passes every BIP test vector in Rust and in WASM, byte for byte. Details: [`docs/shrincs-notes.md`](docs/shrincs-notes.md).

## Architecture

<p align="center">
  <img src="docs/github/architecture.png" alt="Enshrinc architecture: browser signs, signature chunks go to a SigBuffer PDA, the program verifies and moves funds from the Vault PDA; session keys swap via Jupiter, pump.fun and PumpSwap" width="100%">
</p>

1. **Browser** derives the SHRINCS key from 24 words and signs locally.
2. The signature is uploaded into a **SigBuffer PDA** (`["sigbuf", vault, authority]`) — one chunk for stateful, several for stateless.
3. The **Enshrinc program** checks `sha256(message)`, verifies the signature, enforces the nonce and the leaf counter, then moves funds out of the **Vault PDA**.
4. For trading, a **session key** executes `session_swap` within its signed rules. The **relayer** co-signs and pays fees, but can never move vault funds on its own.

Off chain, one API process ([`apps/api`](apps/api)) is the relayer, the SHRINCS courier, the swap router, the indexer and the
admin backend; the web app ([`apps/web`](apps/web)) is a thin client over its [documented API](docs/api/README.md) and checks
every server-built transaction before a key signs it. Full picture and trust table: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Security model

**What is signed.** Every SHRINCS signature covers
`program_id ‖ vault ‖ action ‖ nonce (u64 LE) ‖ params` with SHRINCS context `ctx = "enshrinc:v1"`.
A signature for one program, one vault, one action and one nonce cannot be replayed anywhere else.

| Action | Params |
|---|---|
| `withdraw_sol` | `recipient ‖ amount` |
| `withdraw_spl` | `mint ‖ destination ‖ amount` |
| `create_session` / `update_session` | `session_key ‖ rules` |
| `revoke_session` | `session_key` |

**Nonce.** Each vault keeps a `nonce`; it is part of the signed message and is incremented after every successful action. Old signatures are dead after use.

**On-chain leaf counter.** A stateful (WOTS+C) leaf is safe only if it signs one message, ever. Enshrinc reserves and **burns the leaf on-chain** (`vault.next_leaf += 1`) in `open_sig_buffer`, *before* the browser signs. The browser takes the leaf index from the chain, never from local state, so two devices can never reuse a leaf. A burned leaf is never accepted again. Reserving a leaf requires the guardian's co-signature (so strangers cannot burn your 4 096 leaves); the stateless path needs no reservation, so the guardian can never block a withdrawal.

**Pause never blocks withdrawals.** The admin can only change `Config` (treasury, relayer, pause). Pause stops `create_vault` and `session_swap`. `withdraw_sol` and `withdraw_spl` **do not read `Config` at all**.

**Session key limits** (signed by SHRINCS, stored on-chain, checked on every `session_swap`):

| Rule | Enforcement |
|---|---|
| Token allow-list (up to 8 mints) or "any token" mode | mint must match |
| Allowed routes | bitmask over Jupiter v6, pump.fun, PumpSwap; router program id must match |
| Per-trade cap, daily cap (lamports) | `amount_in ≤ per_trade`, `spent_today + amount_in ≤ daily` |
| Max slippage | `min_out ≥ quote × (1 − slippage)` |
| Venue price (pump.fun curve, PumpSwap) | the program reads the curve / pool reserves in the same instruction; the fill must be ≥ constant product from those reserves, minus the top pump fee tier (1.25 %), minus the key's slippage |
| Expiry | `now < expires_at` |
| Platform fee | `≤ MAX_FEE_BPS` = 1 %, hard-coded; the admin cannot raise it |

**Direct pump.fun / PumpSwap routes.** Besides Jupiter, `session_swap` can trade straight on a pump.fun bonding curve (v3 trades) or a SOL-quoted PumpSwap pool (v2 trades). The program accepts only those trade instructions, pins the mint, the SOL quote mint, the trader account and (PumpSwap) the pool's own token accounts, and prices the fill against the venue's reserves itself, so neither the relayer's quote nor the router's own minimum is trusted. SOL-paired curves take native SOL from the signer: on curve buys the trader is the temp PDA `["wsol", vault]`, which holds exactly `amount_in` and is emptied back into the vault afterwards.

The program also compares the vault's balances **before and after** the swap: everything the router returns must land back in the vault, and the only lamports that may leave are `amount_in` and the capped fee. The router never sees the relayer, foreign token accounts or other program state accounts. The guardian can **revoke** a session key at any time, but can never create one or move funds.

**Who can do what**

| Role | Can | Cannot |
|---|---|---|
| SHRINCS key (user) | withdraw, create/update/revoke session keys | — |
| Session key | swap within its rules, back into the vault | withdraw, exceed limits, touch other tokens |
| Guardian (user's login wallet) | co-sign a leaf reservation, revoke session keys | move funds, create sessions, block stateless withdrawals |
| Relayer | pay fees, co-sign swaps | move funds without a valid session key |
| Admin | set treasury / relayer / pause | touch vaults, block withdrawals, raise fee above 1 % |

Attack cases covered by tests (`tests/wallet`): empty or garbage signature, wrong key, replay (old and current nonce), corrupted signature, swapped recipient or amount, signature copied into another buffer, leaf reuse, leaf without reservation, reservation without guardian, writing into another user's buffer, withdrawing below rent, closing the vault via `close_sig_buffer`, `init_config` by a non-deployer, session limits and foreign accounts in swaps.

Found a problem? See [SECURITY.md](SECURITY.md).

## Repository layout

```text
enshrinc/
├── apps/
│   ├── api/                  API: relayer, SHRINCS courier, swaps, indexer, tiers, monitoring, admin API (Fastify)
│   ├── web/                  Web app at app.enshrinc.com (Vite + React): wallet, session keys, terminal
│   └── admin/                Admin panel (Vite + React), served by the API under a secret path
├── programs/enshrinc/        Solana program (Pinocchio, no_std): vaults, SigBuffer, withdrawals, session keys, swaps
├── crates/
│   ├── shrincs-verify/       no_std SHRINCS (BIP draft v0.2.0): verify (sol_sha256 on-chain) + keygen/sign feature
│   └── shrincs-wasm/         Browser build of the same code: 24 words → key, sign, verify
├── packages/
│   ├── shrincs-js/           JS wrapper around the WASM + BIP vector test
│   └── enshrinc-sdk/         TypeScript SDK: instruction builders, PDAs, message encoding
├── tests/
│   ├── wallet/               Mollusk tests: CU table, attack cases, session swaps
│   ├── mock_router/          Test router loaded at the Jupiter / pump.fun / PumpSwap ids
│   └── fork/                 Mainnet fork fixtures for the real pump.fun / PumpSwap programs
├── vectors/                  BIP test vectors (fingerprints match the BIP repo)
├── scripts/                  test runners, localnet / fork e2e, init-config.ts
└── docs/                     User guide (GitBook), API, deploy, architecture, spec notes
```

## Build and test

**Requirements:** Rust stable, [Solana / Agave CLI](https://docs.anza.xyz/cli/install) 4.x (`cargo build-sbf`, platform-tools v1.57), Node.js 24, `wasm32-unknown-unknown` target.

```bash
# 1. SHRINCS verifier: all BIP vectors + negative cases
cargo test --release -p shrincs-verify --features sign

# 2. WASM build + the same vectors in Node
rustup target add wasm32-unknown-unknown
cargo build --release -p shrincs-wasm --target wasm32-unknown-unknown
npm ci && node packages/shrincs-js/test.ts

# 3. Program + test router (sBPF v3), then Mollusk tests
(cd programs/enshrinc   && cargo build-sbf --arch v3)
(cd tests/mock_router   && cargo build-sbf --arch v3)
cargo test --release -p wallet-tests --test program -- --nocapture --test-threads=1

# Direct routes against the real pump.fun / PumpSwap programs (mainnet fork in Mollusk):
node tests/fork/dump.ts <mainnet-rpc>        # clones the programs + a live curve and pool
cargo test --release -p wallet-tests --test fork -- --nocapture --test-threads=1
# ... and end to end through the API on solana-test-validator with the same clones
MAINNET_RPC=<mainnet-rpc> bash scripts/pump-fork.sh

# Everything above in one go
bash scripts/test-all.sh

# Live flow on solana-test-validator (deploy + WASM-signed withdrawals)
bash scripts/localnet-e2e.sh

# API, web app and admin panel
npm ci
npm test -w @enshrinc/api                     # unit tests
bash scripts/api-localnet.sh                  # every API flow over HTTP on a local validator
bash scripts/web-localnet.sh --e2e            # web app in a real browser, desktop + phone
bash scripts/web-localnet.sh --admin-e2e      # admin panel in a real browser
```

Running your own instance (env variables, server, nginx, rollback): [`docs/DEPLOY.md`](docs/DEPLOY.md).

CI runs the same steps on every push (fork tests skip without fixtures) and fails if `enshrinc.so` grows beyond **200 KB** (deploy-cost budget).

## Program address and verified build

| Network | Program ID | Status |
|---|---|---|
| Mainnet-beta | [`HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT`](https://explorer.solana.com/address/HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT) | Deployed, [verified build ✅](https://verify.osec.io/status/HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT) |
| Localnet | same ID | Tested end-to-end ([log](docs/e2e-127_0_0_1.json)) |

App: [app.enshrinc.com](https://app.enshrinc.com) · API: `https://api.enshrinc.com` ([Swagger UI](https://api.enshrinc.com/docs), [OpenAPI](https://api.enshrinc.com/v1/openapi.json)).

The on-chain program is a reproducible build of this repository (commit `43d8b83`), checked by OtterSec with [`solana-verify`](https://github.com/Ellipsis-Labs/solana-verifiable-build). Executable hash `52d6a3531a1c840a37689ab10609194e1a4ae377ed53759ab10e8f37b98206b6`. To reproduce:

```bash
solana-verify build --library-name enshrinc --workspace-path programs/enshrinc --arch v3 \
  --base-image solanafoundation/solana-verifiable-build:4.4.1
solana-verify get-executable-hash programs/enshrinc/target/deploy/enshrinc.so
solana-verify get-program-hash -u https://api.mainnet-beta.solana.com HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT
```

## Roadmap

- [x] **Phase 0** — SHRINCS verifier in `no_std` Rust; all BIP vectors (Rust + WASM); on-chain verification in one transaction
- [x] Vault program on Pinocchio: SigBuffer, on-chain leaf counter, nonce, SOL/SPL withdrawals
- [x] Session keys with on-chain limits; `session_swap` via Jupiter with before/after balance checks
- [x] TypeScript SDK + live localnet end-to-end
- [x] Direct pump.fun / PumpSwap routes with on-chain reserve price check
- [x] Relayer, SHRINCS courier, indexer, tiers ([API](docs/api/README.md))
- [x] Web app at [app.enshrinc.com](https://app.enshrinc.com): key in the browser, guardian login, session keys, terminal
- [x] Admin panel, monitoring and alerts
- [x] Mainnet deployment + verified build
- [ ] External audit

## Docs

- [`docs/user`](docs/user/README.md) — **user guide** (GitBook): create a wallet, deposit, withdraw, session keys, trading, tiers, security, FAQ
- [`docs/api/README.md`](docs/api/README.md) — internal API guide; spec [`openapi.json`](docs/api/openapi.json), live [Swagger UI](https://api.enshrinc.com/docs)
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — components, accounts, API modules, trust table
- [`docs/DEPLOY.md`](docs/DEPLOY.md) — deployment, environment variables, `init_config`, nginx, operations
- [`docs/shrincs-notes.md`](docs/shrincs-notes.md) — SHRINCS spec version, parameters, signature sizes, key derivation
- [`docs/SPIKE-0.md`](docs/SPIKE-0.md) — phase-0 results: CU, sizes, deployment cost, protocol notes
- [`SECURITY.md`](SECURITY.md) — reporting vulnerabilities, scope
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — workflow, labels, checks
- [`CHANGELOG.md`](CHANGELOG.md) — releases
- SHRINCS BIP draft — [github.com/SHRINCS/shrincs-bip](https://github.com/SHRINCS/shrincs-bip)

## License

[MIT](LICENSE) © 2026 Enshrinc contributors
