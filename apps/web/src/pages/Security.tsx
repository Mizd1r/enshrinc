import { useState } from "react";
import { useWallet } from "../lib/wallet.tsx";
import { signer } from "../lib/signer.ts";
import { store } from "../lib/store.ts";
import { explorer, short } from "../lib/format.ts";
import { Badge, Button, Copy, Notice } from "../ui/kit.tsx";

export function Security() {
  const w = useWallet();
  const v = w.vault!;
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="page">
      <h1>Security</h1>
      <section className="card">
        <h3>How your wallet is protected</h3>
        <ul className="ticks">
          <li>Funds sit in an on-chain program wallet. Nothing moves out without a SHRINCS signature over that exact action (address, amount, nonce). Replays are rejected on chain.</li>
          <li>The SHRINCS key is derived from your 24 words in this browser and stored here encrypted with your password (Argon2id + AES-GCM). It is never sent anywhere.</li>
          <li>Session keys can only swap inside the wallet, within their limits. The result always returns to this wallet.</li>
          <li>Your Privy wallet is the guardian: it can revoke session keys and approve signature slots. It cannot withdraw.</li>
          <li>The Enshrinc server and relayer cannot move your funds, even if they are compromised.</li>
        </ul>
      </section>
      <section className="card">
        <h3>This wallet</h3>
        <dl className="kv">
          <dt>Address</dt><dd className="row"><span className="mono">{short(v.address, 8)}</span><Copy text={v.address} /><a href={explorer(w.cfg.network, "account", v.address)} target="_blank" rel="noopener noreferrer">Solscan</a></dd>
          <dt>SHRINCS public key</dt><dd className="mono wrap small">{v.pubkey}</dd>
          <dt>Guardian (Privy)</dt><dd className="mono">{short(v.guardian, 6)}</dd>
          <dt>Program</dt><dd className="row"><span className="mono">{short(w.cfg.programId, 6)}</span><a href={explorer(w.cfg.network, "account", w.cfg.programId)} target="_blank" rel="noopener noreferrer">Solscan</a></dd>
          <dt>Key on this device</dt><dd>{w.key ? <>{w.unlocked ? <Badge tone="ok">unlocked</Badge> : <Badge>locked</Badge>}</> : <Badge tone="warn">not here</Badge>}</dd>
        </dl>
        <div className="row wrap">
          {w.unlocked && <Button kind="ghost" onClick={() => void signer.lock()}>Lock now</Button>}
          {!w.unlocked && w.key && <Button kind="ghost" onClick={() => void w.unlock()}>Unlock</Button>}
        </div>
        <p className="muted small">The key locks itself after 15 minutes without signing.</p>
      </section>
      <section className="card">
        <h3>New device</h3>
        <p>Log in with the same Privy account and enter your 24 words. That restores full control. Without the 24 words nobody can withdraw, including Enshrinc.</p>
      </section>
      {w.key && (
        <section className="card">
          <h3>Remove from this device</h3>
          <p className="muted">Deletes the encrypted key from this browser. The wallet and funds stay on chain; you will need the 24 words to use it here again.</p>
          {confirm ? (
            <Notice kind="warn">
              Make sure you have your 24 words. <div className="row"><Button kind="danger" onClick={async () => { await signer.lock(); await store.deleteKey(w.key!.pubkey); w.setKey(null); location.assign("/"); }}>Remove key</Button><Button kind="ghost" onClick={() => setConfirm(false)}>Cancel</Button></div>
            </Notice>
          ) : <Button kind="danger" onClick={() => setConfirm(true)}>Remove key from this device</Button>}
        </section>
      )}
    </div>
  );
}
