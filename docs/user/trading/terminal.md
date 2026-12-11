# Trade in the terminal

You need a [session key](session-keys.md) on this device.

## Find a token

Open **Trade** and paste a token address (CA) or search by name. The token card shows price, market cap, liquidity,
stage (pump.fun bonding curve or migrated) and a price chart.

{% hint style="info" %}
Token names, tickers and pictures come from third parties and can be fake. Always check the CA.
{% endhint %}

## Buy or sell

1. Choose **Buy** or **Sell** and the session key to use (the list shows how much of its daily limit is left).
2. Enter the amount, or use the presets: 0.05 / 0.1 / 0.5 / 1 SOL for buys, 25 / 50 / 75 / 100 % of your holding for sells.
3. Set slippage with the slider (above the key's maximum the trade is blocked, and the app says which rule).
4. Get a quote: you see the expected amount, the platform fee and the price impact. The network fee is paid by Enshrinc.
5. Confirm. The session key signs in your browser and you get a link to the transaction.

A quote is valid for a short time. If it expires, press **Quote expired: refresh**.

The route is chosen automatically: the pump.fun curve before migration, PumpSwap after, Jupiter for everything else.
On pump.fun and PumpSwap the program itself checks the price against the pool's reserves, so a bad fill is rejected on
chain.

## When a trade is refused

You get a plain message saying which rule blocked it:

| Message | Meaning |
|---|---|
| per-trade limit | the amount is above the key's per-trade limit |
| daily limit | the key's daily limit is used up |
| token not allowed | the token is not in the key's list |
| slippage | the price moved more than the key allows |
| expired | the key's lifetime is over |
| route not allowed | the key does not allow this venue |
| price impact | the trade would move the price too much |

## Positions

**Positions** shows each token you hold with the average cost and profit / loss in SOL.

Every swap returns its result to your Enshrinc wallet. A session key cannot send anything anywhere else.
