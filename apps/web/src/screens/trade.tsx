/* Trade terminal: search, token card, market-cap chart, trade panel with the session key's rules
   explained inline, your positions and your trades in this token. */
import { Fragment, lazy, Suspense, useEffect, useMemo, useState } from "react";
import bs58 from "bs58";
import {
  RiCloseLine, RiExternalLinkLine, RiGlobalLine, RiKey2Line, RiSearchLine, RiTelegramLine, RiTwitterXLine, RiErrorWarningLine, RiFlashlightLine,
  RiInformationLine, RiDownload2Line, RiLineChartLine, RiVerifiedBadgeLine,
} from "@remixicon/react";
import { cx } from "@/utils/cx";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { Select, SelectItem } from "@/components/base/select/select";
import { Slider } from "@/components/base/slider/slider";
import { Button } from "@/components/base/buttons/button";
import { Meter } from "@/components/base/meter/meter";
import { Skeleton } from "@/components/base/skeleton/skeleton";
import { toast } from "@/components/base/toast/toast";
import { useWallet } from "../lib/wallet.tsx";
import { api, errorText, RULE_TEXT, ApiError, type Candle, type HistoryEvent, type Position, type Quote, type Session, type TokenInfo, type TxToSign } from "../lib/api.ts";
import { sessionKeys } from "../lib/sessions.ts";
import { checkSwap } from "../lib/txcheck.ts";
import { ago, explorer, fromBase, isAddress, price, short, sol, toBase, usd, SOL_MINT } from "../lib/format.ts";
import { go } from "../lib/router.ts";
import { useTokens } from "../lib/tokens.ts";
import { useSessions } from "../lib/useSessions.ts";
import { Callout, CopyText, Delta, Empty, ExtLink, H2, PageHead, Panel, Row, TokenIcon, Tray, usePoll } from "../ui/kit.tsx";

const OrderPanel = lazy(() => import("./orders.tsx").then((m) => ({ default: m.OrderPanel })));
const OrdersList = lazy(() => import("./orders.tsx").then((m) => ({ default: m.OrdersList })));
const AreaChartCard = lazy(() => import("@/components/application/charts/area-chart-card").then((m) => ({ default: m.AreaChartCard })));

const STAGE: Record<string, string> = { bonding_curve: "pump.fun bonding curve", graduated: "Migrated · PumpSwap", amm: "AMM pool", unknown: "Unknown venue" };
const RANGES = [["1h", "Last hour"], ["6h", "Last 6 hours"], ["24h", "Last 24h"], ["7d", "Last 7 days"]] as const;

/* ── search ──────────────────────────────────────────────────────────── */

