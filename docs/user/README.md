# Welcome to Enshrinc

**Enshrinc — the first SHRINCS platform on Solana.**

Enshrinc is a quantum-safe wallet on Solana. Your money sits in an on-chain wallet that obeys one key: a
**SHRINCS** signature, the hash-based signature scheme Bitcoin developers proposed for Bitcoin's post-quantum upgrade.
The key is made from 24 words in your browser and never leaves it.

On top of the wallet run the platform's services. At launch that is **trading**: buy and sell any Solana token through
Jupiter, the pump.fun bonding curve or PumpSwap, using **session keys** that can trade inside limits you set but can
never withdraw.

## Why it matters

Every normal Solana address *is* an ed25519 public key. A large enough quantum computer can derive the private key from
a public key (Shor's algorithm). On that day ("Q-Day") every Solana balance is exposed. Hash-based signatures like
SHRINCS do not rely on elliptic curves, so a quantum computer cannot forge them.

There is also a problem you have today: private keys leak (imported into trading bots, stolen from hacked services).
Your SHRINCS key never leaves your browser, and session keys cannot take your money out.

## What you can do

* **Hold** SOL and any SPL token (USDC, memecoins, anything) in your Enshrinc wallet.
* **Deposit** from any wallet or exchange: it is a normal Solana address.
* **Send and withdraw** with a SHRINCS signature made in your browser.
* **Trade** with session keys: per-trade and daily limits, allowed tokens and routes, max slippage, expiry. Network
  fees are paid by Enshrinc, the session key holds 0 SOL.
* **Revoke** any session key with one click.
* **Launch** a pump.fun coin from your wallet under on-chain dev rules buyers can check:
  [Enshrinc Launch](launch/launch.md).

## Start

1. Open [app.enshrinc.com](https://app.enshrinc.com) and log in.
2. [Create your quantum wallet](getting-started/create-wallet.md) and write down the 24 words.
3. [Deposit](getting-started/deposit.md) SOL or tokens.

{% hint style="warning" %}
Your 24 words are the only way to withdraw. Nobody can recover them for you, not even Enshrinc.
{% endhint %}
