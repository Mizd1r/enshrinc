import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { PublicKey } from "@solana/web3.js";
import { useWallet } from "../lib/wallet.tsx";
import { api, errorText, type HistoryEvent, type TokenBalance } from "../lib/api.ts";
import { usd, fromBase, toBase, short, explorer, isAddress, sol, SOL_MINT } from "../lib/format.ts";
import { go } from "../lib/router.ts";
import { Badge, Button, Copy, Field, Modal, Notice, Skeleton, TokenIcon, usePoll } from "../ui/kit.tsx";
import { EventRow } from "./History.tsx";
import { useTokens } from "../lib/tokens.ts";

export function Home() {
  const w = useWallet();
  const [modal, setModal] = useState<null | "receive" | "send">(null);
  const [recent, setRecent] = useState<HistoryEvent[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const v = w.vault!;
  usePoll(() => {
    w.reloadBalances().then(() => setErr(null), (e) => setErr(errorText(e)));
    api.history(v.address, { limit: 6 }).then((h) => setRecent(h.items), () => {});
  }, 15_000, [v.address]);
  const b = w.balances;
  const tokens = useTokens((recent ?? []).map((e) => e.mint));

  return (
    <div className="page">
      <section className="card hero">
        <div className="hero-top">
          <div>
            <div className="label">Total balance</div>
            <div className="big">{b ? usd(b.totalUsd) : <Skeleton w={180} h={44} />}</div>
          </div>
          <Badge tone="accent">secured by SHRINCS</Badge>
        </div>
        <div className="addr">
          <span className="mono" title={v.address}>{short(v.address, 6)}</span>
          <Copy text={v.address} />
          <a className="btn btn-quiet sm" href={explorer(w.cfg.network, "account", v.address)} target="_blank" rel="noopener noreferrer">Solscan</a>
        </div>
        <div className="actions">
          <Button onClick={() => setModal("receive")}>Receive</Button>
          <Button kind="ghost" onClick={() => setModal("send")} disabled={!b}>Send / Withdraw</Button>
          <Button kind="ghost" onClick={() => go("/terminal")}>Swap &amp; trade</Button>
          <Button kind="ghost" onClick={() => go("/keys")}>Session keys</Button>
        </div>
        {b && b.vault.statefulLeft < 50 && <Notice kind="warn">{b.vault.statefulLeft} compact signatures left. After that signing still works with larger (stateless) SHRINCS signatures.</Notice>}
      </section>
      {err && <Notice kind="error">{err}</Notice>}

      <div className="cols">
        <section className="card">
          <h3>Assets</h3>
          <ul className="assets">
            {!b ? [0, 1, 2].map((i) => <li key={i}><Skeleton h={36} /></li>) : (
              <>
                <li>
                  <TokenIcon src="/sol.svg" symbol="SOL" />
                  <div className="grow"><b>SOL</b><span className="muted small">Solana</span></div>
                  <div className="num"><b>{sol(b.sol.lamports)}</b><span className="muted small">{usd(b.sol.usd)}</span></div>
                </li>
                {b.tokens.map((t) => (
                  <li key={t.mint}>
                    <TokenIcon src={t.icon} symbol={t.symbol} />
                    <div className="grow"><b>{t.symbol ?? short(t.mint)}</b><span className="muted small">{t.name ?? "Unknown token"}</span></div>
                    <div className="num"><b>{fromBase(t.amount, t.decimals)}</b><span className="muted small">{usd(t.usd)}</span></div>
                  </li>
                ))}
                {b.tokens.length === 0 && Number(b.sol.lamports) === 0 && <li className="empty">Empty. Use Receive to deposit SOL or any SPL token from any wallet or exchange.</li>}
              </>
            )}
          </ul>
        </section>
        <section className="card">
          <div className="row between"><h3>Recent activity</h3><button className="link" onClick={() => go("/history")}>All history</button></div>
          {!recent ? <Skeleton h={120} /> : recent.length === 0 ? <p className="muted">No activity yet.</p> : (
            <ul className="events">{recent.map((e) => <EventRow key={e.id} e={e} tokens={tokens} network={w.cfg.network} />)}</ul>
          )}
        </section>
      </div>

      <section className="card tier-mini">
        <div><div className="label">Tier</div><b>{w.me.tier.tier.name}</b> · {w.me.tier.tier.maxSessionKeys} session key{w.me.tier.tier.maxSessionKeys === 1 ? "" : "s"} · {(w.me.tier.tier.feeBps / 100).toFixed(2)}% fee per trade</div>
        <button className="link" onClick={() => go("/tier")}>{w.cfg.beta ? "Details" : "Upgrade"}</button>
      </section>

      {modal === "receive" && <Receive onClose={() => setModal(null)} />}
      {modal === "send" && b && <Send onClose={() => setModal(null)} />}
    </div>
  );
}

function Receive({ onClose }: { onClose(): void }) {
  const w = useWallet();
  const a = w.vault!.address;
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => { QRCode.toDataURL(a, { margin: 1, width: 240, color: { dark: "#000004", light: "#F6F4FF" } }).then(setQr); }, [a]);
  return (
    <Modal title="Receive" onClose={onClose}>
      <div className="receive">
        {qr ? <img src={qr} width={240} height={240} alt="QR code of your Enshrinc wallet address" /> : <Skeleton w={240} h={240} />}
        <p className="mono wrap">{a}</p>
        <div className="row center"><Copy text={a} label="Copy address" /><a className="btn btn-quiet sm" href={explorer(w.cfg.network, "account", a)} target="_blank" rel="noopener noreferrer">Solscan</a></div>
        <p className="muted small">Send SOL or any SPL token (USDC, memecoins…) to this address from any wallet or exchange. It shows up here automatically. {w.cfg.network !== "mainnet-beta" && <b>Network: {w.cfg.network}.</b>}</p>
      </div>
    </Modal>
  );
}

