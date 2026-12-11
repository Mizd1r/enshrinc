/* Building blocks with the approved design code (grey trays holding white
   tiles, pill deltas, round icon chips), plus small app helpers. Third-party
   text (token names, symbols, links) is only ever rendered as React text nodes
   or validated https hrefs: never as HTML. */
import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { RiArrowDownSFill, RiArrowUpSFill, RiCheckLine, RiErrorWarningLine, RiFileCopyLine, RiInformationLine, RiCheckboxCircleLine, RiAlarmWarningLine } from "@remixicon/react";
import { cx } from "@/utils/cx";
import { toast } from "@/components/base/toast/toast";
import { pct } from "../lib/format.ts";
import { Mark } from "./mark.tsx";
export { Mark };

type Icon = ComponentType<{ className?: string }>;

export function Tray({ className, children, as: As = "section" }: { className?: string; children: ReactNode; as?: "section" | "div" }) {
  return <As className={cx("rounded-[28px] bg-app-tray p-4 sm:p-5", className)}>{children}</As>;
}

export function Tile({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx("rounded-[20px] bg-app-tile", className)}>{children}</div>;
}

/** Page title row used by every screen. */
export function PageHead({ title, sub, right }: { title: string; sub: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex flex-col gap-5 px-4 pb-6 pt-6 sm:px-8 sm:pb-10 sm:pt-12 lg:flex-row lg:items-end lg:justify-between">
      <div>
        <h1 className="text-[34px] font-normal leading-[1.1] tracking-[-0.025em] text-text-primary sm:text-[44px]">{title}</h1>
        <p className="mt-3 text-headline-regular text-text-secondary sm:text-[19px]">{sub}</p>
      </div>
      {right}
    </div>
  );
}

/** The white rounded panel that holds a screen's trays. */
export function Panel({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx("rounded-t-[36px] bg-app-panel px-3 pb-6 pt-3 sm:px-4 sm:pt-4 lg:rounded-[36px]", className)}>{children}</div>;
}

export function H2({ children, className }: { children: ReactNode; className?: string }) {
  return <h2 className={cx("text-[22px] leading-7 text-text-primary", className)}>{children}</h2>;
}

/** Soft pill with the change, as in the reference KPI row. */
export function Delta({ v, className }: { v: number; className?: string }) {
  const up = v >= 0;
  return <span className={cx("num inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-caption-1-medium", up ? "bg-up-soft text-up" : "bg-down-soft text-down", className)}>{pct(v)}</span>;
}

/** Small triangle + % as on the asset tiles. */
export function Tri({ v, className }: { v: number; className?: string }) {
  const up = v >= 0;
  const I = up ? RiArrowUpSFill : RiArrowDownSFill;
  return <span className={cx("num inline-flex items-center text-caption-1-medium", up ? "text-up" : "text-down", className)}><I className="-mr-0.5 size-4" />{pct(v)}</span>;
}

export const safeHttps = (u: string | null | undefined) => {
  if (!u) return null;
  try { const x = new URL(u); return x.protocol === "https:" ? x.toString() : null; } catch { return null; }
};

const KNOWN: Record<string, string> = {
  So11111111111111111111111111111111111111112: "/tokens/sol.svg",
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "/tokens/usdc.svg",
};
const PALETTE = ["#7c42fa", "#ec4899", "#06b6d4", "#f59e0b", "#19c39c", "#2775ca", "#c58a4b"];
const colorOf = (s: string) => PALETTE[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % PALETTE.length];

