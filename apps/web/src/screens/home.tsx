/* Home: greeting + KPIs, balance card, assets, allocation, recent activity, positions. */
import { useEffect, useMemo, useState } from "react";
import {
  RiArrowLeftRightLine, RiArrowRightSLine, RiArrowUpDownLine, RiExpandUpDownFill, RiExternalLinkLine, RiInboxLine, RiKey2Line, RiMore2Fill, RiMoreFill,
  RiQrCodeLine, RiRefreshLine, RiSearchLine, RiUploadLine, RiWallet3Line,
} from "@remixicon/react";
import { cx } from "@/utils/cx";
import { Skeleton } from "@/components/base/skeleton/skeleton";
import { Dropdown, DropdownItem, DropdownPopover, DropdownTrigger } from "@/components/base/dropdown/dropdown";
import { Select, SelectItem } from "@/components/base/select/select";
import { toast } from "@/components/base/toast/toast";
import { useWallet } from "../lib/wallet.tsx";
import { useAccount } from "../lib/account.tsx";
import { api, errorText, type HistoryEvent, type Position, type Session } from "../lib/api.ts";
import { ago, explorer, fromBase, short, sol, usd, SOL_MINT, USDC_MINT } from "../lib/format.ts";
import { go } from "../lib/router.ts";
import { useTokens } from "../lib/tokens.ts";
import { KIND_ICON, KIND_TONE, eventAmount, eventSym, eventTitle, eventsCsv, download } from "../lib/events.ts";
import { displayName } from "../ui/shell.tsx";
import { ActionBtn, Callout, CopyText, Empty, H2, Panel, Shield, Spark, TokenIcon, Tray, usePoll, useSince } from "../ui/kit.tsx";