function Send({ onClose }: { onClose(): void }) {
  const w = useWallet();
  const b = w.balances!;
  const assets: (TokenBalance | { mint: string; symbol: string; decimals: number; amount: string })[] = [
    { mint: SOL_MINT, symbol: "SOL", decimals: 9, amount: b.vault.spendableLamports }, ...b.tokens,
  ];
  const [mint, setMint] = useState(SOL_MINT);
  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const a = assets.find((x) => x.mint === mint)!;
  let err: string | null = null;
  let base: bigint | null = null;
  if (to && !isAddress(to.trim())) err = "Not a valid Solana address";
  else if (to.trim() === w.vault!.address) err = "That is this wallet's own address";
  if (amt) {
    try { base = toBase(amt, a.decimals); if (base <= 0n) err = "Amount must be above 0"; else if (base > BigInt(a.amount)) err = `More than available (${fromBase(a.amount, a.decimals)} ${a.symbol ?? ""})`; }
    catch (x) { err = (x as Error).message; }
  }
  const ready = !err && base !== null && base > 0n && isAddress(to.trim());
  const submit = async () => {
    const dest = new PublicKey(to.trim()).toBase58();
    const action = mint === SOL_MINT
      ? { kind: "withdraw_sol" as const, to: dest, amount: base!.toString() }
      : { kind: "withdraw_spl" as const, mint, to: dest, amount: base!.toString() };
    onClose();
    await w.sign({
      title: "Send", action, done: "Sent.",
      summary: <dl className="kv"><dt>Amount</dt><dd>{fromBase(base!, a.decimals)} {a.symbol ?? short(mint)}</dd><dt>To</dt><dd className="mono wrap">{dest}</dd><dt>Signed by</dt><dd>SHRINCS key on this device</dd></dl>,
    });
  };
  return (
    <Modal title="Send / Withdraw" onClose={onClose}>
      <Field label="Token">
        <select value={mint} onChange={(e) => { setMint(e.target.value); setAmt(""); }}>
          {assets.map((x) => <option key={x.mint} value={x.mint}>{x.symbol ?? short(x.mint)} — {fromBase(x.amount, x.decimals)} available</option>)}
        </select>
      </Field>
      <Field label="Recipient address"><input value={to} onChange={(e) => setTo(e.target.value)} placeholder="Solana address" autoComplete="off" spellCheck={false} /></Field>
      <Field label="Amount" hint={mint === SOL_MINT ? `Available ${sol(a.amount, 6)} SOL (the wallet keeps its rent reserve)` : undefined}>
        <div className="input-row">
          <input inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} placeholder="0.0" />
          <button type="button" className="btn btn-quiet sm" onClick={() => setAmt(fromBase(a.amount, a.decimals, a.decimals).replace(/,/g, ""))}>Max</button>
        </div>
      </Field>
      {err && <Notice kind="error">{err}</Notice>}
      <p className="muted small">Signed with your SHRINCS key in this browser. Network fees are paid by Enshrinc.</p>
      <div className="row end"><Button kind="ghost" onClick={onClose}>Cancel</Button><Button disabled={!ready} onClick={submit}>Review &amp; sign</Button></div>
    </Modal>
  );
}
