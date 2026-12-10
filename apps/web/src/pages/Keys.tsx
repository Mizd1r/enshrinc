import { useCallback, useEffect, useState } from "react";
import { useWallet } from "../lib/wallet.tsx";
import { api, errorText, type RulesJson, type Session } from "../lib/api.ts";
import { sessionKeys } from "../lib/sessions.ts";
import type { SessionRecord } from "../lib/store.ts";
import { checkGuardianRevoke } from "../lib/txcheck.ts";
import { unsignedTx } from "../lib/actions.ts";
import { b64 } from "../lib/keystore.ts";
import { explorer, fromBase, isAddress, short, sol, toBase, until, USDC_MINT } from "../lib/format.ts";
import { useTokens } from "../lib/tokens.ts";
import { Badge, Button, Copy, Field, Modal, Notice, Skeleton } from "../ui/kit.tsx";

export const ROUTE_BITS = { jupiter: 1, pumpfun: 2, pumpswap: 4 } as const;
const routeNames = (r: number) => [r & 2 && "pump.fun curve", r & 4 && "PumpSwap", r & 1 && "Jupiter"].filter(Boolean).join(", ");

interface Draft { label: string; mode: "any" | "allowlist"; mints: string[]; routes: number; slippagePct: string; perTrade: string; daily: string; days: string }
const PRESETS: Record<"safe" | "degen", { title: string; text: string; d: Omit<Draft, "label"> }> = {
  safe: {
    title: "Safe", text: "Only SOL ↔ USDC through Jupiter. A stolen key cannot buy anything else.",
    d: { mode: "allowlist", mints: [USDC_MINT], routes: ROUTE_BITS.jupiter, slippagePct: "1", perTrade: "1", daily: "5", days: "30" },
  },
  degen: {
    title: "Degen", text: "Any pump.fun token, small per-trade limit. Worst case if the key leaks: the daily limit.",
    d: { mode: "any", mints: [], routes: 7, slippagePct: "15", perTrade: "0.5", daily: "2", days: "7" },
  },
};

export function useSessions() {
  const w = useWallet();
  const v = w.vault!.address;
  const [items, setItems] = useState<Session[] | null>(null);
  const [local, setLocal] = useState<SessionRecord[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      const [r, l] = await Promise.all([api.sessions(v), sessionKeys.list(v)]);
      setItems(r.items); setLocal(l); setErr(null);
    } catch (e) { setErr(errorText(e)); }
  }, [v]);
  useEffect(() => { void reload(); }, [reload]);
  return { items, local, err, reload };
}

