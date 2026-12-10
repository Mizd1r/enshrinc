import { useEffect, useMemo, useRef, useState } from "react";
import bs58 from "bs58";
import { useWallet } from "../lib/wallet.tsx";
import { api, errorText, RULE_TEXT, ApiError, type Candle, type Position, type Quote, type Session, type TokenInfo, type TxToSign } from "../lib/api.ts";
import { sessionKeys } from "../lib/sessions.ts";
import { checkSwap } from "../lib/txcheck.ts";
import { explorer, fromBase, isAddress, pct, price, short, sol, toBase, usd, SOL_MINT } from "../lib/format.ts";
import { go } from "../lib/router.ts";
import { Badge, Button, Copy, ExtLink, Field, Notice, Skeleton, TokenIcon, usePoll } from "../ui/kit.tsx";
import { Chart } from "../ui/Chart.tsx";
import { useSessions } from "./Keys.tsx";
import { useTokens } from "../lib/tokens.ts";

const STAGE: Record<string, string> = { bonding_curve: "pump.fun curve", graduated: "Migrated", amm: "AMM", unknown: "Unknown" };
const RANGES = ["1h", "6h", "24h", "7d"] as const;

export function Terminal() {
  const w = useWallet();
  const [mint, setMint] = useState<string | null>(() => new URLSearchParams(location.search).get("mint"));
  const [token, setToken] = useState<TokenInfo | null>(null);
  const [tokErr, setTokErr] = useState<string | null>(null);
  const [positions, setPositions] = useState<Position[] | null>(null);
  const open = (m: string) => { setMint(m); history.replaceState(null, "", `/terminal?mint=${m}`); };

  useEffect(() => {
    if (!mint) return;
    const ac = new AbortController();
    setToken(null); setTokErr(null);
    api.token(mint, ac.signal).then(setToken, (e) => (e as Error).name !== "AbortError" && setTokErr(errorText(e)));
    return () => ac.abort();
  }, [mint]);
  usePoll(() => { api.positions(w.vault!.address).then((r) => setPositions(r.positions), () => {}); }, 20_000, [w.vault!.address]);

  return (
    <div className="page terminal">
      <Search onPick={open} />
      {w.cfg.pause.trading && <Notice kind="warn">Trading is paused by the operator. Withdrawals with your SHRINCS key still work.</Notice>}
      <div className="term-grid">
        <div className="term-main">
          {!mint ? <section className="card empty"><p>Paste a token address (CA) or search by name to open a token.</p></section>
            : tokErr ? <Notice kind="error">{tokErr}</Notice>
            : <TokenCard token={token} mint={mint} />}
        </div>
        <div className="term-side">
          {mint && token ? <TradePanel token={token} onTraded={() => api.positions(w.vault!.address).then((r) => setPositions(r.positions), () => {})} /> : <section className="card trade"><Skeleton h={320} /></section>}
        </div>
      </div>
      <Positions positions={positions} onOpen={open} />
    </div>
  );
}

