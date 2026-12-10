# FAQ

**Is Enshrinc custodial?**
No. Only your SHRINCS key, made from your 24 words in your browser, can move money out of your wallet. Enshrinc never
sees it.

**I lost my 24 words. Can you help?**
No one can. The wallet is designed so that nobody, including Enshrinc, can withdraw without them. If you are still
logged in on a device with your password, withdraw everything to a new wallet now.

**I forgot my device password.**
Restore with your 24 words; you will set a new password.

**Why do I need to log in with Privy?**
The login identifies your account and gives you a guardian wallet that can revoke session keys. It cannot withdraw.

**Who pays network fees?**
Enshrinc pays them for withdrawals, key changes and trades. Trades have a platform fee (see [Tiers and fees](../trading/tiers.md)).

**Can I deposit from an exchange?**
Yes. Withdraw to your Enshrinc wallet address on the Solana network.

**What if Enshrinc goes offline?**
Your funds stay in the on-chain program. The code is open, so a withdrawal can be built and signed without our servers.

**What can someone do with a stolen session key?**
Only trade inside your wallet, within that key's limits, until it expires or you revoke it. It cannot withdraw.

**Why is a signature sometimes slower?**
The fast 725-byte signature can be used 4 096 times per wallet. The larger stateless signature takes a little longer
to upload and verify, but works forever.

**Is there a limit on withdrawals?**
No. Withdrawals have no platform fee, and they keep working even when trading is paused.
