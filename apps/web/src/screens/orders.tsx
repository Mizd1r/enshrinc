/* Limit / TP-SL orders (hidden update "orders"): the order forms in the trade panel and the order
   lists (active with cancel, done in history). Orders fill on the server with a session key the
   owner trusted to it; that key still trades only under its on-chain rules and can never withdraw. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { RiCloseLine, RiExternalLinkLine, RiKey2Line, RiShieldKeyholeLine, RiTimerLine, RiInformationLine, RiListCheck3 } from "@remixicon/react";
import { cx } from "@/utils/cx";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { Select, SelectItem } from "@/components/base/select/select";
import { Slider } from "@/components/base/slider/slider";
import { Button } from "@/components/base/buttons/button";
import { Skeleton } from "@/components/base/skeleton/skeleton";
import { toast } from "@/components/base/toast/toast";
import { useWallet } from "../lib/wallet.tsx";
import { api, errorText, type NewOrder, type Order, type OrderKind, type Session, type TokenInfo } from "../lib/api.ts";
import { sessionKeys } from "../lib/sessions.ts";
import { useSessions } from "../lib/useSessions.ts";
import { useTokens } from "../lib/tokens.ts";
import { ago, explorer, fromBase, price, short, sol, toBase } from "../lib/format.ts";
import { go } from "../lib/router.ts";
import { Callout, Empty, H2, Row, Tray, usePoll } from "../ui/kit.tsx";

export const KIND_LABEL: Record<OrderKind, string> = { limit_buy: "Limit buy", take_profit: "Take profit", stop_loss: "Stop loss", trailing_stop: "Trailing stop" };
const STATUS_LABEL: Record<Order["status"], string> = { active: "Waiting", executing: "Filling…", filled: "Filled", cancelled: "Cancelled", failed: "Failed", expired: "Expired" };
const LIFETIMES = [["86400", "1 day"], ["604800", "7 days"], ["2592000", "30 days"]] as const;

/** Trusted keys of the vault (the server may fill orders with them). */
export function useTrustedKeys() {
  const w = useWallet();
  const v = w.vault!.address;
  const [keys, setKeys] = useState<string[] | null>(null);
  const reload = useCallback(() => api.orders.keys(v).then((r) => setKeys(r.keys.map((k) => k.key)), () => setKeys((p) => p ?? [])), [v]);
  useEffect(() => { void reload(); }, [reload]);
  return { keys, reload };
}

