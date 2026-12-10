# Use Enshrinc on a new device

1. Open [app.enshrinc.com](https://app.enshrinc.com) and log in with the **same** Privy account.
2. The app sees that this account already has an Enshrinc wallet and asks for its 24 words.
3. Enter the words and set a password for this device.

That restores full control: withdrawals, session keys, trading. The app checks that the words belong to the wallet
linked to your login and stops if they do not.

## Session keys on the new device

Session keys live on the device that created them. To trade from another device, either create a new key there, or use
**Show / copy key** on the old device and **Import a session key** on the new one (Keys page).

## Remove the key from a device

**Security → Remove key from this device** deletes the encrypted key from that browser. The wallet and funds stay on
chain. You need the 24 words to use the wallet there again.

## Lost the 24 words?

Funds in that wallet cannot be moved without them. This is the point of the design: no server, admin or support person
can move them either. You can create a new wallet for your login and keep using Enshrinc.