export function Keys() {
  const w = useWallet();
  const { items, local, err, reload } = useSessions();
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [show, setShow] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string; sig?: string } | null>(null);
  const tokens = useTokens((items ?? []).flatMap((s) => s.rules.mints));
  const active = (items ?? []).filter((s) => !s.expired).length;
  const max = w.me.tier.tier.maxSessionKeys;

  const revokeShrincs = async (s: Session) => {
    const sig = await w.sign({ title: "Revoke session key", action: { kind: "revoke_session", key: s.key }, done: "Key revoked.", summary: <p>Key <span className="mono">{short(s.key, 6)}</span> stops working immediately. Its rent goes back to the relayer.</p> });
    if (sig) { await sessionKeys.forget(s.key); await reload(); }
  };
  const revokePrivy = async (s: Session) => {
    if (!w.guardian) { setMsg({ kind: "error", text: "Privy wallet not connected yet." }); return; }
    setBusy(s.key); setMsg(null);
    try {
      const { tx } = await api.revokeGuardian(w.vault!.address, s.key);
      const bytes = checkGuardianRevoke(tx.message, { relayer: w.cfg.relayer, guardian: w.guardian.address, programId: w.cfg.programId });
      const signed = await w.guardian.signTransaction(unsignedTx(bytes));
      const r = await api.submit(tx.id, { signedTx: b64(signed) });
      await sessionKeys.forget(s.key);
      setMsg({ kind: "ok", text: "Key revoked with your Privy wallet.", sig: r.signature });
      await reload();
    } catch (e) { setMsg({ kind: "error", text: errorText(e) }); } finally { setBusy(null); }
  };

  return (
    <div className="page">
      <div className="row between wrap">
        <h1>Session keys</h1>
        <div className="row">
          <Button kind="ghost" onClick={() => setImporting(true)}>Import key</Button>
          <Button onClick={() => setCreating(true)} disabled={active >= max}>New key</Button>
        </div>
      </div>
      <p className="muted">A session key trades inside your wallet under the rules you sign with SHRINCS. It holds 0 SOL, the relayer pays network fees, and it can never withdraw, create keys or change rules. Your tier allows {max} active key{max === 1 ? "" : "s"} ({active} in use).</p>
      {err && <Notice kind="error">{err}</Notice>}
      {msg && <Notice kind={msg.kind}>{msg.text} {msg.sig && <a href={explorer(w.cfg.network, "tx", msg.sig)} target="_blank" rel="noopener noreferrer">View transaction</a>}</Notice>}
      {!items ? <Skeleton h={160} /> : items.length === 0 ? (
        <section className="card empty"><p>No session keys yet. Create one to trade in the terminal without your SHRINCS key.</p><Button onClick={() => setCreating(true)}>Create a key</Button></section>
      ) : (
        <div className="keys">
          {items.map((s) => {
            const loc = local.find((l) => l.pubkey === s.key);
            const daily = BigInt(s.rules.dailyLamports), left = BigInt(s.dailyLeftLamports);
            const usedPct = daily > 0n ? Number(((daily - left) * 100n) / daily) : 0;
            return (
              <section className="card key" key={s.key}>
                <div className="row between">
                  <div><b>{loc?.label ?? "Session key"}</b> <span className="mono muted">{short(s.key, 5)}</span></div>
                  <div className="row">
                    {s.expired ? <Badge tone="bad">expired</Badge> : <Badge tone="ok">{until(s.rules.expiresAt)}</Badge>}
                    {!loc && <Badge tone="warn">not on this device</Badge>}
                  </div>
                </div>
                <dl className="kv">
                  <dt>Tokens</dt><dd>{s.rules.mode === "any" ? "Any token" : s.rules.mints.map((m) => tokens[m]?.symbol ?? short(m)).join(", ") || "None"}</dd>
                  <dt>Routes</dt><dd>{routeNames(s.rules.routes)}</dd>
                  <dt>Per trade</dt><dd>{sol(s.rules.perTradeLamports)} SOL</dd>
                  <dt>Daily limit</dt><dd>{sol(s.rules.dailyLamports)} SOL · <b>{sol(s.dailyLeftLamports)} left today</b></dd>
                  <dt>Max slippage</dt><dd>{(s.rules.maxSlippageBps / 100).toFixed(2)}%</dd>
                  <dt>Used</dt><dd>{s.trades} trades · {sol(s.volumeLamports)} SOL volume</dd>
                </dl>
                <div className="meter" aria-label={`${usedPct}% of today's limit used`}><span style={{ width: `${usedPct}%` }} /></div>
                <div className="row wrap">
                  <Button kind="danger" onClick={() => void revokeShrincs(s)}>Revoke</Button>
                  <Button kind="ghost" busy={busy === s.key} onClick={() => void revokePrivy(s)}>Quick revoke (Privy)</Button>
                  {loc && <Button kind="quiet" onClick={() => setShow(s.key)}>Show / copy key</Button>}
                </div>
              </section>
            );
          })}
        </div>
      )}
      {creating && <CreateKey onClose={() => setCreating(false)} onDone={reload} />}
      {importing && <ImportKey onClose={() => setImporting(false)} onDone={reload} />}
      {show && <ShowKey pubkey={show} onClose={() => setShow(null)} />}
    </div>
  );
}

