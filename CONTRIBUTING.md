# Contributing to Enshrinc

Thanks for helping make Solana quantum-safe. 🛡️

## Ground rules

- **Security first.** Anything touching `programs/enshrinc` or `crates/shrincs-verify` needs a test,
  and ideally an attack test that fails without your change.
- **Keep the program small.** The `.so` must stay under **200 KB** (CI checks it). No Anchor, no alloc in the program.
- **Never commit secrets.** No keypairs, `.env` files or API keys. CI runs [gitleaks](https://github.com/gitleaks/gitleaks) on every push.
- Security issues go through [SECURITY.md](SECURITY.md), not public issues.

## Workflow

1. Open or pick an issue. Labels tell you where it lives:

   | Label | Area |
   |---|---|
   | `program` | Solana program (`programs/enshrinc`) |
   | `verifier` | SHRINCS verifier / WASM (`crates/*`, `packages/shrincs-js`) |
   | `frontend` | Web app and SDK |
   | `security` | Hardening, threat model, audits |
   | `docs` | Documentation |
   | `good first issue` | Small, well-scoped, a good start |

2. Fork, branch from `main` (`feat/…`, `fix/…`, `docs/…`).
3. Run the checks locally (see below).
4. Open a pull request using the template. Keep it focused: one change per PR.

## Local checks

```bash
cargo test --release -p shrincs-verify --features sign
cargo build --release -p shrincs-wasm --target wasm32-unknown-unknown && node packages/shrincs-js/test.ts
(cd programs/enshrinc && cargo build-sbf --arch v3)
(cd tests/mock_router && cargo build-sbf --arch v3)
cargo test --release -p wallet-tests --test program -- --test-threads=1
gitleaks git .
```

## Commit style

Short imperative subject (`program: check mint owner in session_swap`), body explaining *why*.
Update `CHANGELOG.md` under **Unreleased** for user-visible changes.

## License

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
