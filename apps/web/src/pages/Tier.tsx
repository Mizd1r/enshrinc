import { useState } from "react";
import { VersionedTransaction } from "@solana/web3.js";
import { useWallet } from "../lib/wallet.tsx";
import { useAccount } from "../lib/account.tsx";
import { api, errorText } from "../lib/api.ts";
import { b64 } from "../lib/keystore.ts";
import { explorer, fromBase, short, toBase, usd } from "../lib/format.ts";
import { Badge, Button, Field, Notice } from "../ui/kit.tsx";

const FEATURE_NAMES: Record<string, string> = { lend: "Lend your bag", stealth: "Stealth" };

export function Tier() {
  const w = useWallet();
  const acc = useAccount();
  const t = w.me.tier;
  const tiers = w.cfg.tiers;
  const features = [...new Set(tiers.flatMap((x) => Object.keys(x.features)))];
  const payer = acc.wallets.find((x) => x.address === w.me.user.wallet) ?? null;
  const [amt, setAmt] = useState("0.1");
  const [quote, setQuote] = useState<{ tx: string; out: string; impact: number } | null>(null);
  const [busy, setBusy] = useState<"quote" | "send" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sig, setSig] = useState<string | null>(null);
  const sym = w.cfg.token.symbol;

  const getQuote = async () => {
    setBusy("quote"); setErr(null); setSig(null);
    try { const r = await api.tokenBuy(toBase(amt, 9).toString()); setQuote({ tx: r.transaction, out: r.outAmount, impact: r.priceImpactPct }); }
    catch (e) { setErr(errorText(e)); } finally { setBusy(null); }
  };
  const buy = async () => {
    if (!quote || !payer) return;
    setBusy("send"); setErr(null);
    try {
      const raw = Uint8Array.from(atob(quote.tx), (c) => c.charCodeAt(0));
      const tx = VersionedTransaction.deserialize(raw);
      if (tx.message.staticAccountKeys[0].toBase58() !== payer.address) throw new Error("Refused to sign: the purchase is not paid from your Privy wallet");
      const signed = await payer.signTransaction(raw);
      const r = await api.tokenSend(b64(signed));
      setSig(r.signature); setQuote(null);
      // holdings are re-read right away; the chain may need a few seconds to settle
      for (let i = 0; i < 6; i++) { await new Promise((res) => setTimeout(res, 2500)); const m = await w.reloadMe(true); if (m.tier.holdings && m.tier.holdings.amount !== t.holdings?.amount) break; }
    } catch (e) { setErr(errorText(e)); } finally { setBusy(null); }
  };

  return (
    <div className="page">
      <h1>Your tier</h1>
      <section className="card hero">
        <div className="row between wrap">
          <div><div className="label">Current tier</div><div className="big">{t.tier.name}</div></div>
          {t.beta ? <Badge tone="warn">beta: tier set by Enshrinc</Badge> : <Badge tone="accent">{usd(t.holdings?.usd ?? 0)} of ${sym}</Badge>}
        </div>
        <p className="muted">{t.tier.maxSessionKeys} active session key{t.tier.maxSessionKeys === 1 ? "" : "s"} · {(t.tier.feeBps / 100).toFixed(2)}% platform fee per trade</p>
        {!t.beta && t.next && <p>Hold {usd(t.next.usdMissing)} more ${sym} on your Privy wallet {payer && <span className="mono">({short(payer.address)})</span>} for <b>{t.next.tier.name}</b>.</p>}
        {!t.beta && <p className="muted small">Tiers use the current USD value of ${sym} on your Privy wallet, with no averaging. More tokens: more session keys and a lower fee.</p>}
      </section>

      <section className="card">
        <h3>Tiers</h3>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th></th>{tiers.map((x) => <th key={x.id} className={x.id === t.tier.id ? "cur" : ""}>{x.name}{x.minUsd > 0 && <div className="muted small">≈ {usd(x.minUsd)}</div>}</th>)}</tr></thead>
            <tbody>
              <tr><td>Enshrinc wallet, SHRINCS withdrawals</td>{tiers.map((x) => <td key={x.id}>yes</td>)}</tr>
              <tr><td>Active session keys</td>{tiers.map((x) => <td key={x.id}>{x.maxSessionKeys}</td>)}</tr>
              <tr><td>Platform fee per trade</td>{tiers.map((x) => <td key={x.id}>{(x.feeBps / 100).toFixed(2)}%</td>)}</tr>
              {features.map((f) => <tr key={f}><td>{FEATURE_NAMES[f] ?? f}</td>{tiers.map((x) => <td key={x.id}>{x.features[f] ? "yes" : "no"}</td>)}</tr>)}
            </tbody>
          </table>
        </div>
      </section>

      {!w.cfg.beta && w.cfg.token.ca && (
        <section className="card">
          <h3>Buy ${sym}</h3>
          <p className="muted">Swaps SOL from your Privy wallet {payer && <span className="mono">({short(payer.address)})</span>} to ${sym} through Jupiter. Your tier updates as soon as the tokens arrive.</p>
          <div className="row wrap">
            {["0.1", "0.5", "1", "2"].map((v) => <button key={v} className="chip-btn" onClick={() => { setAmt(v); setQuote(null); }}>{v} SOL</button>)}
          </div>
          <Field label="Amount (SOL)"><input inputMode="decimal" value={amt} onChange={(e) => { setAmt(e.target.value); setQuote(null); }} /></Field>
          {quote && <p>You get about <b>{fromBase(quote.out, 6)}</b> ${sym} (price impact {quote.impact.toFixed(2)}%).</p>}
          {err && <Notice kind="error">{err}</Notice>}
          {sig && <Notice kind="ok">Bought. <a href={explorer(w.cfg.network, "tx", sig)} target="_blank" rel="noopener noreferrer">View transaction</a></Notice>}
          {!payer && <Notice kind="warn">Your Privy wallet is not connected yet.</Notice>}
          <div className="row end">
            {quote ? <Button busy={busy === "send"} onClick={() => void buy()} disabled={!payer}>Buy with Privy wallet</Button>
              : <Button kind="ghost" busy={busy === "quote"} onClick={() => void getQuote()}>Get quote</Button>}
          </div>
        </section>
      )}
      {w.cfg.beta && <Notice>Beta: ${sym} is not live yet. Everyone uses the tier set by Enshrinc; purchase and holder tiers switch on when the token launches.</Notice>}
    </div>
  );
}