/** A typed number that is either an exact USD price or a % distance from the current price. */
function TriggerInput({ id, label, unit, setUnit, value, setValue, current, dir, hint }: {
  id: string; label: string; unit: "pct" | "usd"; setUnit(u: "pct" | "usd"): void; value: string; setValue(v: string): void; current: number | null; dir: 1 | -1; hint?: string;
}) {
  const n = Number(value);
  const target = !value || !(n > 0) ? null : unit === "usd" ? n : current === null ? null : current * (1 + (dir * n) / 100);
  return (
    <div className="rounded-[20px] bg-app-tile p-4">
      <div className="flex items-center justify-between gap-2 text-body-regular">
        <label htmlFor={id} className="text-text-secondary">{label}</label>
        <span className="num truncate text-text-tertiary">Now {price(current)}</span>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <input id={id} value={value} onChange={(e) => setValue(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal" placeholder={unit === "pct" ? (dir > 0 ? "50" : "20") : "0.0"}
          className="num w-full min-w-0 bg-transparent text-[28px] leading-[36px] tracking-[-0.02em] text-text-primary outline-none placeholder:text-text-placeholder" />
        <SegmentedControl aria-label={`${label} unit`} selectedKeys={[unit]} onSelectionChange={(k) => { const x = [...k][0]; if (x) { setUnit(x as "pct" | "usd"); setValue(""); } }}>
          <SegmentedControlItem id="pct">{dir > 0 ? "+%" : "−%"}</SegmentedControlItem>
          <SegmentedControlItem id="usd">$</SegmentedControlItem>
        </SegmentedControl>
      </div>
      <p className="mt-1.5 text-caption-1-regular text-text-tertiary">{target !== null ? `Fires at ${price(target)}${hint ? ` · ${hint}` : ""}` : hint ?? " "}</p>
    </div>
  );
}

function trigger(unit: "pct" | "usd", v: string): Pick<NewOrder, "triggerPrice" | "triggerPct"> | null {
  const n = Number(v);
  if (!v || !(n > 0) || !Number.isFinite(n)) return null;
  return unit === "usd" ? { triggerPrice: n } : { triggerPct: n };
}

/** The key picker plus the one-time "let the server fill orders with this key" step. */
function OrderKey({ usable, label, keyId, setKeyId, trusted, onTrusted }: {
  usable: Session[]; label(pub: string): string; keyId: string | null; setKeyId(k: string): void; trusted: string[] | null; onTrusted(): void;
}) {
  const w = useWallet();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = usable.find((s) => s.key === keyId) ?? null;
  const allow = async () => {
    if (!key) return;
    setBusy(true); setErr(null);
    try {
      const secret = await sessionKeys.export(key.key, w.vault!.address);
      await api.orders.trustKey(w.vault!.address, secret);
      toast.success("Orders can fill with this key.", { description: "It still trades only under its own rules and can never withdraw." });
      onTrusted();
    } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <div className="rounded-[20px] bg-app-tile p-4">
      <Select label="Session key" selectedKey={keyId ?? ""} onSelectionChange={(k) => setKeyId(String(k))} triggerClassName="w-full" popoverClassName="w-(--trigger-width)" className="gap-1.5">
        {usable.map((s) => <SelectItem key={s.key} id={s.key} textValue={label(s.key)}><span className="flex w-full min-w-0 items-center gap-2"><RiKey2Line className="size-4 shrink-0 text-foreground-icon-secondary" /><span className="truncate">{label(s.key)}</span><span className="ml-auto shrink-0 text-caption-1-regular text-text-tertiary">{trusted?.includes(s.key) ? "orders on" : `${sol(s.rules.perTradeLamports, 2)} SOL / trade`}</span></span></SelectItem>)}
      </Select>
      {key && trusted && !trusted.includes(key.key) && (
        <div className="mt-3 flex flex-col gap-2">
          <p className="flex gap-2 text-body-regular text-text-secondary"><RiShieldKeyholeLine className="mt-0.5 size-5 shrink-0 text-foreground-icon-secondary" />
            <span>Orders fill while this app is closed, so Enshrinc keeps a sealed copy of this key on its server. It can still only trade inside your wallet under its rules ({sol(key.rules.perTradeLamports, 2)} SOL per trade, {sol(key.rules.dailyLamports, 2)} SOL a day) and can never withdraw. A separate key with small limits is best. Remove it any time.</span></p>
          <Button className="self-start" disabled={busy} onClick={() => void allow()}>{busy ? "Saving…" : "Use this key for orders"}</Button>
          {err && <Callout tone="error">{err}</Callout>}
        </div>
      )}
    </div>
  );
}

/** Limit and TP/SL forms. `mode` comes from the Market / Limit / TP-SL tabs. */
export function OrderPanel({ token, mode, onPlaced }: { token: TokenInfo; mode: "limit" | "tpsl"; onPlaced(): void }) {
  const w = useWallet();
  const { items, local } = useSessions();
  const { keys: trusted, reload: reloadTrusted } = useTrustedKeys();
  const usable = useMemo(() => (items ?? []).filter((s) => !s.expired && (local.some((l) => l.pubkey === s.key) || trusted?.includes(s.key))), [items, local, trusted]);
  const [keyId, setKeyId] = useState<string | null>(null);
  const key = usable.find((s) => s.key === keyId) ?? usable.find((s) => trusted?.includes(s.key)) ?? usable[0] ?? null;
  const label = (pub: string) => local.find((l) => l.pubkey === pub)?.label ?? short(pub);
  const [amt, setAmt] = useState("");
  const [sellPct, setSellPct] = useState(100);
  const [unit, setUnit] = useState<"pct" | "usd">("pct");
  const [lim, setLim] = useState("");
  const [tpUnit, setTpUnit] = useState<"pct" | "usd">("pct");
  const [tp, setTp] = useState("");
  const [slUnit, setSlUnit] = useState<"pct" | "usd">("pct");
  const [sl, setSl] = useState("");
  const [sub, setSub] = useState<"tpsl" | "trail">("tpsl");
  const [trail, setTrail] = useState("15");
  const [slip, setSlip] = useState<number | null>(null);
  const [life, setLife] = useState("604800");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (key && slip === null) setSlip(Math.min(3, key.rules.maxSlippageBps / 100)); }, [key, slip]);
  useEffect(() => setErr(null), [mode, sub, keyId]);

  const holding = w.balances?.tokens.find((x) => x.mint === token.mint);
  const solFree = w.balances ? BigInt(w.balances.sol.lamports) : 0n;
  const slipBps = Math.round((slip ?? 0) * 100);
  const isTrusted = !!key && !!trusted?.includes(key.key);

  let problem: string | null = null;
  let lamports: bigint | null = null;
  if (mode === "limit") {
    if (amt) { try { lamports = toBase(amt, 9); } catch (e) { problem = (e as Error).message; } }
    if (lamports !== null && key && lamports > BigInt(key.rules.perTradeLamports)) problem = `Above this key's per-trade limit (${sol(key.rules.perTradeLamports)} SOL)`;
    else if (lamports !== null && lamports > solFree) problem = `More than the wallet holds now (${sol(solFree)} SOL); it must be there when the order fills`;
  }
  if (key && key.rules.mode === "allowlist" && !key.rules.mints.includes(token.mint)) problem = "This token is not on the key's allowed list";
  if (key && slipBps > key.rules.maxSlippageBps) problem = `Slippage is above the key's maximum (${(key.rules.maxSlippageBps / 100).toFixed(1)}%)`;
  const noHolding = mode === "tpsl" && !holding;

  const canPlace = !!key && isTrusted && !problem && !busy && !w.cfg.pause.trading && (
    mode === "limit" ? lamports !== null && lamports > 0n && !!trigger(unit, lim)
      : !noHolding && (sub === "trail" ? Number(trail) >= 0.5 && Number(trail) <= 90 : !!(trigger(tpUnit, tp) || trigger(slUnit, sl))));

  const place = async () => {
    if (!key) return;
    setBusy(true); setErr(null);
    const common = { vault: w.vault!.address, sessionKey: key.key, mint: token.mint, slippageBps: slipBps, expiresInSec: Number(life) };
    try {
      if (mode === "limit") {
        await api.orders.create({ ...common, kind: "limit_buy", amount: lamports!.toString(), ...trigger(unit, lim)! });
        toast.success("Limit buy placed.", { description: `Buys ${sol(lamports!)} SOL of ${token.symbol} when the price reaches your level.` });
        setAmt(""); setLim("");
      } else if (sub === "trail") {
        await api.orders.create({ ...common, kind: "trailing_stop", sellBps: sellPct * 100, trailBps: Math.round(Number(trail) * 100) });
        toast.success("Trailing stop placed.", { description: `Sells ${sellPct}% of ${token.symbol} if the price falls ${trail}% from its high.` });
      } else {
        const t = trigger(tpUnit, tp), s = trigger(slUnit, sl);
        let first: Order | null = null;
        if (t) first = await api.orders.create({ ...common, kind: "take_profit", sellBps: sellPct * 100, ...t });
        if (s) await api.orders.create({ ...common, kind: "stop_loss", sellBps: sellPct * 100, ...s, ...(first ? { ocoWith: first.id } : {}) });
        toast.success(t && s ? "Take profit and stop loss placed." : t ? "Take profit placed." : "Stop loss placed.", { description: t && s ? "Whichever fills first cancels the other." : undefined });
        setTp(""); setSl("");
      }
      onPlaced();
    } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };

  if (!items || trusted === null) return <Skeleton className="h-80 rounded-[20px]" />;
  if (usable.length === 0) return (
    <div className="rounded-[20px] bg-app-tile p-4">
      <p className="text-body-medium text-text-primary">Orders need a session key</p>
      <p className="mt-1 text-body-regular text-text-secondary">Create a key with small limits for orders. It trades inside your wallet and can never withdraw.</p>
      <Button className="mt-3" leadingIcon={RiKey2Line} onClick={() => go("/keys")}>Create a session key</Button>
    </div>
  );

  return (
    <div className="flex flex-col gap-4">
      {mode === "limit" ? (
        <>
          <div className="rounded-[20px] bg-app-tile p-4">
            <div className="flex items-center justify-between gap-2 text-body-regular">
              <label htmlFor="order-amount" className="text-text-secondary">Buy with (SOL)</label>
              <span className="num truncate text-text-tertiary">Wallet: {sol(solFree)} SOL</span>
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <input id="order-amount" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal" placeholder="0.0"
                className="num w-full min-w-0 bg-transparent text-[36px] leading-[44px] tracking-[-0.03em] text-text-primary outline-none placeholder:text-text-placeholder" />
              <span className="shrink-0 text-headline-medium text-text-secondary">SOL</span>
            </div>
            <div className="mt-3 grid grid-cols-4 gap-2">
              {["0.05", "0.1", "0.5", "1"].map((p) => (
                <button type="button" key={p} onClick={() => setAmt(p)} className={cx("h-9 rounded-full text-body-medium transition-colors duration-150", amt === p ? "bg-app-ink text-app-panel" : "bg-app-tray text-text-primary hover:bg-background-primary-hover")}>{p} SOL</button>
              ))}
            </div>
          </div>
          <TriggerInput id="limit-price" label="Buy when price drops to" unit={unit} setUnit={setUnit} value={lim} setValue={setLim} current={token.priceUsd} dir={-1} />
        </>
      ) : (
        <>
          <SegmentedControl aria-label="Exit type" selectedKeys={[sub]} onSelectionChange={(k) => { const x = [...k][0]; if (x) setSub(x as "tpsl" | "trail"); }} className="w-full [&>*]:flex-1">
            <SegmentedControlItem id="tpsl">Take profit / Stop loss</SegmentedControlItem>
            <SegmentedControlItem id="trail">Trailing stop</SegmentedControlItem>
          </SegmentedControl>
          <div className="rounded-[20px] bg-app-tile p-4">
            <div className="flex items-center justify-between gap-2 text-body-regular">
              <span className="text-text-secondary">Sell</span>
              <span className="num truncate text-text-tertiary">Holding: {fromBase(holding?.amount ?? "0", token.decimals)} {token.symbol}</span>
            </div>
            <div className="mt-3 grid grid-cols-4 gap-2" role="radiogroup" aria-label="Share of the holding to sell">
              {[25, 50, 75, 100].map((p) => (
                <button type="button" role="radio" aria-checked={sellPct === p} key={p} onClick={() => setSellPct(p)} className={cx("h-9 rounded-full text-body-medium transition-colors duration-150", sellPct === p ? "bg-app-ink text-app-panel" : "bg-app-tray text-text-primary hover:bg-background-primary-hover")}>{p}%</button>
              ))}
            </div>
            <p className="mt-2 text-caption-1-regular text-text-tertiary">Of what you hold when the order fills.</p>
          </div>
          {sub === "tpsl" ? (
            <>
              <TriggerInput id="tp-price" label="Take profit at" unit={tpUnit} setUnit={setTpUnit} value={tp} setValue={setTp} current={token.priceUsd} dir={1} hint="optional" />
              <TriggerInput id="sl-price" label="Stop loss at" unit={slUnit} setUnit={setSlUnit} value={sl} setValue={setSl} current={token.priceUsd} dir={-1} hint="optional" />
            </>
          ) : (
            <div className="rounded-[20px] bg-app-tile p-4">
              <div className="mb-2 flex justify-between text-body-regular"><span className="text-text-secondary">Sell when price falls from its high by</span><span className="num text-text-primary">{trail}%</span></div>
              <Slider aria-label="Trailing distance (%)" minValue={1} maxValue={50} step={1} value={Number(trail) || 1} onChange={(v) => setTrail(String(v))} />
              <p className="mt-2 text-caption-1-regular text-text-tertiary">Now {price(token.priceUsd)} → stop at {price(token.priceUsd === null ? null : token.priceUsd * (1 - Number(trail) / 100))}, moving up with the price.</p>
            </div>
          )}
        </>
      )}

      <OrderKey usable={usable} label={label} keyId={key?.key ?? null} setKeyId={setKeyId} trusted={trusted} onTrusted={() => void reloadTrusted()} />

      {key && (
        <div className="rounded-[20px] bg-app-tile p-4">
          <div className="mb-2 flex justify-between text-body-regular"><span className="text-text-secondary">Slippage</span><span className="num text-text-primary">{(slip ?? 0).toFixed(1)}% <span className="text-text-tertiary">· key max {(key.rules.maxSlippageBps / 100).toFixed(1)}%</span></span></div>
          <Slider aria-label="Slippage (%)" minValue={0.5} maxValue={Math.max(key.rules.maxSlippageBps / 100, 20)} step={0.5} value={slip ?? 0} onChange={(v) => setSlip(v as number)} />
          <div className="mt-3 flex items-center justify-between gap-2 text-body-regular">
            <span className="flex items-center gap-1.5 text-text-secondary"><RiTimerLine className="size-4" />Cancel if not filled in</span>
            <SegmentedControl aria-label="Order lifetime" selectedKeys={[life]} onSelectionChange={(k) => { const x = [...k][0]; if (x) setLife(String(x)); }}>
              {LIFETIMES.map(([v, l]) => <SegmentedControlItem key={v} id={v}>{l}</SegmentedControlItem>)}
            </SegmentedControl>
          </div>
        </div>
      )}

      {noHolding && <Callout tone="info">You don't hold {token.symbol} yet. Buy first, then set take profit / stop loss.</Callout>}
      {problem && <Callout tone="warn">{problem}</Callout>}
      {err && <Callout tone="error">{err}</Callout>}

      <button type="button" disabled={!canPlace} onClick={() => void place()}
        className={cx("flex h-16 items-center justify-center gap-2 rounded-full text-[18px] transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-45", mode === "limit" ? "bg-accent-500 text-white hover:bg-accent-600" : "bg-app-ink text-app-panel hover:opacity-90")}>
        <RiListCheck3 className="size-5" />
        {w.cfg.pause.trading ? "Trading is paused" : busy ? "Placing…" : mode === "limit" ? "Place limit buy" : sub === "trail" ? "Place trailing stop" : "Place order"}
      </button>
      <p className="flex items-center gap-1.5 text-caption-1-regular text-text-tertiary"><RiInformationLine className="size-4 shrink-0" />Prices in USD. Fills at the market when the price is reached, within your slippage; the key's rules are checked again then.</p>
    </div>
  );
}

function trig(o: Order) {
  if (o.kind === "trailing_stop") return `${((o.trailBps ?? 0) / 100).toFixed(1)}% below high${o.stopPrice !== null ? ` · stop ${price(o.stopPrice)}` : ""}`;
  return `${o.kind === "take_profit" ? "≥" : "≤"} ${price(o.triggerPrice)}`;
}

/** Orders of the wallet: active ones with Cancel, or done ones (filled / cancelled / failed / expired). */
export function OrdersList({ mint, which = "active", tick = 0, title }: { mint?: string; which?: "active" | "done"; tick?: number; title?: string }) {
  const w = useWallet();
  const v = w.vault!.address;
  const [items, setItems] = useState<Order[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = () => api.orders.list(v, which).then((r) => { setItems(r.items); setErr(null); }, (e) => { setErr(errorText(e)); setItems((p) => p ?? []); });
  usePoll(() => { void load(); }, which === "active" ? 5_000 : 15_000, [v, which, tick]);
  const shown = (items ?? []).filter((o) => !mint || o.mint === mint);
  const tokens = useTokens(shown.map((o) => o.mint));
  const cancel = async (o: Order) => {
    setBusy(o.id);
    try { await api.orders.cancel(o.id); toast.success("Order cancelled."); await load(); } catch (e) { toast.error(errorText(e)); } finally { setBusy(null); }
  };
  return (
    <Tray>
      <H2>{title ?? (which === "active" ? "Open orders" : "Order history")}</H2>
      {err && <Callout tone="error">{err}</Callout>}
      {!items ? <Skeleton className="h-24 rounded-[20px]" /> : shown.length === 0 ? (
        <div className="rounded-[20px] bg-app-tile"><Empty icon={RiListCheck3} title={which === "active" ? "No open orders" : "No orders yet"} text={which === "active" ? "Limit buys, take profits and stop losses you place show up here." : undefined} /></div>
      ) : (
        <ul className="flex flex-col gap-2">
          {shown.map((o) => {
            const t = tokens[o.mint];
            const sym = t?.symbol ?? short(o.mint);
            const size = o.side === "buy" ? `${sol(o.amount ?? "0")} SOL` : o.amount ? `${fromBase(o.amount, t?.decimals ?? 0)} ${sym}` : `${(o.sellBps ?? 10_000) / 100}% of ${sym}`;
            return (
              <li key={o.id} className="rounded-[20px] bg-app-tile p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-body-medium text-text-primary">
                      <span className={o.side === "buy" ? "text-up" : o.kind === "stop_loss" || o.kind === "trailing_stop" ? "text-down" : "text-text-primary"}>{KIND_LABEL[o.kind]}</span>
                      {!mint && <button type="button" className="ml-2 underline-offset-2 hover:underline" onClick={() => go("/trade", `?mint=${o.mint}`)}>{sym}</button>}
                      {o.groupId && <span className="ml-2 text-caption-1-regular text-text-tertiary">pair</span>}
                    </p>
                    <p className="num mt-0.5 truncate text-caption-1-regular text-text-secondary">{size} · {trig(o)}</p>
                  </div>
                  {o.status === "active" ? (
                    <button type="button" aria-label={`Cancel ${KIND_LABEL[o.kind]} ${sym}`} disabled={busy === o.id} onClick={() => void cancel(o)}
                      className="flex h-9 shrink-0 items-center gap-1 rounded-full bg-app-tray px-3 text-body-medium text-text-primary hover:bg-background-primary-hover disabled:opacity-50">
                      <RiCloseLine className="size-4" />{busy === o.id ? "…" : "Cancel"}
                    </button>
                  ) : (
                    <span className={cx("shrink-0 rounded-full px-2.5 py-1 text-caption-1-medium", o.status === "filled" ? "bg-up-soft text-up" : o.status === "failed" ? "bg-down-soft text-down" : "bg-app-tray text-text-secondary")}>{STATUS_LABEL[o.status]}</span>
                  )}
                </div>
                {o.status === "filled" && (
                  <div className="mt-2 divide-y divide-app-line">
                    <Row k="Filled at" v={price(o.fillPrice)} />
                    {o.outAmount && <Row k={o.side === "buy" ? "Got" : "Got (quoted)"} v={o.side === "buy" ? `${fromBase(o.outAmount, t?.decimals ?? 0)} ${sym}` : `${sol(o.outAmount)} SOL`} />}
                  </div>
                )}
                {o.error && o.status !== "filled" && <p className="mt-2 text-caption-1-regular text-text-secondary">{o.status === "active" ? `Retrying: ${o.error}` : o.error}</p>}
                <p className="mt-2 flex items-center gap-3 text-caption-1-regular text-text-tertiary">
                  <span>{o.status === "active" ? `Placed ${ago(o.createdAt)} · until ${new Date(o.expiresAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : ago(o.createdAt)}</span>
                  {o.signature && <a className="inline-flex items-center gap-1 underline-offset-2 hover:underline" href={explorer(w.cfg.network, "tx", o.signature)} target="_blank" rel="noopener noreferrer">Transaction <RiExternalLinkLine className="size-3.5" /></a>}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </Tray>
  );
}

/** Keys the server may fill orders with, each removable (Keys page). */
export function TrustedKeys() {
  const w = useWallet();
  const { keys, reload } = useTrustedKeys();
  const { local } = useSessions();
  const [busy, setBusy] = useState<string | null>(null);
  const tgOn = !!w.cfg.features.tgbot;
  const [tg, setTg] = useState<{ bot: string | null; chats: { key: string; username: string | null }[] } | null>(null);
  const [tgLink, setTgLink] = useState<{ key: string; url: string } | null>(null);
  const reloadTg = useCallback(() => { if (tgOn) api.tg.links(w.vault!.address).then(setTg, () => setTg(null)); }, [tgOn, w.vault]);
  useEffect(() => { reloadTg(); }, [reloadTg]);
  if (!keys?.length) return null;
  const forget = async (k: string) => {
    if (!confirm("Remove this key from the server? Its open orders are cancelled and Telegram chats using it are disconnected. The key keeps working in this browser.")) return;
    setBusy(k);
    try { await api.orders.forgetKey(w.vault!.address, k); toast.success("Key removed from the server; its orders are cancelled."); await reload(); reloadTg(); } catch (e) { toast.error(errorText(e)); } finally { setBusy(null); }
  };
  const connect = async (k: string) => {
    setBusy(k);
    try { const r = await api.tg.link(w.vault!.address, k); setTgLink({ key: k, url: r.url }); } catch (e) { toast.error(errorText(e)); } finally { setBusy(null); }
  };
  const disconnect = async () => {
    if (!confirm("Disconnect Telegram? The chat can no longer trade.")) return;
    try { await api.tg.unlink(w.vault!.address); toast.success("Telegram disconnected."); setTgLink(null); reloadTg(); } catch (e) { toast.error(errorText(e)); }
  };
  return (
    <Callout tone="info">
      <p className="text-body-medium">Keys used for orders{tgOn ? " and Telegram" : ""}</p>
      <p className="mt-0.5">The server keeps a sealed copy of these keys to fill your orders{tgOn ? " and trade from Telegram" : ""}. They trade only under their rules and can never withdraw.</p>
      <ul className="mt-2 flex flex-col gap-1.5">
        {keys.map((k) => {
          const chat = tg?.chats.find((c) => c.key === k);
          return (
            <li key={k} className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5"><RiKey2Line className="size-4 shrink-0" /><span className="truncate">{local.find((l) => l.pubkey === k)?.label ?? short(k)}</span>
                {chat && <span className="shrink-0 text-xs opacity-80">· Telegram{chat.username ? ` @${chat.username}` : ""}</span>}</span>
              <span className="flex shrink-0 items-center gap-3">
                {tgOn && tg?.bot && !chat && <button type="button" disabled={busy === k} onClick={() => void connect(k)} className="underline underline-offset-2 disabled:opacity-50">Connect Telegram</button>}
                <button type="button" disabled={busy === k} onClick={() => void forget(k)} className="underline underline-offset-2 disabled:opacity-50">{busy === k ? "Working…" : "Remove from server"}</button>
              </span>
            </li>
          );
        })}
      </ul>
      {tgLink && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <a href={tgLink.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium underline underline-offset-2">Open Telegram to finish <RiExternalLinkLine className="size-4" /></a>
          <span className="text-xs opacity-80">The link works once, for 10 minutes. The bot can trade with this key but can't withdraw.</span>
        </div>
      )}
      {tgOn && !!tg?.chats.length && <button type="button" onClick={() => void disconnect()} className="mt-2 underline underline-offset-2">Disconnect Telegram</button>}
    </Callout>
  );
}
