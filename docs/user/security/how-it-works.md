# How your wallet is protected

## Your money is in a program, not on a key

Your Enshrinc wallet is an account of the Enshrinc program on Solana. No ordinary private key owns it. The program moves
money out only in two cases:

1. **Withdraw / send**: with a valid SHRINCS signature over that exact action (recipient, amount, token, nonce).
2. **Swap**: with a session key, within its rules, and the result must come back into the same wallet.

## Who can do what

| Who | Can | Cannot |
|---|---|---|
| You, with the 24 words / SHRINCS key | withdraw, create / change / revoke session keys | — |
| A session key | trade inside its rules | withdraw, exceed limits, create keys |
| Your Privy login (guardian) | revoke session keys, approve signature slots | withdraw, create session keys |
| Enshrinc server and relayer | pay network fees, deliver transactions | move your funds, even if hacked |
| Enshrinc admin | pause trading in an emergency, set fees (max 1 %) | touch your wallet, stop withdrawals |

## Where the key lives

The SHRINCS key is derived from your 24 words in your browser and stored there, encrypted with your password
(Argon2id + AES-GCM). It is never sent anywhere. It locks itself after 15 minutes without signing.

## Before you sign

The app checks every transaction prepared by the server before your key signs it: who pays the fee, which instruction,
which amounts. If anything differs from what you asked for, it refuses to sign.