function CreateKey({ onClose, onDone }: { onClose(): void; onDone(): void }) {
  const w = useWallet();
  const allowedRoutes = (w.cfg.routes.jupiter ? 1 : 0) | (w.cfg.routes.pumpfun ? 2 : 0) | (w.cfg.routes.pumpswap ? 4 : 0);
  const [preset, setPreset] = useState<"safe" | "degen" | "custom">("safe");
  const [d, setD] = useState<Draft>({ label: "Safe", ...PRESETS.safe.d });
  const [mintInput, setMintInput] = useState("");
  const tokens = useTokens(d.mints);
  const pick = (p: "safe" | "degen") => { setPreset(p); setD({ label: PRESETS[p].title, ...PRESETS[p].d }); };
  const set = (patch: Partial<Draft>) => { setPreset("custom"); setD((x) => ({ ...x, ...patch })); };

  let err: string | null = null;
  let rules: RulesJson | null = null;
  try {
    const per = toBase(d.perTrade, 9), day = toBase(d.daily, 9);
    const slip = Math.round(Number(d.slippagePct) * 100);
    const days = Number(d.days);
    if (per <= 0n || day <= 0n) throw new Error("Limits must be above 0");
    if (per > day) throw new Error("Per-trade limit cannot be above the daily limit");
    if (!(slip >= 1 && slip <= 5000)) throw new Error("Slippage must be between 0.01% and 50%");
    if (!(days > 0 && days <= 365)) throw new Error("Lifetime must be 1 to 365 days");
    if (d.mode === "allowlist" && d.mints.length === 0) throw new Error("Add at least one token, or allow any token");
    const routes = d.routes & allowedRoutes;
    if (!routes) throw new Error("Pick at least one route that is enabled");
    rules = { mode: d.mode, routes, maxSlippageBps: slip, perTradeLamports: per.toString(), dailyLamports: day.toString(), expiresAt: Math.floor(Date.now() / 1000 + days * 86400), mints: d.mode === "any" ? [] : d.mints };
  } catch (e) { err = (e as Error).message; }

  const create = async () => {
    const r = rules!;
    const pub = await sessionKeys.create(w.vault!.address, d.label.trim() || "Session key");
    onClose();
    const sig = await w.sign({
      title: "Create session key", action: { kind: "create_session", key: pub, rules: r }, done: "Key created. You can trade with it in the terminal.",
      summary: <dl className="kv">
        <dt>Key</dt><dd className="mono">{short(pub, 6)}</dd>
        <dt>Tokens</dt><dd>{r.mode === "any" ? "Any token" : r.mints.map((m) => tokens[m]?.symbol ?? short(m)).join(", ")}</dd>
        <dt>Limits</dt><dd>{sol(r.perTradeLamports)} SOL per trade · {sol(r.dailyLamports)} SOL per day</dd>
        <dt>Slippage</dt><dd>up to {(r.maxSlippageBps / 100).toFixed(2)}%</dd>
        <dt>Expires</dt><dd>{new Date(r.expiresAt * 1000).toLocaleString()}</dd>
      </dl>,
    });
    if (!sig) await sessionKeys.forget(pub); // never registered: drop the local copy
    onDone();
  };

  return (
    <Modal title="New session key" onClose={onClose} wide>
      <div className="presets">
        {(["safe", "degen"] as const).map((p) => (
          <button key={p} className={`preset ${preset === p ? "on" : ""}`} onClick={() => pick(p)}>
            <b>{PRESETS[p].title}</b><span>{PRESETS[p].text}</span>
          </button>
        ))}
      </div>
      <div className="grid2">
        <Field label="Name"><input value={d.label} maxLength={32} onChange={(e) => setD((x) => ({ ...x, label: e.target.value }))} /></Field>
        <Field label="Lifetime (days)"><input inputMode="numeric" value={d.days} onChange={(e) => set({ days: e.target.value })} /></Field>
        <Field label="Per-trade limit (SOL)"><input inputMode="decimal" value={d.perTrade} onChange={(e) => set({ perTrade: e.target.value })} /></Field>
        <Field label="Daily limit (SOL)"><input inputMode="decimal" value={d.daily} onChange={(e) => set({ daily: e.target.value })} /></Field>
        <Field label="Max slippage (%)"><input inputMode="decimal" value={d.slippagePct} onChange={(e) => set({ slippagePct: e.target.value })} /></Field>
        <Field label="Tokens">
          <select value={d.mode} onChange={(e) => set({ mode: e.target.value as Draft["mode"] })}>
            <option value="allowlist">Only listed tokens</option>
            <option value="any">Any token</option>
          </select>
        </Field>
      </div>
      {d.mode === "allowlist" && (
        <Field label="Allowed tokens (max 8)" hint="Paste a token mint address and press Add.">
          <div className="chips">{d.mints.map((m) => <span className="chip" key={m}>{tokens[m]?.symbol ?? short(m)}<button aria-label="Remove" onClick={() => set({ mints: d.mints.filter((x) => x !== m) })}>×</button></span>)}</div>
          <div className="input-row">
            <input value={mintInput} onChange={(e) => setMintInput(e.target.value)} placeholder="Mint address" spellCheck={false} />
            <button type="button" className="btn btn-quiet sm" disabled={!isAddress(mintInput.trim()) || d.mints.length >= 8 || d.mints.includes(mintInput.trim())} onClick={() => { set({ mints: [...d.mints, mintInput.trim()] }); setMintInput(""); }}>Add</button>
          </div>
        </Field>
      )}
      <fieldset className="routes">
        <legend>Routes</legend>
        {([["pumpfun", "pump.fun curve"], ["pumpswap", "PumpSwap"], ["jupiter", "Jupiter"]] as const).map(([k, l]) => (
          <label key={k} className={`check ${w.cfg.routes[k] ? "" : "off"}`}>
            <input type="checkbox" disabled={!w.cfg.routes[k]} checked={!!(d.routes & ROUTE_BITS[k]) && w.cfg.routes[k]} onChange={(e) => set({ routes: e.target.checked ? d.routes | ROUTE_BITS[k] : d.routes & ~ROUTE_BITS[k] })} />
            {l}{!w.cfg.routes[k] && <span className="muted small"> (not live yet)</span>}
          </label>
        ))}
      </fieldset>
      {d.mode === "any" && <Notice kind="warn">With “any token”, a thief holding this key could buy a worthless token at a bad price. The on-chain limits cap that: at most <b>{d.daily || "?"} SOL per day</b>. Only listed tokens closes this risk completely.</Notice>}
      {err && <Notice kind="error">{err}</Notice>}
      <div className="row end"><Button kind="ghost" onClick={onClose}>Cancel</Button><Button disabled={!rules} onClick={() => void create()}>Review &amp; sign</Button></div>
    </Modal>
  );
}

