# What is SHRINCS

SHRINCS is a **hash-based** signature scheme designed by Jonas Nick (Blockstream) and proposed for Bitcoin's
post-quantum upgrade ([BIP draft](https://github.com/SHRINCS/shrincs-bip)). Its security rests only on the SHA-256 hash
function, which quantum computers can only weaken slightly, unlike ed25519 or ECDSA, which Shor's algorithm breaks.

One SHRINCS key has two ways to sign:

| | Size | Use |
|---|---|---|
| **Stateful** (one-time signatures in a Merkle tree, 4 096 per wallet) | 725 bytes | everyday actions, fast and cheap |
| **Stateless** | 5 777 bytes | fallback that works forever |

A one-time signature is safe only if it signs one message, ever. Enshrinc reserves and burns each one **on chain**
before your browser signs, so it can never be reused, even from two devices.

Enshrinc checks the full signature inside the Solana program, in one transaction. The program's code is open and the
deployed program is a verified build of it: see [Program address and source code](../reference/program.md).
