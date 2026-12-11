# Send and withdraw

Every transfer out of your Enshrinc wallet needs a SHRINCS signature made in your browser.

1. On the Wallet page press **Send / Withdraw**.
2. Choose the token, paste the recipient's Solana address and enter the amount.
3. Press **Review & sign** and check the details.
4. Unlock the key with your device password (or the 24 words) and sign.
5. You get a link to the transaction.

Enshrinc pays the network fee.

If Enshrinc's fee payer cannot pay at that moment, nothing is sent and the app offers **Pay fee from Privy wallet**:
the same withdrawal, with the network fee (about 0.00001–0.00005 SOL) paid by your Privy wallet. That wallet needs a
little SOL for it. This path goes straight to Solana, so it works even if Enshrinc's servers are down.

## What is signed

The signature covers exactly this action: the recipient, the amount, the token and a one-time number (nonce). Nobody can
change the address or the amount after you sign, and an old signature cannot be used again.

## Signing takes a few seconds

SHRINCS signing runs in the background, so the page stays usable. Usually the app uses a small, fast signature
(725 bytes). Each of those can be used once, and your wallet has 4 096 of them; the app picks the next free one from the
blockchain, so two devices never reuse one. After that, or if needed, it uses the larger stateless signature, which
works forever.

## Withdrawals are never paused

Even if Enshrinc pauses trading in an emergency, withdrawals with your SHRINCS key keep working. The program does not
check the pause for withdrawals.