function Search({ onPick }: { onPick(m: string): void }) {
  const [q, setQ] = useState("");
  const [res, setRes] = useState<TokenInfo[] | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const s = q.trim();
    if (!s || isAddress(s)) { setRes(null); return; }
    const ac = new AbortController();
    setBusy(true);
    const t = setTimeout(() => api.search(s, ac.signal).then((r) => { setRes(r.items.slice(0, 8)); setOpen(true); }, () => {}).finally(() => setBusy(false)), 250);
    return () => { clearTimeout(t); ac.abort(); };
  }, [q]);
  const pick = (m: string) => { onPick(m); setQ(""); setOpen(false); };
  const submit = () => { const s = q.trim(); if (isAddress(s)) pick(s); else if (res?.[0]) pick(res[0].mint); };
  return (
    <div className="relative w-full lg:w-[440px]">
      <div className="flex h-14 items-center gap-3 rounded-full bg-app-pill pl-5 pr-2 shadow-xs focus-within:ring-2 focus-within:ring-border-focus-ring">
        <RiSearchLine className="size-5 shrink-0 text-foreground-icon-secondary" />
        <input id="token-search" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submit()} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
          placeholder="Token address (CA) or search" aria-label="Token address or search" spellCheck={false} autoComplete="off"
          className="min-w-0 flex-1 bg-transparent text-headline-regular text-text-primary outline-none placeholder:text-text-placeholder" />
        {q && <button type="button" aria-label="Clear" onClick={() => setQ("")}><RiCloseLine className="size-5 text-foreground-icon-tertiary" /></button>}
        <Button className="h-10 rounded-full px-4" disabled={!q.trim()} onClick={submit}>Open</Button>
      </div>
      {open && q.trim() && !isAddress(q.trim()) && res && (
        <ul role="listbox" aria-label="Search results" className="screen-in absolute inset-x-0 top-16 z-30 rounded-3xl border border-border-button-default bg-app-panel p-2 shadow-lg">
          {res.length === 0 ? <li className="p-3 text-body-regular text-text-secondary">{busy ? "Searching…" : "No token found. Paste the contract address instead."}</li> : res.map((t) => (
            <li key={t.mint} role="option" aria-selected="false">
              <button type="button" onMouseDown={(e) => { e.preventDefault(); pick(t.mint); }} className="flex w-full items-center gap-3 rounded-2xl p-2 text-left hover:bg-app-tray">
                <TokenIcon src={t.icon} mint={t.mint} symbol={t.symbol} size={36} />
                <span className="min-w-0 flex-1"><span className="block truncate text-body-medium text-text-primary">{t.name}</span><span className="block truncate text-caption-1-regular text-text-tertiary">${t.symbol} · {usd(t.mcapUsd, { compact: true })} mcap</span></span>
                {t.verified && <RiVerifiedBadgeLine className="size-4 shrink-0 text-accent-600" aria-label="verified" />}
                {t.priceChange24h !== null && <Delta v={t.priceChange24h} />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ── token card ──────────────────────────────────────────────────────── */

function TokenCard({ t, mint }: { t: TokenInfo | null; mint: string }) {
  const links: { I: typeof RiGlobalLine; l: string; href: string | null }[] = t ? [
    { I: RiGlobalLine, l: "Website", href: t.links.website }, { I: RiTelegramLine, l: "Telegram", href: t.links.telegram }, { I: RiTwitterXLine, l: "X", href: t.links.twitter },
  ] : [];
  const btn = "grid size-10 place-items-center rounded-full bg-app-tray text-foreground-icon-primary hover:bg-background-primary-hover";
  return (
    <Tray className="token flex flex-col gap-4">
      <div className="rounded-[22px] bg-app-tile p-5">
        <div className="flex flex-wrap items-start gap-4">
          {t ? <TokenIcon src={t.icon} mint={mint} symbol={t.symbol} size={56} /> : <Skeleton shape="circle" className="size-14" />}
          <div className="min-w-0 flex-1">
            {/* name and symbol are untrusted: plain text, truncated, never wrap into the layout */}
            {t ? <p className="truncate text-[24px] leading-8 text-text-primary" title={t.name}>{t.name}</p> : <Skeleton className="h-8 w-48" />}
            <p className="flex flex-wrap items-center gap-2 text-body-regular text-text-secondary">
              {t && <span className="sym max-w-[160px] truncate font-medium text-text-primary">{t.symbol}</span>}
              {t?.verified && <span className="inline-flex items-center gap-1 text-accent-600"><RiVerifiedBadgeLine className="size-4" />verified</span>}
              <span>·</span>
              <CopyText value={mint} what="Mint address" label={<span className="mono">Mint {short(mint, 4)}</span>} />
            </p>
          </div>
          <div className="flex w-full items-center gap-1.5 sm:w-auto">
            {links.map(({ I, l, href }) => <ExtLink key={l} href={href} label={l} className={btn}><I className="size-[18px]" /></ExtLink>)}
            <a href={explorer("mainnet-beta", "token", mint)} target="_blank" rel="noopener noreferrer" aria-label="Solscan" title="Solscan" className={btn}><RiExternalLinkLine className="size-[18px]" /></a>
          </div>
        </div>
        <div className="mt-6 flex flex-wrap items-end gap-x-6 gap-y-4">
          <div>
            <p className="text-body-regular text-text-secondary">Price</p>
            <p className="num mt-1 flex items-center gap-2 text-[40px] leading-[48px] tracking-[-0.03em] text-text-primary">{t ? price(t.priceUsd) : <Skeleton className="h-12 w-40" />} {t?.priceChange24h !== null && t?.priceChange24h !== undefined && <Delta v={t.priceChange24h} />}</p>
          </div>
          <div className="ml-auto min-w-[220px] flex-1 sm:max-w-[300px]">
            <div className="mb-1.5 flex items-center justify-between text-body-regular">
              <span className="text-text-secondary">Stage</span>
              <span className="text-text-primary">{t ? STAGE[t.stage] : "…"}</span>
            </div>
            <Meter aria-label="Token stage" value={!t ? 0 : t.stage === "bonding_curve" ? 50 : 100} tone={t?.stage === "bonding_curve" ? "accent" : "success"} />
          </div>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {([["Market cap", t ? usd(t.mcapUsd, { compact: true }) : null], ["Liquidity", t ? usd(t.liquidityUsd, { compact: true }) : null], ["24h change", t ? (t.priceChange24h === null ? "—" : `${t.priceChange24h >= 0 ? "+" : ""}${t.priceChange24h.toFixed(1)}%`) : null], ["Launchpad", t ? (t.launchpad ?? "—") : null]] as const).map(([k, v]) => (
          <div key={k} className="min-w-0 rounded-[20px] bg-app-tile p-4">
            <p className="text-body-regular text-text-secondary">{k}</p>
            {v === null ? <Skeleton className="mt-1 h-7 w-20" /> : <p className="num mt-1 truncate text-[22px] leading-7 text-text-primary">{v}</p>}
          </div>
        ))}
      </div>
    </Tray>
  );
}

/* ── chart ───────────────────────────────────────────────────────────── */

function PriceChart({ t, mint }: { t: TokenInfo | null; mint: string }) {
  const [data, setData] = useState<Record<string, Candle[]> | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    setData(null);
    Promise.all(RANGES.map(([r]) => api.chart(mint, r, ac.signal).then((x) => [r, x.candles] as const, () => [r, [] as Candle[]] as const)))
      .then((xs) => setData(Object.fromEntries(xs)), () => {});
    return () => ac.abort();
  }, [mint]);
  // market cap = price × supply; supply from the API's own mcap/price
  const supply = t && t.mcapUsd && t.priceUsd ? t.mcapUsd / t.priceUsd : null;
  const ranges = useMemo(() => {
    if (!data) return null;
    return RANGES.filter(([r]) => (data[r]?.length ?? 0) >= 2).map(([r, label]) => {
      const cs = data[r];
      const fmt = (s: number) => new Date(s * 1000).toLocaleString("en-US", r === "7d" ? { weekday: "short", day: "numeric" } : { hour: "2-digit", minute: "2-digit" });
      const val = (c: Candle) => (supply ? c[4] * supply : c[4]);
      const first = val(cs[0]), last = val(cs[cs.length - 1]);
      return { id: r, label, data: cs.map((c) => ({ label: fmt(c[0]), v: val(c) })), delta: first ? (last - first) / first : 0, headline: last };
    });
  }, [data, supply]);
  const fmt = (n: number) => (supply ? usd(n, { compact: true }) : price(n));
  if (!ranges) return <Skeleton className="h-[380px] rounded-[28px]" />;
  if (ranges.length === 0) return <Tray><div className="rounded-[20px] bg-app-tile"><Empty icon={RiLineChartLine} title="No chart data yet" text="This token has no trades in the last week, or it’s too new for the chart provider." /></div></Tray>;
  return (
    <Suspense fallback={<Skeleton className="h-[380px] rounded-[28px]" />}>
      <div className="chart">
        <AreaChartCard key={mint} variant="overlap" title={supply ? `${t?.symbol ?? ""} market cap` : `${t?.symbol ?? ""} price`} series={[{ key: "v", label: supply ? "Market cap" : "Price", color: "var(--color-accent-500)" }]}
          ranges={ranges.map((x) => ({ ...x, series: [{ key: "v", label: supply ? "Market cap" : "Price", color: "var(--color-accent-500)" }] }))} defaultRange={ranges.some((x) => x.id === "24h") ? "24h" : ranges[0].id} format={fmt} legendValue="last" className="rounded-[28px]" />
      </div>
    </Suspense>
  );
}

/* ── trade panel ─────────────────────────────────────────────────────── */

/** Client-side mirror of the key's on-chain rules, for a clear message before asking for a quote. */
function ruleProblem(s: Session, mint: string, side: "buy" | "sell", lamportsIn: bigint | null, slippageBps: number): string | null {
  if (s.expired || s.rules.expiresAt <= Date.now() / 1000) return RULE_TEXT.expired;
  if (s.rules.mode === "allowlist" && !s.rules.mints.includes(mint)) return `${RULE_TEXT.token_not_allowed}`;
  if (slippageBps > s.rules.maxSlippageBps) return `${RULE_TEXT.slippage} (${(s.rules.maxSlippageBps / 100).toFixed(2)}%)`;
  if (side === "buy" && lamportsIn !== null) {
    if (lamportsIn > BigInt(s.rules.perTradeLamports)) return `${RULE_TEXT.per_trade_limit} (${sol(s.rules.perTradeLamports)} SOL)`;
    if (lamportsIn > BigInt(s.dailyLeftLamports)) return `${RULE_TEXT.daily_limit} (${sol(s.dailyLeftLamports)} SOL left today)`;
  }
  return null;
}

/** Market / Limit / TP-SL tabs when the orders update is on; otherwise just the market panel. */
function TradePanel({ token, sellPct, onTraded }: { token: TokenInfo; sellPct: number | null; onTraded(): void }) {
  const w = useWallet();
  const [tab, setTab] = useState<"market" | "limit" | "tpsl">("market");
  if (!w.cfg.features.orders) return <MarketPanel token={token} sellPct={sellPct} onTraded={onTraded} />;
  return (
    <Tray className="trade flex flex-col gap-4">
      <SegmentedControl aria-label="Order type" selectedKeys={[tab]} onSelectionChange={(k) => { const v = [...k][0]; if (v) setTab(v as typeof tab); }} className="w-full [&>*]:flex-1">
        <SegmentedControlItem id="market">Market</SegmentedControlItem>
        <SegmentedControlItem id="limit">Limit</SegmentedControlItem>
        <SegmentedControlItem id="tpsl">TP / SL</SegmentedControlItem>
      </SegmentedControl>
      {tab === "market" ? <MarketPanel token={token} sellPct={sellPct} onTraded={onTraded} bare />
        : <Suspense fallback={<Skeleton className="h-80 rounded-[20px]" />}><OrderPanel key={tab} token={token} mode={tab} onPlaced={onTraded} /></Suspense>}
    </Tray>
  );
}

function MarketPanel({ token, sellPct, onTraded, bare }: { token: TokenInfo; sellPct: number | null; onTraded(): void; bare?: boolean }) {
  const w = useWallet();
  const { items, local, reload } = useSessions();
  const usable = useMemo(() => (items ?? []).filter((s) => !s.expired && local.some((l) => l.pubkey === s.key)), [items, local]);
  const [keyId, setKeyId] = useState<string>("");
  const key = usable.find((s) => s.key === keyId) ?? usable[0] ?? null;
  const [side, setSide] = useState<"buy" | "sell">(sellPct ? "sell" : "buy");
  const [amt, setAmt] = useState("");
  const [slip, setSlip] = useState<number | null>(null);
  const [quote, setQuote] = useState<{ q: Quote; tx: TxToSign; at: number; amount: bigint } | null>(null);
  const [busy, setBusy] = useState<"quote" | "send" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const holding = w.balances?.tokens.find((x) => x.mint === token.mint);
  // one balance: with Stealth on this includes the sub-wallets (a buy is paid from one of them)
  const solFree = w.balances ? BigInt(w.balances.sol.lamports) : 0n;
  const paused = w.cfg.pause.trading;

  useEffect(() => { setQuote(null); setErr(null); }, [token.mint, side, keyId]);
  useEffect(() => { if (!quote) return; const t = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(t); }, [quote]);
  useEffect(() => { if (key && slip === null) setSlip(Math.min(2, key.rules.maxSlippageBps / 100)); }, [key, slip]);
  const pctOf = (p: number) => fromBase((BigInt(holding!.amount) * BigInt(p)) / 100n, token.decimals, token.decimals).replace(/,/g, "");
  // "Sell 25%…" from the positions table
  useEffect(() => { if (sellPct && holding && side === "sell" && !amt) setAmt(pctOf(sellPct)); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [sellPct, holding?.amount]);

  const decimals = side === "buy" ? 9 : token.decimals;
  let base: bigint | null = null, inputErr: string | null = null;
  if (amt) { try { base = toBase(amt, decimals); } catch (e) { inputErr = (e as Error).message; } }
  const slipBps = Math.round((slip ?? 0) * 100);
  if (base !== null && !inputErr) {
    if (side === "buy" && base > solFree) inputErr = `Not enough SOL in the wallet (${sol(solFree)} available)`;
    if (side === "sell" && base > BigInt(holding?.amount ?? "0")) inputErr = `You hold ${fromBase(holding?.amount ?? "0", token.decimals)} ${token.symbol}`;
  }
  const rule = key && base !== null ? ruleProblem(key, token.mint, side, side === "buy" ? base : null, slipBps) : null;
  const left = quote ? Math.max(0, quote.q.expiresInSec - Math.floor((now - quote.at) / 1000)) : 0;

  const getQuote = async () => {
    if (!key || base === null) return;
    setBusy("quote"); setErr(null); setQuote(null);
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
      toast.success("Trade sent.", { description: `${side === "buy" ? "Bought" : "Sold"} ${token.symbol} with your session key.`, actions: [{ label: "View transaction", onClick: () => window.open(explorer(w.cfg.network, "tx", r.signature), "_blank", "noopener") }] });
      setQuote(null); setAmt("");
      void w.reloadBalances().catch(() => {}); void reload(); onTraded();
    } catch (e) {
      setErr(e instanceof ApiError && e.code === "quote_expired" ? "The quote expired. Get a new one." : errorText(e));
      if (e instanceof ApiError && (e.code === "quote_expired" || e.code === "already_submitted" || e.status === 404)) setQuote(null);
    } finally { setBusy(null); }
  };

  const daily = key ? BigInt(key.rules.dailyLamports) : 0n, leftToday = key ? BigInt(key.dailyLeftLamports) : 0n;
  const usedPct = daily > 0n ? Number(((daily - leftToday) * 100n) / daily) : 0;
  const outDec = side === "buy" ? token.decimals : 9;
  const outSym = side === "buy" ? token.symbol : "SOL";
  const presets = side === "buy" ? ["0.05", "0.1", "0.5", "1"] : ["25", "50", "75", "100"];

  const Wrap = bare ? Fragment : Tray;
  return (
    <Wrap {...(bare ? {} : { className: "trade flex flex-col gap-4" })}>
      <SegmentedControl aria-label="Side" selectedKeys={[side]} onSelectionChange={(k) => { const v = [...k][0]; if (v) { setSide(v as "buy" | "sell"); setAmt(""); } }} className="w-full [&>*]:flex-1">
        <SegmentedControlItem id="buy">Buy</SegmentedControlItem>
        <SegmentedControlItem id="sell">Sell</SegmentedControlItem>
      </SegmentedControl>

      <div className="rounded-[20px] bg-app-tile p-4">
        <div className="flex items-center justify-between gap-2 text-body-regular">
          <label htmlFor="trade-amount" className="text-text-secondary">{side === "buy" ? "Amount (SOL)" : `Amount (${token.symbol})`}</label>
          <span className="num truncate text-text-tertiary">{side === "buy" ? `Wallet: ${sol(solFree)} SOL` : `Holding: ${fromBase(holding?.amount ?? "0", token.decimals)}`}</span>
        </div>
        <div className="mt-2 flex items-baseline gap-2">
          <input id="trade-amount" value={amt} onChange={(e) => { setAmt(e.target.value.replace(/[^0-9.]/g, "")); setQuote(null); }} inputMode="decimal" placeholder="0.0"
            className="num w-full min-w-0 bg-transparent text-[36px] leading-[44px] tracking-[-0.03em] text-text-primary outline-none placeholder:text-text-placeholder" />
          <span className="max-w-[90px] shrink-0 truncate text-headline-medium text-text-secondary">{side === "buy" ? "SOL" : token.symbol}</span>
        </div>
        <div className="mt-3 grid grid-cols-4 gap-2">
          {presets.map((p) => {
            const val = side === "buy" ? p : holding ? pctOf(Number(p)) : "";
            return (
              <button type="button" key={p} disabled={side === "sell" && !holding} onClick={() => { setAmt(val); setQuote(null); }}
                className={cx("h-9 rounded-full text-body-medium transition-colors duration-150 disabled:opacity-40", amt && amt === val ? "bg-app-ink text-app-panel" : "bg-app-tray text-text-primary hover:bg-background-primary-hover")}>
                {side === "buy" ? `${p} SOL` : `${p}%`}
              </button>
            );
          })}
        </div>
      </div>

      {!items ? <Skeleton className="h-40 rounded-[20px]" /> : usable.length === 0 ? (
        <div className="rounded-[20px] bg-app-tile p-4">
          <p className="text-body-medium text-text-primary">{(items ?? []).some((s) => !s.expired) ? "Your session key is not on this device" : "No session key yet"}</p>
          <p className="mt-1 text-body-regular text-text-secondary">{(items ?? []).some((s) => !s.expired) ? "Import it on the Keys page, or create a new one here." : "A session key trades inside your wallet without a signature per trade. It can never withdraw."}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button leadingIcon={RiKey2Line} onClick={() => go("/keys")}>Create a session key</Button>
            {(items ?? []).some((s) => !s.expired) && <Button variant="secondary" leadingIcon={RiDownload2Line} onClick={() => go("/keys", "?import=1")}>Import key</Button>}
          </div>
        </div>
      ) : (
        <div className="rounded-[20px] bg-app-tile p-4">
          <Select label="Session key" selectedKey={key?.key ?? ""} onSelectionChange={(k) => setKeyId(String(k))} triggerClassName="w-full" popoverClassName="w-(--trigger-width)" className="gap-1.5">
            {usable.map((s) => <SelectItem key={s.key} id={s.key} textValue={local.find((l) => l.pubkey === s.key)?.label ?? short(s.key)}><span className="flex w-full min-w-0 items-center gap-2"><RiKey2Line className="size-4 shrink-0 text-foreground-icon-secondary" /><span className="truncate">{local.find((l) => l.pubkey === s.key)?.label ?? "Key"}</span><span className="ml-auto shrink-0 text-caption-1-regular text-text-tertiary">{sol(s.rules.perTradeLamports, 2)} SOL / trade</span></span></SelectItem>)}
          </Select>
          {key && (
            <>
              <div className="mt-3">
                <div className="mb-1 flex justify-between text-caption-1-regular text-text-secondary"><span>Daily limit used</span><span className="num">{sol(daily - leftToday, 2)} / {sol(daily, 2)} SOL</span></div>
                <Meter aria-label="Daily limit used" value={usedPct} tone={usedPct > 80 ? "warning" : "accent"} variant="dashes" />
              </div>
              <div className="mt-4">
                <div className="mb-2 flex justify-between text-body-regular"><span className="text-text-secondary">Slippage</span><span className="num text-text-primary">{(slip ?? 0).toFixed(1)}% <span className="text-text-tertiary">· key max {(key.rules.maxSlippageBps / 100).toFixed(1)}%</span></span></div>
                <Slider aria-label="Slippage (%)" minValue={0.5} maxValue={Math.max(key.rules.maxSlippageBps / 100, 20)} step={0.5} value={slip ?? 0} onChange={(v) => { setSlip(v as number); setQuote(null); }} />
              </div>
            </>
          )}
        </div>
      )}

      {quote && (
        <div className="quote screen-in rounded-[20px] bg-app-tile px-4 py-2">
          <div className="divide-y divide-app-line">
            <Row k="You get" v={<b className="font-medium">{fromBase(quote.q.outAmount, outDec)} {outSym}</b>} />
            <Row k="Minimum" v={`${fromBase(quote.q.minOut, outDec)} ${outSym}`} />
            <Row k="Price impact" v={<span className={quote.q.priceImpactPct > 3 ? "text-warn" : ""}>{quote.q.priceImpactPct.toFixed(2)}%</span>} />
            <Row k="Platform fee" v={`${sol(quote.q.platformFeeLamports, 6)} SOL · ${(quote.q.feeBps / 100).toFixed(2)}%`} />
            <Row k="Network fee" v={<span className="text-up">0 for you</span>} />
            <Row k="Route" v={quote.q.route.join(" → ") || "—"} />
          </div>
        </div>
      )}

      {inputErr && <Callout tone="error">{inputErr}</Callout>}
      {rule && !inputErr && (
        <div role="alert" className="screen-in flex gap-2.5 rounded-2xl bg-warn-soft p-3 text-body-regular text-warn">
          <RiErrorWarningLine className="mt-0.5 size-5 shrink-0" />
          <span>Blocked by key rule: {rule}. <button type="button" onClick={() => go("/keys")} className="underline underline-offset-2">Edit key</button></span>
        </div>
      )}
      {err && <Callout tone="error">{err}</Callout>}

      {quote && left > 0 ? (
        <button type="button" disabled={busy === "send"} onClick={() => void confirm()}
          className={cx("flex h-16 items-center justify-center gap-2 rounded-full text-[18px] transition-colors duration-150 disabled:cursor-wait disabled:opacity-60", side === "buy" ? "bg-accent-500 text-white hover:bg-accent-600" : "bg-app-ink text-app-panel hover:opacity-90")}>
          <RiFlashlightLine className="size-5" />{busy === "send" ? "Sending…" : `${side === "buy" ? "Confirm buy" : "Confirm sell"} · ${left}s`}
        </button>
      ) : (
        <button type="button" disabled={!key || base === null || base <= 0n || !!inputErr || !!rule || paused || busy === "quote"} onClick={() => void getQuote()}
          className={cx("flex h-16 items-center justify-center gap-2 rounded-full text-[18px] transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-45", side === "buy" ? "bg-accent-500 text-white hover:bg-accent-600" : "bg-app-ink text-app-panel hover:opacity-90")}>
          <RiFlashlightLine className="size-5" />
          <span className="max-w-[260px] truncate">{paused ? "Trading is paused" : busy === "quote" ? "Getting a quote…" : quote ? "Quote expired: refresh" : `${side === "buy" ? "Buy" : "Sell"} ${token.symbol}`}</span>
        </button>
      )}
      <p className="flex items-center gap-1.5 text-caption-1-regular text-text-tertiary"><RiInformationLine className="size-4 shrink-0" />No signature per trade. The session key can trade but never withdraw. Network fees are paid by Enshrinc.</p>
    </Wrap>
  );
}

/* ── positions + your trades ─────────────────────────────────────────── */

function PositionsMini({ positions, onOpen }: { positions: Position[] | null; onOpen(m: string, sell?: number): void }) {
  const w = useWallet();
  const list = (positions ?? []).filter((p) => p.mint !== SOL_MINT && BigInt(p.amount) > 0n);
  const tokens = useTokens(list.filter((p) => !p.symbol).map((p) => p.mint));
  const solUsd = w.balances?.sol.priceUsd ?? null;
  return (
    <Tray>
      <H2 className="mb-4">Positions</H2>
      {!positions ? <Skeleton className="h-24 rounded-[20px]" /> : list.length === 0 ? <div className="rounded-[20px] bg-app-tile"><Empty icon={RiKey2Line} title="No positions yet." /></div> : (
        <ul className="positions flex flex-col gap-2">
          {list.map((p) => {
            const sym = p.symbol ?? tokens[p.mint]?.symbol ?? short(p.mint);
            const un = p.unrealizedPnlLamports;
            return (
              <li key={p.mint} className="flex flex-wrap items-center gap-3 rounded-[20px] bg-app-tile p-3">
                <button type="button" onClick={() => onOpen(p.mint)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                  <TokenIcon src={p.icon ?? tokens[p.mint]?.icon} mint={p.mint} symbol={sym} size={40} />
                  <span className="min-w-0">
                    <span className="block truncate text-headline-regular text-text-primary">{sym}</span>
                    <span className="num block truncate text-body-regular text-text-secondary">
                      {p.valueLamports === null ? "—" : solUsd ? usd((p.valueLamports / 1e9) * solUsd) : `${sol(Math.round(p.valueLamports))} SOL`}
                      {un !== null && p.costBasisLamports > 0 && <> · <span className={un >= 0 ? "text-up" : "text-down"}>{un >= 0 ? "+" : ""}{((un / p.costBasisLamports) * 100).toFixed(1)}%</span></>}
                      {" "}· realized {p.realizedPnlLamports ? `${p.realizedPnlLamports > 0 ? "+" : ""}${sol(Math.round(p.realizedPnlLamports))} SOL` : "—"}
                    </span>
                  </span>
                </button>
                <div className="flex gap-1.5">
                  {[25, 50, 100].map((x) => (
                    <button type="button" key={x} disabled={w.cfg.pause.trading} onClick={() => onOpen(p.mint, x)} title={`Prefill a sell of ${x}%`}
                      className="h-9 rounded-full bg-app-tray px-3 text-body-medium text-text-primary hover:bg-background-primary-hover disabled:opacity-40">{x}%</button>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Tray>
  );
}

function MyTrades({ mint, sym, tick }: { mint: string; sym: string; tick: number }) {
  const w = useWallet();
  const [rows, setRows] = useState<HistoryEvent[] | null>(null);
  usePoll(() => { api.history(w.vault!.address, { limit: 100, kind: "swap" }).then((r) => setRows(r.items.filter((e) => e.mint === mint).slice(0, 8)), () => setRows((x) => x ?? [])); }, 20_000, [mint, tick]);
  return (
    <Tray>
      <H2 className="mb-4 truncate">Your trades · {sym}</H2>
      {!rows ? <Skeleton className="h-24 rounded-[20px]" /> : rows.length === 0 ? <div className="rounded-[20px] bg-app-tile"><Empty icon={RiFlashlightLine} title="No trades in this token yet." /></div> : (
        <ul className="rounded-[20px] bg-app-tile px-4">
          {rows.map((e) => (
            <li key={e.id} className="grid grid-cols-[48px_1fr_auto_auto] items-center gap-2 border-b border-app-line py-3 text-body-regular last:border-0">
              <span className={!e.ok ? "text-down" : e.side === "sell" ? "text-down" : "text-up"}>{!e.ok ? "Failed" : e.side === "sell" ? "Sell" : "Buy"}</span>
              <span className="num truncate text-text-primary">{sol(e.solAmount ?? 0)} SOL</span>
              <span className="num text-right text-text-tertiary">{ago(e.time)}</span>
              <a href={explorer(w.cfg.network, "tx", e.signature)} target="_blank" rel="noopener noreferrer" aria-label="View transaction" className="text-accent-600"><RiExternalLinkLine className="size-4" /></a>
            </li>
          ))}
        </ul>
      )}
    </Tray>
  );
}

export default function Trade() {
  const w = useWallet();
  const [mint, setMint] = useState<string | null>(() => new URLSearchParams(location.search).get("mint"));
  const [sellPct, setSellPct] = useState<number | null>(() => Number(new URLSearchParams(location.search).get("sell")) || null);
  const [token, setToken] = useState<TokenInfo | null>(null);
  const [tokErr, setTokErr] = useState<string | null>(null);
  const [positions, setPositions] = useState<Position[] | null>(null);
  const [tick, setTick] = useState(0);
  const open = (m: string, sell?: number) => { setMint(m); setSellPct(sell ?? null); history.replaceState(null, "", `/trade?mint=${m}`); window.scrollTo({ top: 0 }); };
  const close = () => { setMint(null); history.replaceState(null, "", "/trade"); };

  useEffect(() => {
    if (!mint) return;
    const ac = new AbortController();
    setToken(null); setTokErr(null);
    api.token(mint, ac.signal).then(setToken, (e) => (e as Error).name !== "AbortError" && setTokErr(errorText(e)));
    return () => ac.abort();
  }, [mint]);
  const loadPositions = () => api.positions(w.vault!.address).then((r) => setPositions(r.positions), () => setPositions((p) => p ?? []));
  usePoll(() => { void loadPositions(); }, 20_000, [w.vault!.address]);

  return (
    <div className="screen-in terminal">
      <PageHead title="Trade" sub="Memecoins on pump.fun, PumpSwap and Jupiter, signed by your session key." right={<Search onPick={open} />} />
      <Panel>
        {!mint ? (
          <div className="grid gap-4 lg:grid-cols-[1fr_420px]">
            <Tray><div className="rounded-[20px] bg-app-tile"><Empty icon={RiSearchLine} title="Open a token" text="Paste a token address (CA) or search by name to open a token." /></div></Tray>
            <PositionsMini positions={positions} onOpen={open} />
            {!!w.cfg.features.orders && <div className="lg:col-span-2"><Suspense fallback={null}><OrdersList /></Suspense></div>}
          </div>
        ) : tokErr ? (
          <div className="flex flex-col gap-4">
            <Callout tone="error">{tokErr}</Callout>
            <button type="button" onClick={close} className="self-start text-body-medium text-text-secondary hover:text-text-primary">← Close token</button>
          </div>
        ) : (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_420px]">
            <div className="flex items-center justify-between px-1 lg:col-start-1">
              <button type="button" onClick={close} className="text-body-medium text-text-secondary hover:text-text-primary">← Close token</button>
              {token && <span className="truncate text-caption-1-regular text-text-tertiary">Data: Enshrinc API · updates every 30 s</span>}
            </div>
            <div className="min-w-0 lg:col-start-1"><TokenCard t={token} mint={mint} /></div>
            {/* on phones the trade panel sits right under the token, not below the chart */}
            <div className="min-w-0 lg:sticky lg:top-4 lg:col-start-2 lg:row-span-4 lg:row-start-1 lg:self-start">
              {token ? <TradePanel key={`${mint}:${sellPct ?? ""}`} token={token} sellPct={sellPct} onTraded={() => { for (const ms of [0, 4000, 10_000, 20_000]) setTimeout(() => { void loadPositions(); setTick((x) => x + 1); }, ms); }} /> : <Skeleton className="h-[520px] rounded-[28px]" />}
            </div>
            <div className="min-w-0 lg:col-start-1"><PriceChart t={token} mint={mint} /></div>
            <div className="grid min-w-0 gap-4 lg:col-start-1 xl:grid-cols-2">
              <PositionsMini positions={positions} onOpen={open} />
              <MyTrades mint={mint} sym={token?.symbol ?? short(mint)} tick={tick} />
            </div>
            {!!w.cfg.features.orders && <div className="min-w-0 lg:col-start-1"><Suspense fallback={null}><OrdersList mint={mint} tick={tick} title="Open orders in this token" /></Suspense></div>}
          </div>
        )}
      </Panel>
    </div>
  );
}

