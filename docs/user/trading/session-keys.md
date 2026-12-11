# Session keys

Signing every trade with SHRINCS would be slow. A **session key** is a separate small key that lives in your browser and
can trade **inside your wallet** within rules you set. It cannot withdraw, create other keys or change its own rules.
It holds 0 SOL: Enshrinc pays the network fees.

## Create a key

1. Open **Keys** and press **New key**.
2. Pick a preset or set the rules yourself:

| Preset | Tokens | Routes | Per trade | Per day | Slippage | Lifetime |
|---|---|---|---|---|---|---|
| **Safe** | only SOL ↔ USDC | Jupiter | 1 SOL | 5 SOL | 1 % | 30 days |
| **Degen** | any token | pump.fun curve, PumpSwap, Jupiter | 0.5 SOL | 2 SOL | 15 % | 7 days |

3. Press **Review & sign** and sign with your SHRINCS key. Creating or changing a key always needs SHRINCS.

## The rules

| Rule | What it does |
|---|---|
| Allowed tokens | **Only listed tokens** (up to 8 mint addresses) or **Any token** |
| Routes | pump.fun bonding curve, PumpSwap, Jupiter |
| Per-trade limit | max SOL in one trade |
| Daily limit | max SOL per day (UTC) |
| Max slippage | the worst price the key accepts compared with the quote |
| Lifetime | 1 to 365 days |

All rules are stored and checked **on chain**, on every trade. The Enshrinc server cannot bypass them.

{% hint style="warning" %}
With **Any token**, a thief holding your session key could buy a worthless token at a bad price. The daily limit caps
that loss. **Only listed tokens** closes this risk completely.
{% endhint %}

## Your keys

The Keys page lists each key with its rules, today's remaining limit and expiry. How many keys you can have active at
once depends on your [tier](tiers.md).

* **Revoke**: signs with SHRINCS. The key stops working at once.
* **Quick revoke (Privy)**: revokes with your Privy login wallet, no SHRINCS needed. Revoking only closes access, so the
  guardian is allowed to do it.
* **Reveal key** / **Copy key**: export the key to use it on another device. Anyone with it can trade within its rules until you
  revoke it.