const STABLES = new Set([USDC_MINT, "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]);

function Kpi({ label, value, chip, loading, onClick }: { label: string; value: string; loading?: boolean; chip?: { text: string; tone: "up" | "down" | "accent" | "warn" }; onClick?: () => void }) {
  const C = onClick ? "button" : "div";
  return (
    <C type={onClick ? "button" : undefined} onClick={onClick} className={cx("min-w-0 text-left", onClick && "rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring")}>
      <p className="text-headline-regular text-text-secondary">{label}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {loading ? <Skeleton className="h-9 w-32" /> : <span className="num text-[28px] leading-9 tracking-[-0.02em] text-text-primary xl:text-[34px] xl:leading-10">{value}</span>}
        {chip && <span className={cx("rounded-md px-1.5 py-0.5 text-caption-1-medium", chip.tone === "up" && "bg-up-soft text-up", chip.tone === "down" && "bg-down-soft text-down", chip.tone === "accent" && "bg-accent-100 text-accent-700", chip.tone === "warn" && "bg-warn-soft text-warn")}>{chip.text}</span>}
      </div>
    </C>
  );
}

function Greeting({ positions, sessions }: { positions: Position[] | null; sessions: Session[] | null }) {
  const w = useWallet();
  const acc = useAccount();
  const b = w.balances;
  const solUsd = b?.sol.priceUsd ?? null;
  const unreal = positions && solUsd !== null ? positions.reduce((s, p) => s + (p.unrealizedPnlLamports ?? 0), 0) / 1e9 * solUsd : null;
  const cost = positions ? positions.reduce((s, p) => s + (p.unrealizedPnlLamports === null ? 0 : p.costBasisLamports), 0) : 0;
  const active = sessions ? sessions.filter((s) => !s.expired).length : null;
  const max = w.me.tier.tier.maxSessionKeys;
  const key = !w.key ? { v: "Missing", chip: { text: "view only", tone: "warn" as const } } : w.unlocked ? { v: "Ready", chip: { text: "unlocked", tone: "up" as const } } : { v: "Locked", chip: { text: "on device", tone: "accent" as const } };
  const name = displayName(acc.label);
  return (
    <div className="flex flex-col gap-8 px-4 pb-8 pt-6 sm:px-8 sm:pb-12 sm:pt-12 xl:flex-row xl:items-end xl:justify-between">
      <div>
        <h1 className="break-anywhere text-[34px] font-normal leading-[1.1] tracking-[-0.025em] text-text-primary sm:text-[44px]">{name ? `Welcome, ${name}` : "Welcome"}</h1>
        <p className="mt-3 text-headline-regular text-text-secondary sm:text-[19px]">Your quantum-safe wallet on Solana. Withdrawals need your SHRINCS signature.</p>
      </div>
      <div className="grid grid-cols-2 gap-x-8 gap-y-6 sm:grid-cols-4 xl:gap-x-12">
        <Kpi label="Wallet value" value={b ? usd(b.totalUsd, { compact: true }) : ""} loading={!b} />
        <Kpi label="Unrealized PnL" value={unreal === null ? (positions ? "—" : "") : `${unreal >= 0 ? "+" : "−"}${usd(Math.abs(unreal), { compact: true })}`} loading={!positions}
          chip={unreal !== null && cost > 0 && solUsd ? { text: `${unreal >= 0 ? "+" : ""}${((unreal / (cost / 1e9 * solUsd)) * 100).toFixed(1)}%`, tone: unreal >= 0 ? "up" : "down" } : undefined} />
        <Kpi label="Session keys" value={active === null ? "" : `${active} of ${max}`} loading={active === null} chip={{ text: w.me.tier.tier.name, tone: "accent" }} onClick={() => go("/keys")} />
        <Kpi label="SHRINCS key" value={key.v} chip={key.chip} onClick={w.key ? () => (w.unlocked ? go("/security") : void w.unlock()) : undefined} />
      </div>
    </div>
  );
}

function BalanceCard() {
  const w = useWallet();
  const b = w.balances;
  const [cur, setCur] = useState<"USD" | "SOL">("USD");
  const [spin, setSpin] = useState(false);
  const [flash, setFlash] = useState(false);
  const [prev, setPrev] = useState<number | null>(null);
  const v = w.vault!;
  // a deposit landing: the balance ticks up and flashes
  useEffect(() => {
    if (!b) return;
    if (prev !== null && b.totalUsd > prev + 0.005) { setFlash(true); setTimeout(() => setFlash(false), 1600); }
    setPrev(b.totalUsd);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b?.totalUsd]);
  const solPrice = b?.sol.priceUsd ?? null;
  const text = !b ? "" : cur === "USD" ? usd(b.totalUsd) : solPrice ? `${(b.totalUsd / solPrice).toLocaleString("en-US", { maximumFractionDigits: 3 })} SOL` : `${sol(b.sol.lamports)} SOL`;
  const [whole, cents] = text.split(".");
  const refresh = () => { setSpin(true); w.reloadBalances().catch((e) => toast.error("Couldn’t refresh", { description: errorText(e) })).finally(() => setSpin(false)); };
  return (
    <Tray className="flex flex-col gap-4">
      <div className="rounded-[22px] bg-app-tile p-5">
        <div className="flex items-start justify-between">
          <span className="grid size-12 place-items-center rounded-full bg-app-tray text-foreground-icon-primary"><RiWallet3Line className="size-6" /></span>
          <Select aria-label="Currency" selectedKey={cur} onSelectionChange={(k) => setCur(k as "USD" | "SOL")} size="sm" triggerClassName="rounded-full bg-app-tray border-transparent">
            <SelectItem id="USD" textValue="USD"><span className="flex items-center gap-1.5"><span className="grid size-5 place-items-center rounded-full bg-[#f5b300] text-[11px] font-semibold text-white">$</span>USD</span></SelectItem>
            <SelectItem id="SOL" textValue="SOL"><span className="flex items-center gap-1.5"><TokenIcon mint={SOL_MINT} symbol="SOL" size={20} />SOL</span></SelectItem>
          </Select>
        </div>
        <p className="mt-6 text-headline-regular text-text-secondary">Total balance</p>
        <div className="mt-2 flex flex-wrap items-end gap-x-2">
          {!b ? <Skeleton className="h-14 w-64" /> : (
            <span data-testid="total" className={cx("num rounded-lg text-[44px] font-medium leading-[52px] tracking-[-0.03em] text-text-primary sm:text-[52px] sm:leading-[60px]", flash && "flash-up")}>
              {whole}<span className="text-text-tertiary">{cents !== undefined ? "." + cents : ""}</span>
            </span>
          )}
          <button type="button" onClick={refresh} className="mb-2 inline-flex items-center gap-1 text-body-regular text-text-secondary hover:text-text-primary">
            <RiRefreshLine className={cx("size-4", spin && "animate-spin")} />Refresh
          </button>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-app-line pt-4">
          <CopyText value={v.address} label={<span className="num mono">{short(v.address, 4)}</span>} />
          <a href={explorer(w.cfg.network, "account", v.address)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-body-medium text-text-secondary hover:text-text-primary">Solscan<RiExternalLinkLine className="size-3.5" /></a>
          <Shield className="ml-auto" />
        </div>
        {b && b.vault.statefulLeft < 50 && <Callout tone="warn" className="mt-4">{b.vault.statefulLeft} compact signatures left. After that signing still works with larger (stateless) SHRINCS signatures.</Callout>}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <ActionBtn icon={RiQrCodeLine} primary onClick={w.receive}>Receive</ActionBtn>
        <ActionBtn icon={RiUploadLine} onClick={() => w.send()} disabled={!w.key || !b} title={!w.key ? "Needs the SHRINCS key on this device: restore with 24 words" : undefined}>Withdraw</ActionBtn>
        <ActionBtn icon={RiArrowLeftRightLine} onClick={() => go("/trade")}>Swap &amp; trade</ActionBtn>
        <ActionBtn icon={RiKey2Line} onClick={() => go("/keys")}>Session keys</ActionBtn>
      </div>
    </Tray>
  );
}

type Asset = { mint: string; symbol: string; name: string; amount: string; decimals: number; usd: number | null; icon: string | null };
function useAssets(): Asset[] | null {
  const b = useWallet().balances;
  return useMemo(() => {
    if (!b) return null;
    const list: Asset[] = [{ mint: SOL_MINT, symbol: "SOL", name: "Solana", amount: b.sol.lamports, decimals: 9, usd: b.sol.usd, icon: null },
      ...b.tokens.map((t) => ({ mint: t.mint, symbol: t.symbol ?? short(t.mint), name: t.name ?? "Unknown token", amount: t.amount, decimals: t.decimals, usd: t.usd, icon: t.icon }))];
    return list.filter((a, i) => i === 0 || BigInt(a.amount) > 0n).sort((a, z) => (z.usd ?? 0) - (a.usd ?? 0));
  }, [b]);
}

function AssetsCard() {
  const w = useWallet();
  const assets = useAssets();
  const since = useSince(w.balancesAt);
  const [spin, setSpin] = useState(false);
  const empty = assets !== null && assets.every((a) => BigInt(a.amount) === 0n);
  return (
    <Tray className="flex flex-col">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <H2>Your assets</H2>
          <p className="mt-1 text-body-regular text-text-secondary">Live tracking your wallet</p>
        </div>
        <div className="flex items-center gap-2 text-body-regular text-text-secondary">
          {since !== null && <span className="num">Updated {since < 60 ? `${since} sec` : `${Math.floor(since / 60)} min`}</span>}
          <button type="button" aria-label="Refresh balances" onClick={() => { setSpin(true); void w.reloadBalances().catch(() => {}).finally(() => setSpin(false)); }} className="grid size-9 place-items-center rounded-full bg-app-tile text-foreground-icon-primary hover:bg-background-primary-hover"><RiRefreshLine className={cx("size-[18px]", spin && "animate-spin")} /></button>
        </div>
      </div>
      {!assets ? (
        <div className="grid flex-1 grid-cols-2 gap-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[108px] rounded-[20px]" />)}</div>
      ) : empty ? (
        <div className="flex flex-1 items-center rounded-[20px] bg-app-tile">
          <Empty icon={RiInboxLine} title="Empty" text="Use Receive to deposit SOL or any SPL token from any wallet or exchange." action={<button type="button" onClick={w.receive} className="rounded-full bg-accent-500 px-4 py-2 text-body-medium text-white hover:bg-accent-600">Receive</button>} />
        </div>
      ) : (
        <ul className="assets grid flex-1 grid-cols-2 content-start gap-3">
          {assets.slice(0, 4).map((t) => (
            <li key={t.mint} className="min-w-0">
              <button type="button" onClick={() => (t.mint === SOL_MINT ? w.send(SOL_MINT) : go("/trade", `?mint=${t.mint}`))} disabled={t.mint === SOL_MINT && !w.key}
                className="flex size-full min-h-[124px] min-w-0 flex-col justify-between gap-4 rounded-[20px] bg-app-tile p-3 text-left outline-none transition-colors duration-150 hover:bg-background-primary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:cursor-default disabled:hover:bg-app-tile sm:p-4"
                title={t.mint === SOL_MINT ? "Send SOL" : `Open ${t.symbol} in the terminal`}>
                <span className="flex items-center gap-2.5">
                  <TokenIcon src={t.icon} mint={t.mint} symbol={t.symbol} size={36} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body-medium text-text-primary sm:text-headline-regular" title={t.name}>{t.name}</span>
                    <span className="num block truncate text-caption-2-regular text-text-tertiary">{fromBase(t.amount, t.decimals, 4)} {t.symbol}</span>
                  </span>
                  <RiArrowRightSLine className="size-4 shrink-0 text-foreground-icon-tertiary" />
                </span>
                <span className="num truncate text-[22px] leading-7 tracking-[-0.02em] text-text-primary sm:text-[26px] sm:leading-8">{usd(t.usd, { compact: true })}</span>
              </button>
            </li>
          ))}
          {assets.length > 4 && <li className="col-span-2 text-center text-body-regular text-text-secondary">+{assets.length - 4} more in Positions below</li>}
        </ul>
      )}
    </Tray>
  );
}

function AllocationCard() {
  const assets = useAssets();
  const groups = useMemo(() => {
    const sum = (f: (a: Asset) => boolean) => (assets ?? []).filter(f).reduce((s, a) => s + (a.usd ?? 0), 0);
    const others = (assets ?? []).filter((a) => a.mint !== SOL_MINT && !STABLES.has(a.mint));
    return [
      { name: "Solana", sym: "SOL", v: sum((a) => a.mint === SOL_MINT), color: "var(--color-chart-1)" },
      { name: "Stablecoins", sym: "USDC, USDT", v: sum((a) => STABLES.has(a.mint)), color: "var(--color-chart-2)" },
      { name: "Other tokens", sym: `${others.length} token${others.length === 1 ? "" : "s"}`, v: sum((a) => a.mint !== SOL_MINT && !STABLES.has(a.mint)), color: "var(--color-chart-3)" },
    ];
  }, [assets]);
  const total = groups.reduce((s, g) => s + g.v, 0);
  return (
    <Tray className="flex flex-col">
      <div className="mb-5 flex items-start justify-between">
        <H2>Allocation</H2>
        <span className="rounded-full bg-app-tile px-3 py-1 text-caption-1-medium text-text-secondary">by USD value</span>
      </div>
      <div className="rounded-[20px] bg-app-tile p-3">
        {!assets ? <Skeleton className="h-[86px] rounded-xl" /> : total === 0 ? <div className="grid h-[86px] place-items-center rounded-xl bg-app-tray text-body-regular text-text-tertiary">No priced assets yet</div> : (
          <div className="flex gap-1.5">
            {groups.filter((g) => g.v > 0).map((g) => (
              <div key={g.name} className="min-w-[56px] transition-[flex-grow] duration-500" style={{ flexGrow: Math.max(g.v / total, 0.12) }}>
                <p className="num mb-2 border-l border-app-line pl-2 text-caption-1-medium text-text-secondary">{Math.round((g.v / total) * 100)}%</p>
                <div className="hatch h-16 rounded-xl" style={{ backgroundColor: g.color }} />
              </div>
            ))}
          </div>
        )}
      </div>
      <ul className="mt-4 flex flex-1 flex-col justify-between">
        {groups.map((g, i) => (
          <li key={g.name} className={cx("flex items-center gap-3 py-3", i > 0 && "border-t border-app-line")}>
            <span className="size-3 shrink-0 rounded-[4px]" style={{ background: g.color }} />
            <span className="min-w-0 truncate text-headline-regular text-text-primary sm:text-[19px]">{g.name} <span className="text-text-secondary">({g.sym})</span></span>
            <span className="num ml-auto text-headline-regular text-text-secondary">{total ? Math.round((g.v / total) * 100) : 0}%:</span>
            <span className="num w-[96px] text-right text-headline-medium text-text-primary">{usd(g.v, { compact: true })}</span>
          </li>
        ))}
      </ul>
    </Tray>
  );
}

function ActivityCard({ items }: { items: HistoryEvent[] | null }) {
  const w = useWallet();
  const [sort, setSort] = useState<"time" | "amount">("time");
  const tokens = useTokens((items ?? []).map((e) => e.mint));
  const rows = useMemo(() => {
    const r = (items ?? []).slice(0, 5);
    if (sort === "time") return r;
    const val = (e: HistoryEvent) => Number(e.solAmount ?? (e.mint ? 0 : e.amount) ?? 0);
    return [...r].sort((a, z) => val(z) - val(a));
  }, [items, sort]);
  const exportCsv = async () => {
    const id = toast.info("Preparing CSV…", { duration: Infinity });
    try {
      const all: HistoryEvent[] = [];
      let before: number | undefined;
      for (let i = 0; i < 20; i++) { const r = await api.history(w.vault!.address, { limit: 100, before }); all.push(...r.items); if (r.next === null) break; before = r.next; }
      const toks: Record<string, Awaited<ReturnType<typeof api.token>>> = {};
      for (const m of [...new Set(all.map((e) => e.mint).filter((x): x is string => !!x))]) { try { toks[m] = await api.token(m); } catch { /* unknown token */ } }
      download(`enshrinc-history-${w.vault!.address.slice(0, 6)}.csv`, eventsCsv(all, toks));
      toast.update(id, { title: "CSV downloaded", description: `${all.length} operations.`, status: "success", duration: 4000 });
    } catch (e) { toast.update(id, { title: "Export failed", description: errorText(e), status: "error", duration: 6000 }); }
  };
  return (
    <Tray className="flex flex-col">
      <div className="mb-5 flex items-center justify-between">
        <H2>Recent activity</H2>
        <Dropdown>
          <DropdownTrigger aria-label="Activity menu" className="grid size-9 place-items-center rounded-full text-foreground-icon-primary hover:bg-app-tile"><RiMoreFill className="size-5" /></DropdownTrigger>
          <DropdownPopover aria-label="Activity menu" className="w-48 p-1.5" placement="bottom end">
            <DropdownItem onSelect={() => go("/history")} className="px-2 py-1.5 text-body-medium text-text-primary">All history</DropdownItem>
            <DropdownItem onSelect={() => void exportCsv()} className="px-2 py-1.5 text-body-medium text-text-primary">Export CSV</DropdownItem>
          </DropdownPopover>
        </Dropdown>
      </div>
      {!items ? <Skeleton className="h-60 rounded-[20px]" /> : items.length === 0 ? <Empty icon={RiInboxLine} title="No activity yet." text="Deposits, withdrawals, trades and key changes appear here." /> : (
        <>
          <div className="grid grid-cols-[1fr_auto_80px] gap-3 border-b border-app-line pb-3 text-body-regular text-text-secondary">
            <button type="button" className="flex items-center gap-1 text-left" aria-pressed={sort === "time"} onClick={() => setSort("time")}>Operation <RiExpandUpDownFill className="size-3.5" /></button>
            <button type="button" className="flex items-center gap-1" aria-pressed={sort === "amount"} onClick={() => setSort("amount")}>Amount <RiExpandUpDownFill className="size-3.5" /></button>
            <span className="text-right">Status</span>
          </div>
          <ul className="flex-1">
            {rows.map((e) => {
              const I = KIND_ICON(e);
              const sym = eventSym(e, tokens);
              return (
                <li key={e.id} className="grid grid-cols-[1fr_auto_80px] items-center gap-3 border-b border-app-line py-3.5 last:border-0">
                  <span className="flex min-w-0 items-center gap-3">
                    <span className={cx("grid size-10 shrink-0 place-items-center rounded-full", KIND_TONE(e))}><I className="size-5" /></span>
                    <span className="min-w-0">
                      <span className="block truncate text-headline-regular text-text-primary">{eventTitle(e, sym)}</span>
                      <span className="block truncate text-body-regular text-text-tertiary">{ago(e.time)}{e.sessionKey ? ` · key ${short(e.sessionKey)}` : ""}</span>
                    </span>
                  </span>
                  <span className="num max-w-[120px] truncate text-right text-headline-regular text-text-primary">{eventAmount(e, tokens).main.split(" ")[0]}</span>
                  <a href={explorer(w.cfg.network, "tx", e.signature)} target="_blank" rel="noopener noreferrer" className={cx("justify-self-end text-body-medium hover:underline", e.ok ? "text-up" : "text-down")}>{e.ok ? "Confirmed" : "Failed"}</a>
                </li>
              );
            })}
          </ul>
          <button type="button" onClick={() => go("/history")} className="mt-2 self-start text-body-medium text-accent-600 hover:text-accent-700">All history →</button>
        </>
      )}
    </Tray>
  );
}

function usePriceLines(mints: string[]) {
  const [lines, setLines] = useState<Record<string, number[]>>({});
  const key = mints.slice(0, 8).join(",");
  useEffect(() => {
    let live = true;
    for (const m of key.split(",").filter(Boolean)) api.chart(m, "24h").then((r) => live && setLines((x) => ({ ...x, [m]: r.candles.map((c) => c[4]) })), () => {});
    return () => { live = false; };
  }, [key]);
  return lines;
}

function PositionsCard({ positions }: { positions: Position[] | null }) {
  const w = useWallet();
  const [q, setQ] = useState("");
  const list = (positions ?? []).filter((p) => p.mint !== SOL_MINT && BigInt(p.amount) > 0n);
  const tokens = useTokens(list.filter((p) => !p.symbol).map((p) => p.mint));
  const lines = usePriceLines(list.map((p) => p.mint));
  const solUsd = w.balances?.sol.priceUsd ?? null;
  const symOf = (p: Position) => p.symbol ?? tokens[p.mint]?.symbol ?? short(p.mint);
  const rows = list.filter((p) => (symOf(p) + " " + (tokens[p.mint]?.name ?? "") + " " + p.mint).toLowerCase().includes(q.trim().toLowerCase()));
  const solTxt = (l: number) => (solUsd ? usd((l / 1e9) * solUsd) : `${sol(Math.round(l))} SOL`);
  return (
    <Tray className="flex min-w-0 flex-col">
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <H2 className="mr-auto">Positions</H2>
        <label className="flex h-10 items-center gap-2 rounded-full px-3 text-body-regular text-text-secondary focus-within:bg-app-tile">
          <RiSearchLine className="size-5" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search positions" className="w-28 bg-transparent text-text-primary outline-none placeholder:text-text-secondary" />
        </label>
      </div>
      <div className="min-w-0 overflow-x-auto rounded-[20px] bg-app-tile">
        <table className="w-full min-w-[720px] text-left">
          <thead>
            <tr className="border-b border-app-line text-headline-regular text-text-secondary">
              <th className="py-4 pl-5 font-normal">Token</th>
              <th className="py-4 font-normal">Value</th>
              <th className="py-4 font-normal">Unrealized</th>
              <th className="py-4 font-normal">Realized</th>
              <th className="py-4 font-normal">Price, 24h</th>
              <th className="border-l border-app-line py-4 pl-6 pr-5 font-normal">Action</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const sym = symOf(p);
              const name = tokens[p.mint]?.name ?? sym;
              const un = p.unrealizedPnlLamports;
              return (
                <tr key={p.mint} className="border-b border-app-line last:border-0">
                  <td className="py-3.5 pl-5">
                    <button type="button" onClick={() => go("/trade", `?mint=${p.mint}`)} className="flex items-center gap-3 text-left">
                      <TokenIcon src={p.icon ?? tokens[p.mint]?.icon} mint={p.mint} symbol={sym} size={44} />
                      <span className="min-w-0">
                        <span className="block max-w-[170px] truncate text-headline-regular text-text-primary" title={name}>{name}</span>
                        <span className="num block text-body-regular text-text-tertiary">{fromBase(p.amount, p.decimals, 2)} {sym}</span>
                      </span>
                    </button>
                  </td>
                  <td className="num py-3.5 text-headline-regular text-text-primary">{p.valueLamports === null ? "—" : solTxt(p.valueLamports)}</td>
                  <td className={cx("num py-3.5 text-headline-regular", un === null ? "text-text-tertiary" : un >= 0 ? "text-up" : "text-down")}>{un === null ? "—" : p.costBasisLamports > 0 ? `${un >= 0 ? "+" : ""}${((un / p.costBasisLamports) * 100).toFixed(1)}%` : solTxt(un)}</td>
                  <td className={cx("num py-3.5 text-headline-regular", p.realizedPnlLamports > 0 ? "text-up" : p.realizedPnlLamports < 0 ? "text-down" : "text-text-primary")}>{p.realizedPnlLamports ? `${p.realizedPnlLamports > 0 ? "+" : "−"}${solTxt(Math.abs(p.realizedPnlLamports))}` : "—"}</td>
                  <td className="py-3.5">{lines[p.mint] ? <Spark data={lines[p.mint]} /> : <span className="text-text-tertiary">—</span>}</td>
                  <td className="border-l border-app-line py-3.5 pl-6 pr-5">
                    <Dropdown>
                      <DropdownTrigger aria-label={`Actions for ${sym}`} className="grid size-9 place-items-center rounded-full text-foreground-icon-primary hover:bg-app-tray"><RiMore2Fill className="size-5 rotate-90" /></DropdownTrigger>
                      <DropdownPopover aria-label="Position actions" className="w-48 p-1.5" placement="bottom end">
                        {[25, 50, 100].map((x) => (
                          <DropdownItem key={x} onSelect={() => go("/trade", `?mint=${p.mint}&sell=${x}`)} className="px-2 py-1.5 text-body-medium text-text-primary">Sell {x}%…</DropdownItem>
                        ))}
                        <DropdownItem onSelect={() => go("/trade", `?mint=${p.mint}`)} className="px-2 py-1.5 text-body-medium text-text-primary">Open in terminal</DropdownItem>
                        {w.key && <DropdownItem onSelect={() => w.send(p.mint)} className="px-2 py-1.5 text-body-medium text-text-primary">Withdraw…</DropdownItem>}
                      </DropdownPopover>
                    </Dropdown>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!positions ? <Skeleton className="m-4 h-24" /> : rows.length === 0 && <Empty icon={RiArrowUpDownLine} title={q ? "No position matches." : "No positions yet."} text={q ? undefined : "Buy a token in the terminal and it shows up here."} />}
      </div>
    </Tray>
  );
}

export default function Home() {
  const w = useWallet();
  const v = w.vault!.address;
  const [recent, setRecent] = useState<HistoryEvent[] | null>(null);
  const [positions, setPositions] = useState<Position[] | null>(null);
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  usePoll(() => {
    w.reloadBalances().then(() => setErr(null), (e) => setErr(errorText(e)));
    api.history(v, { limit: 6 }).then((h) => setRecent(h.items), () => setRecent((r) => r ?? []));
    api.positions(v).then((r) => setPositions(r.positions), () => setPositions((p) => p ?? []));
    api.sessions(v).then((r) => setSessions(r.items), () => setSessions((s) => s ?? []));
  }, 15_000, [v]);
  return (
    <div className="screen-in">
      <Greeting positions={positions} sessions={sessions} />
      <Panel>
        {err && !w.offline && <Callout tone="error" className="mb-4">{err}</Callout>}
        <div className="grid gap-4 lg:grid-cols-3">
          <BalanceCard />
          <AssetsCard />
          <AllocationCard />
          <ActivityCard items={recent} />
          <div className="min-w-0 lg:col-span-2"><PositionsCard positions={positions} /></div>
        </div>
      </Panel>
    </div>
  );
}
