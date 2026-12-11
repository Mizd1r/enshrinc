// Enshrinc Launch (hidden update): launch a pump.fun coin whose creator is this wallet, with
// rules the dev can only tighten; collect creator fees; tighten rules of launched coins.
import { useCallback, useEffect, useMemo, useState } from "react";
import { Keypair, VersionedMessage, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { api, errorText, type MyLaunch } from "../lib/api.ts";
import { useWallet } from "../lib/wallet.tsx";
import { useSessions } from "./Keys.tsx";
import { sessionKeys } from "../lib/sessions.ts";
import { checkLaunch, checkLaunchTighten } from "../lib/txcheck.ts";
import { unsignedTx } from "../lib/actions.ts";
import { b64 } from "../lib/keystore.ts";
import { go } from "../lib/router.ts";
import { explorer, sol, toBase, short } from "../lib/format.ts";
import { Badge, Button, Field, Notice, Skeleton, TokenIcon } from "../ui/kit.tsx";

const LIMITS: [number, string][] = [[0, "No selling at all"], [10, "0.1% of supply / day"], [25, "0.25% / day"], [50, "0.5% / day"], [100, "1% / day"], [200, "2% / day"], [500, "5% / day"], [10_000, "No limit"]];
const ROUTE_PUMP = 2;

export function Launch() {
  const w = useWallet();
  const [mine, setMine] = useState<{ claimableLamports: string; items: MyLaunch[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const reload = useCallback(() => api.myLaunches(w.vault!.address).then(setMine, (e) => setErr(errorText(e))), [w.vault]);
  useEffect(() => { void reload(); }, [reload]);
  return (
    <div className="page">
      <h1>Launch</h1>
      <p className="lead">Launch a coin on pump.fun from this wallet. The wallet is the coin's creator from the first block, and the rules you set here live on chain: they can be tightened, never loosened.</p>
      {err && <Notice kind="error">{err}</Notice>}
      <MyCoins mine={mine} reload={reload} />
      <LaunchForm onLaunched={reload} />
    </div>
  );
}

function MyCoins({ mine, reload }: { mine: { claimableLamports: string; items: MyLaunch[] } | null; reload(): void }) {
  const w = useWallet();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string; sig?: string } | null>(null);
  const [edit, setEdit] = useState<string | null>(null);
  if (!mine) return <section className="card"><Skeleton h={60} /></section>;
  if (mine.items.length === 0) return null;
  const claim = async () => {
    setBusy(true); setMsg(null);
    try { const r = await api.launchClaim(w.vault!.address); setMsg({ kind: "ok", text: `Collected ${sol(r.lamports)} SOL of creator fees into this wallet.`, sig: r.signature }); reload(); void w.reloadBalances(); }
    catch (e) { setMsg({ kind: "error", text: errorText(e) }); } finally { setBusy(false); }
  };
  return (
    <section className="card">
      <div className="row between wrap">
        <h3>Your coins</h3>
        <div className="row"><span className="muted small">Creator fees waiting: <b>{sol(mine.claimableLamports)} SOL</b></span><Button kind="ghost" busy={busy} disabled={BigInt(mine.claimableLamports) <= 0n} onClick={() => void claim()}>Collect fees</Button></div>
      </div>
      {msg && <Notice kind={msg.kind}>{msg.text} {msg.sig && <a href={explorer(w.cfg.network, "tx", msg.sig)} target="_blank" rel="noopener noreferrer">View transaction</a>}</Notice>}
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Coin</th><th>Daily sell limit</th><th>Withdrawals</th><th /></tr></thead>
          <tbody>
            {mine.items.map((c) => (
              <tr key={c.mint}>
                <td><span className="row"><TokenIcon src={c.image} symbol={c.symbol} size={24} /><b>{c.name}</b><span className="muted">${c.symbol}</span></span></td>
                <td>{c.rules ? `${c.rules.sellBps / 100}% of supply` : "—"}</td>
                <td>{c.rules?.noWithdraw ? <Badge tone="ok">locked</Badge> : <Badge>allowed</Badge>}</td>
                <td className="r"><span className="row"><a href={`/c/${c.mint}`} target="_blank" rel="noopener noreferrer">Public page</a><Button kind="quiet" onClick={() => setEdit(edit === c.mint ? null : c.mint)}>Tighten</Button></span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && mine.items.find((c) => c.mint === edit)?.rules && <Tighten coin={mine.items.find((c) => c.mint === edit)!} onDone={() => { setEdit(null); reload(); }} />}
    </section>
  );
}

function Tighten({ coin, onDone }: { coin: MyLaunch; onDone(): void }) {
  const w = useWallet();
  const r = coin.rules!;
  const [bps, setBps] = useState(r.sellBps);
  const [lock, setLock] = useState(r.noWithdraw);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    if (!w.guardian) { setErr("Your Privy wallet is not connected yet."); return; }
    setBusy(true); setErr(null);
    try {
      const { tx } = await api.launchTighten({ vault: w.vault!.address, mint: coin.mint, sellBps: bps, noWithdraw: lock });
      const bytes = checkLaunchTighten(tx.message, { relayer: w.cfg.relayer, guardian: w.guardian.address, programId: w.cfg.programId, sellBps: bps, noWithdraw: lock });
      const signed = await w.guardian.signTransaction(unsignedTx(bytes));
      await api.submit(tx.id, { signedTx: b64(signed) });
      onDone();
    } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  const same = bps === r.sellBps && lock === r.noWithdraw;
  return (
    <div className="card inset">
      <h4>Tighten ${coin.symbol}</h4>
      <Field label="Daily sell limit" hint="Only lower than now">
        <select value={bps} onChange={(e) => setBps(Number(e.target.value))}>{LIMITS.filter(([v]) => v <= r.sellBps).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      </Field>
      <label className="check"><input type="checkbox" checked={lock} disabled={r.noWithdraw} onChange={(e) => setLock(e.target.checked)} /> Lock withdrawals of this coin</label>
      <Notice kind="warn">This is permanent: nobody can undo it, including you.</Notice>
      {err && <Notice kind="error">{err}</Notice>}
      <Button busy={busy} disabled={same} onClick={() => void save()}>Sign with Privy wallet</Button>
    </div>
  );
}

function LaunchForm({ onLaunched }: { onLaunched(): void }) {
  const w = useWallet();
  const { items, local } = useSessions();
  const usable = useMemo(() => (items ?? []).filter((s) => !s.expired && local.some((l) => l.pubkey === s.key) && (s.rules.routes & ROUTE_PUMP) && s.rules.mode === "any"), [items, local]);
  const [keyId, setKeyId] = useState("");
  const key = usable.find((s) => s.key === keyId) ?? usable[0] ?? null;
  const [f, setF] = useState({ name: "", symbol: "", description: "", website: "", twitter: "", telegram: "", buy: "0.1" });
  const [image, setImage] = useState<string | null>(null);
  const [bps, setBps] = useState(100);
  const [lock, setLock] = useState(true);
  const [step, setStep] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  const pickImage = (file: File | undefined) => {
    setErr(null);
    if (!file) return;
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) { setErr("Image: png, jpeg, webp or gif"); return; }
    if (file.size > 1_000_000) { setErr("Image: up to 1 MB"); return; }
    const r = new FileReader();
    r.onload = () => setImage(String(r.result));
    r.readAsDataURL(file);
  };
  let buy: bigint | null = null, inputErr: string | null = null;
  try { buy = toBase(f.buy || "0", 9); } catch (e) { inputErr = (e as Error).message; }
  if (!inputErr && buy !== null && key && buy > BigInt(key.rules.perTradeLamports)) inputErr = `First buy is above this key's per-trade limit (${sol(key.rules.perTradeLamports)} SOL)`;
  const nameErr = f.name && new TextEncoder().encode(f.name).length > 32 ? "Name: up to 32 bytes" : null;
  const symErr = f.symbol && !/^[A-Za-z0-9$._-]{1,10}$/.test(f.symbol) ? "Ticker: up to 10 letters / digits" : null;
  const ready = key && f.name.trim() && f.symbol && image && !nameErr && !symErr && !inputErr && buy !== null;

  const launch = async () => {
    if (!ready || !key || buy === null) return;
    setErr(null);
    try {
      setStep("Uploading the coin's image and details…");
      const meta = await api.launchMeta({ name: f.name.trim(), symbol: f.symbol, description: f.description || undefined, website: f.website || undefined, twitter: f.twitter || undefined, telegram: f.telegram || undefined, image: image! });
      setStep("Preparing the launch…");
      const mintKp = Keypair.generate();
      const slippageBps = Math.min(500, key.rules.maxSlippageBps);
      const r = await api.launchQuote({ vault: w.vault!.address, sessionKey: key.key, mint: mintKp.publicKey.toBase58(), name: f.name.trim(), symbol: f.symbol, uri: meta.uri, buyLamports: buy.toString(), sellBps: bps, noWithdraw: lock, slippageBps });
      const bytes = checkLaunch(r.tx.message, {
        relayer: w.cfg.relayer, sessionKey: key.key, mint: mintKp.publicKey.toBase58(), programId: w.cfg.programId, vault: w.vault!.address,
        name: f.name.trim(), symbol: f.symbol, uri: meta.uri, sellBps: bps, noWithdraw: lock, buyLamports: buy, minOut: BigInt(r.quote.minOut), maxFeeBps: w.me.tier.tier.feeBps,
      });
      setStep("Signing and sending…");
      const sk = await sessionKeys.get(key.key, w.vault!.address);
      if (!sk) throw new Error("This session key is not on this device");
      const tx = new VersionedTransaction(VersionedMessage.deserialize(bytes));
      tx.sign([mintKp]);
      const mintSig = tx.signatures[tx.message.staticAccountKeys.findIndex((k) => k.equals(mintKp.publicKey))];
      await api.submit(r.tx.id, { signatures: { [key.key]: bs58.encode(sk.sign(bytes)), [mintKp.publicKey.toBase58()]: bs58.encode(mintSig) } });
      setStep(null);
      onLaunched();
      void w.reloadBalances();
      location.assign(`/c/${mintKp.publicKey.toBase58()}`);
    } catch (e) { setStep(null); setErr(errorText(e)); }
  };

  return (
    <section className="card">
      <h3>Launch a coin</h3>
      {items && usable.length === 0 ? (
        <>
          <p className="muted">Launching uses a session key that may trade any token on pump.fun (the coin is new, so it can't be on an allow-list). The key pays the creation cost and your first buy from this wallet, within its limits.</p>
          <Button onClick={() => go("/keys")}>Create a session key</Button>
        </>
      ) : (
        <div className="grid2">
          <div>
            <Field label="Name"><input value={f.name} onChange={set("name")} maxLength={32} placeholder="My coin" /></Field>
            {nameErr && <Notice kind="error">{nameErr}</Notice>}
            <Field label="Ticker"><input value={f.symbol} onChange={set("symbol")} maxLength={10} placeholder="COIN" /></Field>
            {symErr && <Notice kind="error">{symErr}</Notice>}
            <Field label="Description (optional)"><textarea value={f.description} onChange={set("description")} maxLength={500} rows={3} /></Field>
            <Field label="Image" hint="png, jpeg, webp or gif, up to 1 MB">
              <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={(e) => pickImage(e.target.files?.[0])} />
            </Field>
            {image && <img src={image} alt="Coin image preview" width={96} height={96} className="coin-preview" />}
            <Field label="Website (optional)"><input value={f.website} onChange={set("website")} placeholder="https://" /></Field>
            <Field label="X (optional)"><input value={f.twitter} onChange={set("twitter")} placeholder="https://x.com/…" /></Field>
            <Field label="Telegram (optional)"><input value={f.telegram} onChange={set("telegram")} placeholder="https://t.me/…" /></Field>
          </div>
          <div>
            <Field label="Session key">
              <select value={key?.key ?? ""} onChange={(e) => setKeyId(e.target.value)}>
                {usable.map((s) => <option key={s.key} value={s.key}>{local.find((l) => l.pubkey === s.key)?.label ?? "Key"} · {short(s.key)} · {sol(s.dailyLeftLamports, 2)} SOL left today</option>)}
              </select>
            </Field>
            <Field label="Your first buy (SOL)" hint={`In the same transaction as the launch. Wallet: ${w.balances ? sol(w.balances.vault.spendableLamports) : "…"} SOL`}>
              <input inputMode="decimal" value={f.buy} onChange={set("buy")} />
            </Field>
            {inputErr && <Notice kind="error">{inputErr}</Notice>}
            <h4>Your rules</h4>
            <Field label="Daily sell limit" hint="Sells from this wallet (and withdrawals, if allowed) count toward it">
              <select value={bps} onChange={(e) => setBps(Number(e.target.value))}>{LIMITS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            </Field>
            <label className="check"><input type="checkbox" checked={lock} onChange={(e) => setLock(e.target.checked)} /> Lock withdrawals of this coin (it can only be sold here, within the limit)</label>
            <Notice kind="info">
              After launch these rules can be made stricter, never looser: not by you, not by Enshrinc. Your public coin page shows them with every sell, so you can share it on X.
              The creation costs about 0.004 SOL; creator fees collect into this wallet, and {""}a share of them buys back and burns $ENSHRINC.
            </Notice>
            {err && <Notice kind="error">{err}</Notice>}
            {step && <Notice kind="info"><span className="spin" /> {step}</Notice>}
            <Button className="wide" busy={!!step} disabled={!ready || w.cfg.pause.trading} onClick={() => void launch()}>Launch on pump.fun</Button>
          </div>
        </div>
      )}
    </section>
  );
}
