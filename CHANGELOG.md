# Changelog

All notable changes to this project are documented here.
Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versions follow [SemVer](https://semver.org/).

## [Unreleased]

## [0.1.0] — 2026-12-10

First public release: the SHRINCS core and the vault program.

### Added
- **`shrincs-verify`** — `no_std` Rust implementation of SHRINCS (BIP draft v0.2.0, `shrincs-bip@4a01ad5`):
  stateful (WOTS+C + UXMSS/BXMSS) and stateless (SPHINCS+-like + FORS) verification without alloc,
  `sol_sha256` syscall on Solana; optional `sign` feature for keygen and signing.
  Passes every BIP test vector byte for byte, plus negative cases.
- **`shrincs-wasm` / `shrincs-js`** — browser build of the same code: 24 words → key, sign, verify.
- **`programs/enshrinc`** — Solana program on Pinocchio (62.8 KB):
  `create_vault`, chunked `SigBuffer`, `withdraw_sol`, `withdraw_spl`,
  on-chain stateful leaf reservation and counter, per-vault nonce, domain `enshrinc:v1`;
  session keys (`create/update/revoke_session`, guardian revoke) with token allow-list, routes,
  per-trade and daily caps, slippage and expiry; `session_swap` through Jupiter v6 with
  before/after vault balance checks and a hard 1 % fee cap; admin `Config` (treasury, relayer, pause) —
  pause never blocks withdrawals.
- **`enshrinc-sdk`** — TypeScript instruction builders, PDA helpers and message encoding.
- **Tests** — Mollusk suite (CU table, withdrawal attacks, session rules, malicious router, PDA griefing)
  and a live `solana-test-validator` end-to-end run.
- Repository: README, security policy, contributing guide, issue/PR templates, CI (build, tests, `.so` size, gitleaks).

### Measured
- Stateful withdrawal (BXMSS-12, 725 B signature): ~57k CU.
- Stateless withdrawal (5 777 B signature): 276k–335k CU, worst case ~530k.

[Unreleased]: https://github.com/Mizd1r/enshrinc/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/Mizd1r/enshrinc/releases/tag/v0.1.0
