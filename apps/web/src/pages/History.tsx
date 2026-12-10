import { useEffect, useState } from "react";
import { useWallet } from "../lib/wallet.tsx";
import { api, errorText, type HistoryEvent, type TokenInfo } from "../lib/api.ts";
import { ago, explorer, fromBase, short, sol } from "../lib/format.ts";
import { useTokens } from "../lib/tokens.ts";
import { Button, Notice, Skeleton, usePoll } from "../ui/kit.tsx";

const KINDS: [string, string][] = [["", "All"], ["deposit", "Deposits"], ["withdraw", "Withdrawals"], ["swap", "Trades"], ["session_create", "Keys"], ["rejected", "Rejected"]];

const TITLE: Record<string, string> = {
  deposit: "Deposit", withdraw: "Withdrawal", swap: "Trade", session_create: "Session key created", session_update: "Session key changed",
  session_revoke: "Session key revoked", vault_create: "Wallet created", rejected: "Rejected transaction",
};

export function EventRow({ e, tokens, network }: { e: HistoryEvent; tokens: Record<string, TokenInfo>; network: string }) {
  const t = e.mint ? tokens[e.mint] : undefined;
  const sym = t?.symbol ?? (e.mint ? short(e.mint) : "SOL");
  const tokAmt = e.amount && e.mint ? `${fromBase(e.amount, t?.decimals ?? 0)} ${sym}` : null;
  let detail = "";
  if (e.kind === "swap") detail = e.side === "buy" ? `Bought ${tokAmt ?? sym} for ${sol(e.solAmount ?? 0)} SOL` : `Sold ${tokAmt ?? sym} for ${sol(e.solAmount ?? 0)} SOL`;
  else if (e.kind === "deposit" || e.kind === "withdraw") detail = e.mint ? tokAmt ?? "" : `${sol(e.solAmount ?? e.amount ?? 0)} SOL`;
  if (e.counterparty && (e.kind === "withdraw" || e.kind === "deposit")) detail += `${e.kind === "withdraw" ? " to " : " from "}${short(e.counterparty)}`;
  if (e.kind === "swap" && e.fee) detail += ` · fee ${sol(e.fee, 6)} SOL`;
  return (
    <li className={`event ${e.ok ? "" : "bad"}`}>
      <span className={`dot k-${e.kind}`} aria-hidden />
      <div className="grow">
        <b>{TITLE[e.kind] ?? e.kind}</b>{!e.ok && <span className="badge bad">failed</span>}
        <div className="muted small">{detail}{e.sessionKey && <> · key {short(e.sessionKey)}</>}{e.error && <> · {e.error}</>}</div>
      </div>
      <div className="num small">
        <span className="muted">{ago(e.time)}</span>
        {e.signature && <a href={explorer(network, "tx", e.signature)} target="_blank" rel="noopener noreferrer">tx</a>}
      </div>
    </li>
  );
}

export function History() {
  const w = useWallet();
  const v = w.vault!.address;
  const [kind, setKind] = useState("");
  const [key, setKey] = useState("");
  const [items, setItems] = useState<HistoryEvent[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setItems(null); setNext(null); }, [v, kind]);
  // refresh the newest page; older pages loaded with "Load more" stay as they are
  usePoll(() => {
    api.history(v, { limit: 50, kind: kind || undefined }).then((r) => {
      setItems((p) => {
        if (!p || p.length <= 50) { setNext(r.next); return r.items; }
        const top = Math.max(...p.map((e) => e.id));
        return [...r.items.filter((e) => e.id > top), ...p]; // keep pages loaded with "Load more"
      });
      setErr(null);
    }, (e) => setErr(errorText(e)));
  }, 10_000, [v, kind]);
  const more = async () => {
    setBusy(true);
    try { const r = await api.history(v, { limit: 50, kind: kind || undefined, before: next ?? undefined }); setItems((p) => [...(p ?? []), ...r.items]); setNext(r.next); }
    catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  const shown = (items ?? []).filter((e) => !key || e.sessionKey === key);
  const keys = [...new Set((items ?? []).map((e) => e.sessionKey).filter((x): x is string => !!x))];
  const tokens = useTokens(shown.map((e) => e.mint));
  return (
    <div className="page">
      <h1>History</h1>
      <div className="row wrap">
        <div className="tabs" role="tablist">{KINDS.map(([k, l]) => <button key={k} role="tab" aria-selected={kind === k} className={kind === k ? "on" : ""} onClick={() => setKind(k)}>{l}</button>)}</div>
        {keys.length > 0 && (
          <select value={key} onChange={(e) => setKey(e.target.value)} aria-label="Filter by session key">
            <option value="">All keys</option>
            {keys.map((k) => <option key={k} value={k}>Key {short(k)}</option>)}
          </select>
        )}
      </div>
      {err && <Notice kind="error">{err}</Notice>}
      <section className="card">
        {!items ? <Skeleton h={200} /> : shown.length === 0 ? <p className="muted">Nothing here yet.</p> : <ul className="events">{shown.map((e) => <EventRow key={e.id} e={e} tokens={tokens} network={w.cfg.network} />)}</ul>}
        {next !== null && items && <div className="row center"><Button kind="ghost" busy={busy} onClick={more}>Load more</Button></div>}
      </section>
    </div>
  );
}