export function TokenIcon({ src, mint, symbol, size = 40, className }: { src?: string | null; mint?: string; symbol?: string | null; size?: number; className?: string }) {
  const [bad, setBad] = useState(false);
  const u = (mint && KNOWN[mint]) || (src && /^\/[a-z]/.test(src) ? src : safeHttps(src));
  if (u && !bad) return <img src={u} alt="" width={size} height={size} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setBad(true)} className={cx("shrink-0 rounded-full bg-white object-cover", className)} style={{ width: size, height: size }} />;
  const s = (symbol ?? "?").trim() || "?";
  const color = colorOf(mint ?? s);
  return (
    <span aria-hidden className={cx("grid shrink-0 place-items-center rounded-full text-white", className)}
      style={{ width: size, height: size, background: `radial-gradient(120% 120% at 30% 20%, ${color}cc, ${color})`, fontSize: size * 0.36, fontWeight: 600 }}>
      {s.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function Spark({ data, className, w = 150, h = 44 }: { data: number[]; className?: string; w?: number; h?: number }) {
  if (data.length < 2) return <span className={cx("block h-11 w-[150px]", className)} aria-hidden />;
  const min = Math.min(...data), max = Math.max(...data);
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * w},${h - 3 - ((v - min) / (max - min || 1)) * (h - 6)}`).join(" ");
  const up = data[data.length - 1] >= data[0];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className={cx("h-11 w-[150px]", className)} aria-hidden preserveAspectRatio="none">
      <polyline points={pts} fill="none" stroke={up ? "var(--app-up)" : "var(--app-down)"} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function copy(value: string, what = "Address") {
  navigator.clipboard?.writeText(value).then(() => toast.success("Copied", { description: `${what} copied to clipboard.` }), () => toast.error("Couldn’t copy", { description: "Your browser blocked the clipboard. Select the text and copy it by hand." }));
}

export function CopyText({ value, label, what, className }: { value: string; label?: ReactNode; what?: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" aria-label={`Copy ${what ?? "address"}`} title={value}
      onClick={() => { copy(value, what); setDone(true); setTimeout(() => setDone(false), 1400); }}
      className={cx("inline-flex items-center gap-1.5 rounded-full text-body-medium text-text-secondary outline-none transition-colors duration-150 hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring", className)}>
      {label ?? value}
      {done ? <RiCheckLine className="size-4 text-up" /> : <RiFileCopyLine className="size-4" />}
    </button>
  );
}

/** "secured by SHRINCS" badge. */
export function Shield({ className, dark }: { className?: string; dark?: boolean }) {
  return (
    <span className={cx("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-caption-1-semibold", dark ? "bg-white/10 text-white" : "bg-accent-100 text-accent-700", className)}>
      <Mark className="size-3.5" />
      secured by SHRINCS
    </span>
  );
}

export function Empty({ icon: I, title, text, action }: { icon: Icon; title: string; text?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
      <span className="grid size-12 place-items-center rounded-2xl bg-app-tile text-foreground-icon-tertiary shadow-xs"><I className="size-6" /></span>
      <div>
        <p className="text-headline-medium text-text-primary">{title}</p>
        {text && <p className="mx-auto mt-1 max-w-sm text-body-regular text-text-secondary">{text}</p>}
      </div>
      {action}
    </div>
  );
}

/** Labelled value row used in reviews and details. */
export function Row({ k, v, className }: { k: ReactNode; v: ReactNode; className?: string }) {
  return (
    <div className={cx("flex items-center justify-between gap-4 py-2.5 text-body-regular", className)}>
      <span className="shrink-0 text-text-secondary">{k}</span>
      <span className="num min-w-0 truncate text-right text-text-primary">{v}</span>
    </div>
  );
}

/** Inline message box. Errors are announced (role=alert). */
export function Callout({ tone = "info", children, className, action }: { tone?: "info" | "warn" | "error" | "ok"; children: ReactNode; className?: string; action?: ReactNode }) {
  const I = tone === "error" ? RiErrorWarningLine : tone === "warn" ? RiAlarmWarningLine : tone === "ok" ? RiCheckboxCircleLine : RiInformationLine;
  return (
    <div role={tone === "error" ? "alert" : "status"} data-tone={tone}
      className={cx("callout screen-in flex gap-2.5 rounded-2xl p-3 text-body-regular", tone === "info" && "bg-accent-50 text-accent-800", tone === "warn" && "bg-warn-soft text-warn", tone === "error" && "bg-down-soft text-down", tone === "ok" && "bg-up-soft text-up", className)}>
      <I className="mt-0.5 size-5 shrink-0" />
      <div className="min-w-0 flex-1 break-anywhere">{children}</div>
      {action}
    </div>
  );
}

export function ExtLink({ href, children, className, label }: { href: string | null | undefined; children: ReactNode; className?: string; label?: string }) {
  const u = safeHttps(href);
  if (!u) return null;
  return <a href={u} target="_blank" rel="noopener noreferrer nofollow" aria-label={label} title={label} className={className}>{children}</a>;
}

export function Spinner({ className }: { className?: string }) {
  return <span aria-hidden className={cx("inline-block size-4 animate-spin rounded-full border-2 border-accent-300 border-t-accent-600", className)} />;
}

/** Numbered progress list (signing, wallet creation). */
export function Steps({ items, current, done, failed }: { items: { id: string; label: string }[]; current: string | null; done: boolean; failed?: boolean }) {
  const at = current ? items.findIndex((s) => s.id === current) : -1;
  return (
    <ol className="flex flex-col gap-0.5" aria-label="Progress">
      {items.map((s, n) => {
        const state = done || n < at ? "done" : n === at ? (failed ? "fail" : "now") : "todo";
        return (
          <li key={s.id} data-state={state} className="flex items-center gap-3 py-1.5">
            <span className={cx("grid size-6 shrink-0 place-items-center rounded-full text-caption-2-semibold transition-colors duration-300",
              state === "done" && "bg-accent-500 text-white", state === "now" && "bg-accent-100 text-accent-700 ring-2 ring-accent-300", state === "todo" && "bg-app-tray text-text-tertiary", state === "fail" && "bg-down text-white")}>
              {state === "done" ? <RiCheckLine className="size-4" /> : state === "fail" ? "!" : n + 1}
            </span>
            <span className={cx("text-body-regular", state === "todo" ? "text-text-tertiary" : "text-text-primary")}>{s.label}</span>
            {state === "now" && <Spinner className="ml-auto" />}
          </li>
        );
      })}
    </ol>
  );
}

/** Re-run `f` every `ms` while the tab is visible, and on focus. */
export function usePoll(f: () => void, ms: number, deps: unknown[]) {
  useEffect(() => {
    f();
    const t = setInterval(() => document.visibilityState === "visible" && f(), ms);
    const v = () => document.visibilityState === "visible" && f();
    document.addEventListener("visibilitychange", v);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", v); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/** Seconds since `t` (ms), re-rendered every second. */
export function useSince(t: number | null) {
  const [, tick] = useState(0);
  useEffect(() => { const i = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(i); }, []);
  return t === null ? null : Math.max(0, Math.floor((Date.now() - t) / 1000));
}

/** Big round action button of the balance card. */
export function ActionBtn({ icon: I, children, primary, onClick, disabled, title }: { icon: Icon; children: string; primary?: boolean; onClick: () => void; disabled?: boolean; title?: string }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={title}
      className={cx("flex h-14 items-center justify-center gap-3 rounded-full text-[17px] outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:cursor-not-allowed disabled:opacity-50 sm:h-16 sm:text-[18px]",
        primary ? "bg-accent-500 text-white shadow-[inset_0_1px_0_rgba(255,255,255,.25)] hover:bg-accent-600" : "bg-app-tile text-text-primary hover:bg-background-primary-hover")}>
      <I className="size-6" />{children}
    </button>
  );
}
