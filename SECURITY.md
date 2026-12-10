# Security Policy

Enshrinc holds user funds. We take every report seriously.

## Reporting a vulnerability

**Please do not open a public issue for security problems.**

Use GitHub's private reporting: **Security → Report a vulnerability** on this repository
([direct link](https://github.com/Mizd1r/enshrinc/security/advisories/new)).

Include:
- what is affected (program instruction, verifier, SDK, web app, relayer);
- steps or a test case to reproduce (a Mollusk test against `tests/wallet` is ideal);
- impact: what an attacker gains, under which assumptions.

We aim to acknowledge within **48 hours** and to share a fix plan within **7 days**.
We credit reporters in the release notes unless you prefer otherwise.

## Scope

In scope:
- `programs/enshrinc` — any way to move vault funds without a valid SHRINCS signature,
  to exceed session-key rules, to replay a signature, to reuse a stateful leaf,
  to block a withdrawal, or to make the admin/relayer/guardian more powerful than documented;
- `crates/shrincs-verify` — accepting an invalid signature, or any divergence from the SHRINCS BIP draft v0.2.0;
- `crates/shrincs-wasm`, `packages/*` — key derivation or signing mistakes that leak or weaken keys.

Out of scope: attacks that need the user's 24 words or an already-compromised browser,
volumetric denial of service, issues in third-party routers (Jupiter, pump.fun, PumpSwap)
that do not let funds leave the vault outside the session rules.

## Supported versions

| Version | Supported |
|---|---|
| `main` | ✅ |
| `v0.1.x` | ✅ |

## Status

The program is **not audited yet** and SHRINCS is a BIP draft. Use at your own risk.
