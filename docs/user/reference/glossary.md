# Glossary

**SHRINCS** — hash-based, post-quantum signature scheme proposed for Bitcoin. Your Enshrinc wallet obeys only this key.

**24 words** — your recovery phrase. The SHRINCS key is derived from it.

**Enshrinc wallet (vault)** — your account in the Enshrinc program on Solana. It holds your SOL and tokens.

**Session key** — a small key that can trade inside your wallet within limits. Cannot withdraw.

**Guardian** — your Privy login wallet. Can revoke session keys and approve signature slots. Cannot withdraw.

**Relayer** — Enshrinc's fee payer. Pays network fees so your session keys need 0 SOL. Cannot move your funds.

**Nonce** — a counter signed into each action, so an old signature cannot be reused.

**Signature slot (leaf)** — one of the 4 096 one-time fast signatures of your key. Burned on chain before use.

**Slippage** — how much worse than the quote a trade may fill.

**CA** — contract (mint) address of a token.

**Q-Day** — the day a quantum computer can break elliptic-curve signatures such as Solana's ed25519.
