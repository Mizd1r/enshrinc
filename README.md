# Enshrinc

**Enshrinc — the first SHRINCS platform on Solana.** A Solana wallet program that only a SHRINCS post-quantum signature can spend from. SHRINCS is the hash-based signature scheme proposed for Bitcoin (BIP draft, `SHRINCS/shrincs-bip`).

Phase 0 (this commit): the SHRINCS core.

| Path | What |
|---|---|
| `crates/shrincs-verify` | `no_std` Rust SHRINCS (BIP draft v0.2.0). `verify` without alloc, `sol_sha256` syscall on Solana; `sign` feature: keygen + sign. Passes all BIP test vectors. |
| `crates/shrincs-wasm`, `packages/shrincs-js` | Browser build: 24 words → key, sign, verify (same Rust code). |
| `programs/enshrinc_wallet` | Anchor program: `create_vault`, chunked `SigBuffer`, `withdraw_sol`, `withdraw_spl`, on-chain stateful-leaf counter, nonce replay protection. |
| `tests/wallet` | Mollusk tests: CU table, attack cases. |
| `vectors/` | BIP test vectors (fingerprints match the BIP repo). |
| `docs/shrincs-notes.md` | Spec version, parameters, key derivation. |
| `docs/SPIKE-0.md` | Phase-0 results (CU, sizes, costs, protocol). |

```
bash scripts/test-all.sh       # vectors (Rust + WASM), program build, Mollusk tests
bash scripts/localnet-e2e.sh   # deploy to solana-test-validator and run a live flow
```

Principles: the SHRINCS key and signing exist only in the user's browser. No server, relayer or admin key can move vault funds.