function Search({ onPick }: { onPick(m: string): void }) {
  const [q, setQ] = useState("");
  const [res, setRes] = useState<TokenInfo[] | null>(null);
  const [openList, setOpenList] = useState(false);
  useEffect(() => {
    const s = q.trim();
    if (!s || isAddress(s)) { setRes(null); return; }
    const ac = new AbortController();
    const t = setTimeout(() => api.search(s, ac.signal).then((r) => { setRes(r.items.slice(0, 8)); setOpenList(true); }, () => {}), 250);
    return () => { clearTimeout(t); ac.abort(); };
  }, [q]);
  const submit = () => { const s = q.trim(); if (isAddress(s)) { onPick(s); setQ(""); } else if (res?.[0]) { onPick(res[0].mint); setQ(""); } };
  return (
    <div className="search">
      <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submit()} onFocus={() => setOpenList(true)} onBlur={() => setTimeout(() => setOpenList(false), 150)}
        placeholder="Paste a contract address (CA) or search a token" aria-label="Token address or search" spellCheck={false} autoComplete="off" />
      <Button onClick={submit} disabled={!q.trim()}>Open</Button>
      {openList && res && res.length > 0 && (
        <ul className="search-list" role="listbox">
          {res.map((t) => (
            <li key={t.mint} role="option" aria-selected="false" onMouseDown={() => { onPick(t.mint); setQ(""); }}>
              <TokenIcon src={t.icon} symbol={t.symbol} size={24} />
              <b>{t.symbol}</b><span className="muted grow">{t.name}</span>
              {t.verified && <Badge tone="ok">verified</Badge>}
              <span className="muted small">{usd(t.mcapUsd, { compact: true })}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TokenCard({ token: t, mint }: { token: TokenInfo | null; mint: string }) {
  const [range, setRange] = useState<(typeof RANGES)[number]>("24h");
  const [candles, setCandles] = useState<Candle[] | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    setCandles(null);
    api.chart(mint, range, ac.signal).then((r) => setCandles(r.candles), () => setCandles([]));
    return () => ac.abort();
  }, [mint, range]);
  return (
    <section className="card token">
      <div className="token-head">
        {t ? <TokenIcon src={t.icon} symbol={t.symbol} size={44} /> : <Skeleton w={44} h={44} />}
        <div className="grow">
          <div className="row"><b className="sym">{t ? t.symbol : <Skeleton w={80} />}</b>{t?.verified && <Badge tone="ok">verified</Badge>}{t && <Badge tone={t.stage === "bonding_curve" ? "warn" : "plain"}>{STAGE[t.stage]}</Badge>}</div>
          <div className="muted small">{t ? t.name : <Skeleton w={140} />}</div>
        </div>
        <div className="num"><b className="px">{t ? price(t.priceUsd) : <Skeleton w={90} />}</b><span className={`small ${(t?.priceChange24h ?? 0) >= 0 ? "up" : "down"}`}>{t ? pct(t.priceChange24h) : ""} 24h</span></div>
      </div>
      <dl className="stats">
        <div><dt>Market cap</dt><dd>{t ? usd(t.mcapUsd, { compact: true }) : <Skeleton w={60} />}</dd></div>
        <div><dt>Liquidity</dt><dd>{t ? usd(t.liquidityUsd, { compact: true }) : <Skeleton w={60} />}</dd></div>
        <div><dt>Stage</dt><dd>{t ? STAGE[t.stage] : <Skeleton w={60} />}</dd></div>
        <div><dt>Mint</dt><dd className="row"><span className="mono">{short(mint)}</span><Copy text={mint} /></dd></div>
      </dl>
      <div className="row between wrap">
        <div className="tabs sm">{RANGES.map((r) => <button key={r} className={range === r ? "on" : ""} onClick={() => setRange(r)}>{r}</button>)}</div>
        {t && <div className="row links"><ExtLink href={t.links.website}>Website</ExtLink><ExtLink href={t.links.twitter}>X</ExtLink><ExtLink href={t.links.telegram}>Telegram</ExtLink><a href={`https://solscan.io/token/${mint}`} target="_blank" rel="noopener noreferrer">Solscan</a></div>}
      </div>
      {candles ? <Chart candles={candles} /> : <div className="chart"><Skeleton h={220} /></div>}
    </section>
  );
}

/** Client-side mirror of the key's on-chain rules, for a clear message before asking for a quote. */
function ruleProblem(s: Session, mint: string, side: "buy" | "sell", lamportsIn: bigint | null, slippageBps: number): string | null {
  if (s.expired || s.rules.expiresAt <= Date.now() / 1000) return RULE_TEXT.expired;
  if (s.rules.mode === "allowlist" && !s.rules.mints.includes(mint)) return RULE_TEXT.token_not_allowed;
  if (slippageBps > s.rules.maxSlippageBps) return `${RULE_TEXT.slippage} (${(s.rules.maxSlippageBps / 100).toFixed(2)}%)`;
  if (side === "buy" && lamportsIn !== null) {
    if (lamportsIn > BigInt(s.rules.perTradeLamports)) return `${RULE_TEXT.per_trade_limit} (${sol(s.rules.perTradeLamports)} SOL)`;
    if (lamportsIn > BigInt(s.dailyLeftLamports)) return `${RULE_TEXT.daily_limit} (${sol(s.dailyLeftLamports)} SOL left today)`;
  }
  return null;
}

function TradePanel({ token, onTraded }: { token: TokenInfo; onTraded(): void }) {
  const w = useWallet();
  const { items, local, reload } = useSessions();
  const usable = useMemo(() => (items ?? []).filter((s) => !s.expired && local.some((l) => l.pubkey === s.key)), [items, local]);
  const [keyId, setKeyId] = useState<string>("");
  const key = usable.find((s) => s.key === keyId) ?? usable[0] ?? null;
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amt, setAmt] = useState("");
  const [slip, setSlip] = useState("");
  const [quote, setQuote] = useState<{ q: Quote; tx: TxToSign; at: number; amount: bigint } | null>(null);
  const [busy, setBusy] = useState<"quote" | "send" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const holding = w.balances?.tokens.find((x) => x.mint === token.mint);
  const solFree = w.balances ? BigInt(w.balances.vault.spendableLamports) : 0n;

  useEffect(() => { setQuote(null); setErr(null); setDone(null); }, [token.mint, side, keyId]);
  useEffect(() => { if (!quote) return; const t = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(t); }, [quote]);
  useEffect(() => { if (key && !slip) setSlip(String(Math.min(2, key.rules.maxSlippageBps / 100))); }, [key, slip]);

  const decimals = side === "buy" ? 9 : token.decimals;
  let base: bigint | null = null, inputErr: string | null = null;
  if (amt) { try { base = toBase(amt, decimals); } catch (e) { inputErr = (e as Error).message; } }
  const slipBps = Math.round(Number(slip || "0") * 100);
  if (base !== null && !inputErr) {
    if (side === "buy" && base > solFree) inputErr = `Not enough SOL in the wallet (${sol(solFree)} available)`;
    if (side === "sell" && base > BigInt(holding?.amount ?? "0")) inputErr = `You hold ${fromBase(holding?.amount ?? "0", token.decimals)} ${token.symbol}`;
  }
  const rule = key && base !== null ? ruleProblem(key, token.mint, side, side === "buy" ? base : null, slipBps) : null;
  const left = quote ? Math.max(0, quote.q.expiresInSec - Math.floor((now - quote.at) / 1000)) : 0;

  const getQuote = async () => {
    if (!key || base === null) return;
    setBusy("quote"); setErr(null); setDone(null); setQuote(null);
    try {
      const r = await api.quote({ vault: w.vault!.address, sessionKey: key.key, mint: token.mint, side, amount: base.toString(), slippageBps: slipBps });
      setQuote({ q: r.quote, tx: r.tx, at: Date.now(), amount: base });
    } catch (e) { setErr(errorText(e)); } finally { setBusy(null); }
  };
  const confirm = async () => {
    if (!quote || !key) return;
    setBusy("send"); setErr(null);
    try {
      const sk = await sessionKeys.get(key.key, w.vault!.address);
      if (!sk) throw new Error("This session key is not on this device");
      const bytes = checkSwap(quote.tx.message, { relayer: w.cfg.relayer, sessionKey: key.key, programId: w.cfg.programId, side, amount: quote.amount, minOut: BigInt(quote.q.minOut), maxFeeBps: w.me.tier.tier.feeBps });
      const r = await api.submit(quote.tx.id, { signatures: { [key.key]: bs58.encode(sk.sign(bytes)) } });
      setDone(r.signature); setQuote(null); setAmt("");
      void w.reloadBalances(); void reload(); onTraded();
    } catch (e) {
      setErr(e instanceof ApiError && e.code === "quote_expired" ? "The quote expired. Get a new one." : errorText(e));
      if (e instanceof ApiError && (e.code === "quote_expired" || e.code === "already_submitted" || e.status === 404)) setQuote(null);
    } finally { setBusy(null); }
  };

  if (items && usable.length === 0) return (
    <section className="card trade">
      <h3>Trade</h3>
      <p className="muted">Trading uses a session key: it can only swap inside your wallet under limits you set, and never withdraw.</p>
      {(items ?? []).some((s) => !s.expired) && <Notice kind="warn">Your active key is not on this device. Import it on the Session keys page, or create a new one.</Notice>}
      <Button onClick={() => go("/keys")}>Create a session key</Button>
    </section>
  );

  const outDec = side === "buy" ? token.decimals : 9;
  const outSym = side === "buy" ? token.symbol : "SOL";
  return (
    <section className="card trade">
      <div className="tabs big" role="tablist">
        <button role="tab" aria-selected={side === "buy"} className={side === "buy" ? "on buy" : ""} onClick={() => { setSide("buy"); setAmt(""); }}>Buy</button>
        <button role="tab" aria-selected={side === "sell"} className={side === "sell" ? "on sell" : ""} onClick={() => { setSide("sell"); setAmt(""); }}>Sell</button>
      </div>
      {!items ? <Skeleton h={200} /> : (
        <>
          <Field label="Session key">
            <select value={key?.key ?? ""} onChange={(e) => setKeyId(e.target.value)}>
              {usable.map((s) => <option key={s.key} value={s.key}>{local.find((l) => l.pubkey === s.key)?.label ?? "Key"} · {short(s.key)} · {sol(s.dailyLeftLamports, 2)} SOL left today</option>)}
            </select>
          </Field>
          <Field label={side === "buy" ? "Amount (SOL)" : `Amount (${token.symbol})`} hint={side === "buy" ? `Wallet: ${sol(solFree)} SOL` : `Holding: ${fromBase(holding?.amount ?? "0", token.decimals)} ${token.symbol}`}>
            <input inputMode="decimal" value={amt} onChange={(e) => { setAmt(e.target.value); setQuote(null); }} placeholder="0.0" />
          </Field>
          <div className="presets-row">
            {side === "buy"
              ? ["0.05", "0.1", "0.25", "0.5", "1"].map((v) => <button key={v} className="chip-btn" onClick={() => { setAmt(v); setQuote(null); }}>{v}</button>)
              : [25, 50, 75, 100].map((p) => <button key={p} className="chip-btn" disabled={!holding} onClick={() => { setAmt(fromBase((BigInt(holding!.amount) * BigInt(p)) / 100n, token.decimals, token.decimals).replace(/,/g, "")); setQuote(null); }}>{p}%</button>)}
          </div>
          <Field label="Slippage (%)" hint={key ? `This key allows up to ${(key.rules.maxSlippageBps / 100).toFixed(2)}%` : undefined}>
            <input inputMode="decimal" value={slip} onChange={(e) => { setSlip(e.target.value); setQuote(null); }} />
          </Field>
          {inputErr && <Notice kind="error">{inputErr}</Notice>}
          {rule && !inputErr && <Notice kind="error">Blocked by key rule: {rule}.</Notice>}
          {quote && (
            <dl className="kv quote">
              <dt>You get</dt><dd><b>{fromBase(quote.q.outAmount, outDec)} {outSym}</b></dd>
              <dt>Minimum</dt><dd>{fromBase(quote.q.minOut, outDec)} {outSym}</dd>
              <dt>Platform fee</dt><dd>{sol(quote.q.platformFeeLamports, 6)} SOL ({(quote.q.feeBps / 100).toFixed(2)}%)</dd>
              <dt>Price impact</dt><dd>{quote.q.priceImpactPct.toFixed(2)}%</dd>
              <dt>Route</dt><dd>{quote.q.route.join(" → ") || "—"}</dd>
              <dt>Network fee</dt><dd>paid by Enshrinc</dd>
            </dl>
          )}
          {err && <Notice kind="error">{err}</Notice>}
          {done && <Notice kind="ok">Trade sent. <a href={explorer(w.cfg.network, "tx", done)} target="_blank" rel="noopener noreferrer">View transaction</a></Notice>}
          {quote && left > 0 ? (
            <Button className={`wide ${side}`} busy={busy === "send"} onClick={() => void confirm()}>{side === "buy" ? "Confirm buy" : "Confirm sell"} · {left}s</Button>
          ) : (
            <Button className={`wide ${side}`} busy={busy === "quote"} disabled={!key || base === null || base <= 0n || !!inputErr || !!rule || w.cfg.pause.trading} onClick={() => void getQuote()}>
              {quote ? "Quote expired: refresh" : side === "buy" ? `Buy ${token.symbol}` : `Sell ${token.symbol}`}
            </Button>
          )}
        </>
      )}
    </section>
  );
}

function Positions({ positions, onOpen }: { positions: Position[] | null; onOpen(m: string): void }) {
  const w = useWallet();
  const list = (positions ?? []).filter((p) => p.mint !== SOL_MINT);
  const tokens = useTokens(list.filter((p) => !p.symbol).map((p) => p.mint));
  const pnlCls = (v: number | null) => (v === null ? "" : v >= 0 ? "up" : "down");
  const solPrice = w.balances?.sol.priceUsd ?? null;
  return (
    <section className="card">
      <h3>Positions</h3>
      {!positions ? <Skeleton h={80} /> : list.length === 0 ? <p className="muted">No positions yet.</p> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Token</th><th className="r">Amount</th><th className="r">Value</th><th className="r">Cost</th><th className="r">Unrealized</th><th className="r">Realized</th><th className="r">Trades</th></tr></thead>
            <tbody>
              {list.map((p) => {
                const sym = p.symbol ?? tokens[p.mint]?.symbol ?? short(p.mint);
                const total = p.unrealizedPnlLamports === null ? null : p.unrealizedPnlLamports + p.realizedPnlLamports;
                return (
                  <tr key={p.mint} onClick={() => onOpen(p.mint)} className="click">
                    <td><span className="row"><TokenIcon src={p.icon ?? tokens[p.mint]?.icon} symbol={sym} size={22} /><b>{sym}</b></span></td>
                    <td className="r">{fromBase(p.amount, p.decimals)}</td>
                    <td className="r">{p.valueLamports === null ? "—" : `${sol(Math.round(p.valueLamports))} SOL`}{p.valueLamports !== null && solPrice ? <div className="muted small">{usd((p.valueLamports / 1e9) * solPrice)}</div> : null}</td>
                    <td className="r">{sol(Math.round(p.costBasisLamports))} SOL</td>
                    <td className={`r ${pnlCls(p.unrealizedPnlLamports)}`}>{p.unrealizedPnlLamports === null ? "—" : `${p.unrealizedPnlLamports >= 0 ? "+" : ""}${sol(Math.round(p.unrealizedPnlLamports))}`}{total !== null && p.costBasisLamports > 0 && <div className="small">{pct((p.unrealizedPnlLamports! / p.costBasisLamports) * 100)}</div>}</td>
                    <td className={`r ${pnlCls(p.realizedPnlLamports)}`}>{p.realizedPnlLamports >= 0 ? "+" : ""}{sol(Math.round(p.realizedPnlLamports))}</td>
                    <td className="r">{p.trades}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
