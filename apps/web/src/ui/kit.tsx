// Small UI kit. Third-party text (token names, symbols, links) is only ever rendered as React
// text nodes or validated https hrefs: never as HTML.
import { useEffect, useRef, useState, type ReactNode, type ButtonHTMLAttributes } from "react";

export function Button({ kind = "primary", busy, children, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: "primary" | "ghost" | "danger" | "quiet"; busy?: boolean }) {
  return (
    <button {...p} className={`btn btn-${kind} ${p.className ?? ""}`} disabled={p.disabled || busy} aria-busy={busy || undefined}>
      {busy && <span className="spin" aria-hidden />}
      {children}
    </button>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose(): void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    ref.current?.querySelector<HTMLElement>("input,button:not(.x)")?.focus();
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="x" onClick={onClose} aria-label="Close">×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Copy({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button className="btn btn-quiet sm" onClick={async () => { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1200); }}>
      {done ? "Copied" : label}
    </button>
  );
}

const safeHttps = (u: string | null | undefined) => {
  if (!u) return null;
  try { const x = new URL(u); return x.protocol === "https:" ? x.toString() : null; } catch { return null; }
};
export function TokenIcon({ src, symbol, size = 32 }: { src?: string | null; symbol?: string | null; size?: number }) {
  const [bad, setBad] = useState(false);
  const u = src && /^\/[a-z]/.test(src) ? src : safeHttps(src);
  if (!u || bad) return <span className="ticon ph" style={{ width: size, height: size }} aria-hidden>{(symbol ?? "?").slice(0, 1).toUpperCase()}</span>;
  return <img className="ticon" src={u} width={size} height={size} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setBad(true)} />;
}
export function ExtLink({ href, children }: { href: string | null | undefined; children: ReactNode }) {
  const u = safeHttps(href);
  if (!u) return null;
  return <a href={u} target="_blank" rel="noopener noreferrer nofollow">{children}</a>;
}

export function Notice({ kind = "info", children }: { kind?: "info" | "warn" | "error" | "ok"; children: ReactNode }) {
  return <div className={`notice ${kind}`} role={kind === "error" ? "alert" : "status"}>{children}</div>;
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="field">
      <label><span className="field-label">{label}</span>{children}</label>
      {hint && <span className="field-hint">{hint}</span>}
    </div>
  );
}

export function Skeleton({ w = "100%", h = 16 }: { w?: number | string; h?: number }) {
  return <span className="skel" style={{ width: w, height: h }} aria-hidden />;
}

export function Badge({ children, tone = "plain" }: { children: ReactNode; tone?: "plain" | "accent" | "ok" | "warn" | "bad" }) {
  return <span className={`badge ${tone}`}>{children}</span>;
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