function ImportKey({ onClose, onDone }: { onClose(): void; onDone(): void }) {
  const w = useWallet();
  const [s, setS] = useState("");
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal title="Import a session key" onClose={onClose}>
      <p className="muted">Paste a session key exported from another device. It only works if it is registered on this wallet.</p>
      <Field label="Key (base58)"><input type="password" autoComplete="off" value={s} onChange={(e) => setS(e.target.value)} /></Field>
      {err && <Notice kind="error">{err}</Notice>}
      <div className="row end"><Button onClick={async () => {
        try { await sessionKeys.import(w.vault!.address, s); onDone(); onClose(); } catch (e) { setErr(errorText(e)); }
      }} disabled={!s}>Import</Button></div>
    </Modal>
  );
}

function ShowKey({ pubkey, onClose }: { pubkey: string; onClose(): void }) {
  const w = useWallet();
  const [k, setK] = useState<string | null>(null);
  return (
    <Modal title="Session key" onClose={onClose}>
      <Notice kind="warn">Anyone with this key can trade inside your wallet within its rules until you revoke it. It cannot withdraw.</Notice>
      <p className="muted small">Public key <span className="mono">{pubkey}</span></p>
      {k ? (
        <><p className="mono wrap secret">{k}</p><div className="row end"><Copy text={k} label="Copy key" /></div></>
      ) : (
        <div className="row end"><Button kind="ghost" onClick={async () => setK(await sessionKeys.export(pubkey, w.vault!.address))}>Reveal key</Button></div>
      )}
    </Modal>
  );
}

export const fmtSol = (l: string | bigint) => fromBase(l, 9, 4);
