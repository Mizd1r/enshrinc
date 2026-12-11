# Launch a coin the dev can't dump

Enshrinc Launch puts a new pump.fun coin on chain from your Enshrinc wallet. Your wallet is the coin's creator from the
first block, and you set rules for yourself that the Enshrinc program enforces: how much of the supply you may sell per
day, and whether you may withdraw the coin at all. You can make the rules stricter later. Nobody can make them looser:
not you, not Enshrinc.

Buyers see the rules, everything you sold and every transaction on the coin's public page. Share that link on X.

## What you need

- An Enshrinc wallet with your first buy plus **0.02 SOL** in it. The creation itself costs about 0.004 SOL (pump.fun's
  account rent); the program sets aside up to 0.02 SOL for it during the launch and returns what isn't used in the same
  transaction.
- A [session key](../trading/session-keys.md) on this device that may trade **any token** on the **pump.fun** route
  (the **Degen** preset does). The coin is new, so it can't be on a key's allow-list. The launch and the first buy count
  toward the key's per-trade and daily limits.

## Launch

1. Open **New → Launch** (on the phone: **More → Launch**).
2. Enter the name (up to 32 characters), the ticker (up to 10), an optional description, the image (png, jpeg, webp
   or gif, up to 1 MB) and optional links (website, X, Telegram).
3. Enter **Your first buy (SOL)**. It happens in the same transaction as the creation, so nobody can buy before you.
4. Set your **Dev rules**:
   - **Daily sell limit**: the most you may sell per UTC day, as a share of the coin's supply (from no selling at all to
     no limit).
   - **Block token withdrawals**: the coin can't leave your wallet; you can only sell it here within the daily limit.
     If you allow withdrawals, they count toward the same daily limit, so the limit can't be bypassed by moving the
     coin out.
5. Pick the session key and press **Launch on pump.fun**. Your session key and a fresh key for the coin sign in your
   browser. Before signing, the app checks the transaction: the creator is your wallet, the rules are the ones you
   chose, the first buy is the amount you entered.

You land on the coin's public page.

## The public page

`app.enshrinc.com/c/<coin address>` shows, without login:

- **dev wallet is enshrinc'd**: the coin's creator on pump.fun is your Enshrinc wallet;
- the rules: the daily sell limit and whether withdrawals are blocked;
- how much you hold, how much you sold today and in total, as a share of supply;
- every transaction of your wallet in this coin (launch, buys, sells, withdrawals, rule changes) with links to Solscan;
- links to pump.fun and to your website and socials.

**Share on X** posts the link with a short summary; X shows a preview card with the coin's image and rules.
**Copy link** and **Copy CA** copy the page link and the coin address.

{% hint style="info" %}
The rules cover your Enshrinc wallet only. If you also bought the coin from other wallets, those are not covered, and
the page can't know about them.
{% endhint %}

## Make the rules stricter

On **Launch → My coins**, press **Tighten rules** next to the coin. You can lower the daily limit or block withdrawals;
looser options are not offered. Your Privy wallet signs. This is permanent.

## Creator fees

pump.fun pays creator fees on every trade of your coin, before and after it moves to PumpSwap. They collect for your
wallet. **Launch → My coins** shows how much is waiting; **Collect fees** moves them into your Enshrinc wallet (the
network fee is paid by Enshrinc).

A share of the creator fees (30% at launch) buys back and burns $ENSHRINC. The share you see at launch is the most you
will ever pay: Enshrinc can lower it, not raise it for your coins. The program caps it at 50%.

## What Enshrinc can't do

- Move your coin or your SOL. Withdrawals still need your SHRINCS signature, and the launch rules only add limits.
- Loosen your rules or change who receives the creator fees.
- Pause your withdrawals: a pause stops new launches and trades, never withdrawals.
