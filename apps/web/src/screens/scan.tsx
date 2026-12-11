/* Quantum Exposure Scanner (/scan, /scan/<address>, no login). Paste any Solana address: how long
   its ed25519 public key has been on display, what sits behind it, how often it signed, and a
   0-100 exposure score. Shareable on X: the API serves /scan/<address> with an OG card it renders.
   Wording stays factual: no dates, no "you will be hacked". */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { RiArrowRightLine, RiFileCopyLine, RiSearchLine, RiShieldCheckLine, RiTwitterXLine } from "@remixicon/react";
import { cx } from "@/utils/cx";
import { Button } from "@/components/base/buttons/button";
import { Meter } from "@/components/base/meter/meter";
import { Skeleton } from "@/components/base/skeleton/skeleton";
import { Toaster } from "@/components/base/toast/toast";
import { API_URL, adminPreview, api, errorText, type ScanReport } from "../lib/api.ts";
import { explorer, short } from "../lib/format.ts";
import { int, shareText, usd } from "../lib/scan.ts";
import { Callout, H2, Tray, copy } from "../ui/kit.tsx";
import { Logo } from "../ui/frame.tsx";

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const LEVEL: Record<ScanReport["level"], { text: string; color: string }> = {
  none: { text: "No key to expose", color: "#16a34a" }, low: { text: "Low", color: "#16a34a" },
  moderate: { text: "Moderate", color: "#d97706" }, high: { text: "High", color: "#ea580c" }, very_high: { text: "Very high", color: "#dc2626" },
};
const FACTOR: Record<ScanReport["factors"][number]["id"], string> = { key: "Public key on-chain", value: "Value behind the key", age: "Time on display", activity: "Signatures made" };

function Gauge({ score, level }: { score: number; level: ScanReport["level"] }) {
  const r = 80, c = 100, start = 135, sweep = 270;
  const pt = (d: number) => [c + r * Math.cos((d * Math.PI) / 180), c + r * Math.sin((d * Math.PI) / 180)];
  const arc = (a: number, b: number) => { const [x1, y1] = pt(a), [x2, y2] = pt(b); return `M${x1} ${y1} A${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${x2} ${y2}`; };
  const fill = (sweep * Math.max(0, Math.min(100, score))) / 100;
  return (
    <div className="relative mx-auto w-full max-w-[260px]">
      <svg viewBox="0 0 200 180" className="w-full" role="img" aria-label={`Quantum exposure score ${score} out of 100, ${LEVEL[level].text}`}>
        <path d={arc(start, start + sweep)} stroke="currentColor" className="text-black/10 dark:text-white/10" strokeWidth="16" fill="none" strokeLinecap="round" />
        {fill > 0.5 && <path d={arc(start, start + fill)} stroke={LEVEL[level].color} strokeWidth="16" fill="none" strokeLinecap="round" />}
      </svg>
      <div className="absolute inset-x-0 top-[34%] text-center">
        <p className="num text-[56px] leading-none text-text-primary">{score}</p>
        <p className="text-body-regular text-text-secondary">out of 100</p>
      </div>
      <p className="-mt-4 text-center text-title-3-medium" style={{ color: LEVEL[level].color }}>{LEVEL[level].text}</p>
    </div>
  );
}

/** Share card PNG; fetched with the admin preview header while the update is admin-only. */
function useCard(address: string | null, at: number | null) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!address || !at) { setSrc(null); return; }
    const preview = adminPreview();
    const url = `${API_URL}/v1/scan/${address}/card.png?v=${at}`;
    if (!preview) { setSrc(url); return; }
    let obj: string | null = null, live = true;
    fetch(url, { headers: { "x-enshrinc-preview": preview } }).then((r) => (r.ok ? r.blob() : null)).then((b) => { if (b && live) setSrc((obj = URL.createObjectURL(b))); }).catch(() => {});
    return () => { live = false; if (obj) URL.revokeObjectURL(obj); };
  }, [address, at]);
  return src;
}

export default function Scan({ initial, network }: { initial: string; network: string }) {
  const [input, setInput] = useState(initial);
  const [address, setAddress] = useState<string | null>(initial || null);
  const [r, setR] = useState<ScanReport | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const card = useCard(r?.address ?? null, r?.scannedAt ?? null);

  useEffect(() => {
    if (!address) { setR(null); return; }
    const ac = new AbortController();
    setBusy(true); setErr(null); setR(null);
    api.scan(address, ac.signal).then(setR, (e) => { if ((e as Error).name !== "AbortError") setErr(errorText(e)); }).finally(() => setBusy(false));
    return () => ac.abort();
  }, [address]);
  useEffect(() => { document.title = r ? `Quantum exposure ${r.score}/100 · ${short(r.address, 4)}` : "Quantum Exposure Scanner · Enshrinc"; }, [r]);
  useEffect(() => {
    const f = () => { const m = /^\/scan\/([1-9A-HJ-NP-Za-km-z]{32,44})/.exec(location.pathname); setAddress(m?.[1] ?? null); setInput(m?.[1] ?? ""); };
    window.addEventListener("popstate", f);
    return () => window.removeEventListener("popstate", f);
  }, []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const a = input.trim();
    if (!B58.test(a)) { setErr("That doesn't look like a Solana address"); field.current?.focus(); return; }
    if (a !== address) history.pushState(null, "", `/scan/${a}`);
    setAddress(a);
  };
  const url = r ? `${location.origin}/scan/${r.address}` : `${location.origin}/scan`;

  return (
    <div className="mx-auto min-h-dvh max-w-[1680px]">
      <Toaster />
      <header className="flex items-center justify-between gap-4 px-4 pb-2 pt-4 sm:px-8 sm:pt-7">
        <Logo />
        <a href="/login" className="grid h-11 place-items-center rounded-full bg-accent-500 px-5 text-[17px] text-white hover:bg-accent-600">Open Enshrinc</a>
      </header>
      <main className="px-0 pt-6 sm:pt-10">
        <div className="flex flex-col gap-4 rounded-t-[36px] bg-app-panel px-3 pb-6 pt-3 sm:px-4 sm:pt-4 lg:mx-3 lg:rounded-[36px]">
          <Tray>
            <div className="mx-auto flex max-w-3xl flex-col gap-3 py-6 text-center sm:py-10">
              <h1 className="text-[32px] leading-10 text-text-primary sm:text-[44px] sm:leading-[52px]">Quantum Exposure Scanner</h1>
              <p className="text-body-regular text-text-secondary sm:text-[17px]">Paste any Solana address. See how long its public key has been on display, what sits behind it and how often it signed.</p>
              <form onSubmit={submit} className="mt-3 flex flex-col gap-2 sm:flex-row">
                <label htmlFor="scan-address" className="sr-only">Solana address</label>
                <input
                  id="scan-address" ref={field} value={input} onChange={(e) => setInput(e.target.value)} spellCheck={false} autoComplete="off" autoCapitalize="off"
                  placeholder="Solana address" aria-invalid={!!err && !r}
                  className="mono h-12 min-w-0 flex-1 rounded-full bg-app-tile px-5 text-[15px] text-text-primary outline-none ring-1 ring-transparent placeholder:text-text-tertiary focus:ring-accent-500"
                />
                <Button type="submit" className="h-12 rounded-full px-6" leadingIcon={RiSearchLine} isDisabled={busy}>{busy ? "Scanning…" : "Scan"}</Button>
              </form>
            </div>
          </Tray>

          {err && <Callout tone="error">{err}</Callout>}
          {busy && <Skeleton className="h-80 rounded-[28px]" />}
          {r && <Result r={r} card={card} url={url} network={network} />}
          <Explainer />
        </div>
      </main>
    </div>
  );
}

function Result({ r, card, url, network }: { r: ScanReport; card: string | null; url: string; network: string }) {
  const stats: [string, string, string?][] = [
    ["Value behind the key", usd(r.usd), `${r.sol.toLocaleString("en-US", { maximumFractionDigits: 4 })} SOL + priced tokens`],
    ["On display for", r.daysPublic === null ? "n/a" : `${int(r.daysPublic)} day${r.daysPublic === 1 ? "" : "s"}`, r.firstSeen ? `First seen ${new Date(r.firstSeen * 1000).toLocaleDateString()}` : "No transactions yet"],
    ["Transactions", `${int(r.txCount)}${r.txCountCapped ? "+" : ""}`, "that mention this address"],
    ["Signed by this key", r.kind === "wallet" ? `${r.signedExact ? "" : "≈"}${int(r.signed)}` : "none", r.kind === "wallet" ? (r.signedExact ? "every transaction checked" : `estimated from the newest ${r.sampled}`) : r.kind === "program" ? "run by its code" : "no private key"],
  ];
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_400px]">
      <Tray>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <H2>Report</H2>
            <a href={explorer(network, "account", r.address)} target="_blank" rel="noopener noreferrer" className="mono break-all text-body-regular text-text-secondary hover:text-text-primary">{r.address}</a>
          </div>
          <span className="rounded-full bg-app-tile px-3 py-1 text-caption-1-semibold text-text-secondary">{r.kind === "wallet" ? "ed25519 wallet" : r.kind === "enshrinc_vault" ? "Enshrinc vault" : r.kind === "program" ? "Program" : "Program-derived address"}</span>
        </div>
        <div className={cx("mt-4 rounded-[20px] p-4", r.kind === "wallet" ? "bg-app-tile" : "bg-[color-mix(in_srgb,#16a34a_10%,transparent)]")}>
          <p className="text-body-medium text-text-primary">{r.kind === "wallet" ? (r.txCount ? "This address is its public key, and it's on-chain." : "This address is its public key.") : r.kind === "program" ? "A program account: its code decides what moves." : "No ed25519 private key behind this address."}</p>
          <p className="mt-1 text-body-regular text-text-secondary">{r.headline}.</p>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {stats.map(([k, v, sub]) => (
            <div key={k} className="rounded-[20px] bg-app-tile p-4">
              <p className="text-body-regular text-text-secondary">{k}</p>
              <p className="num mt-1 text-[24px] text-text-primary">{v}</p>
              {sub && <p className="text-caption-1-regular text-text-tertiary">{sub}</p>}
            </div>
          ))}
        </div>
        <H2 className="mb-3 mt-6">How the score adds up</H2>
        <div className="flex flex-col gap-3">
          {r.factors.map((f) => (
            <Meter key={f.id} label={FACTOR[f.id]} value={f.points} maxValue={f.max} valueLabel={`${f.points} / ${f.max}`} />
          ))}
        </div>
        <p className="mt-3 text-caption-1-regular text-text-tertiary">Value counts on a log scale up to $1M, time on display up to 2 years, signatures up to 1,000. Program-derived addresses have no private key and score 0. Updated every 15 minutes.</p>
      </Tray>
      <div className="order-first flex flex-col gap-4 lg:order-none">
        <Tray>
          <Gauge score={r.score} level={r.level} />
          <div className="mt-4 flex flex-col gap-2">
            {r.kind !== "enshrinc_vault" && (
              <a href="/login" className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-accent-500 px-5 text-body-medium text-white hover:bg-accent-600">Move to Enshrinc<RiArrowRightLine className="size-5" /></a>
            )}
            <div className="grid grid-cols-2 gap-2">
              <Button className="h-11 rounded-full" variant="secondary" leadingIcon={RiTwitterXLine} onClick={() => window.open(`https://x.com/intent/post?text=${encodeURIComponent(shareText(r))}&url=${encodeURIComponent(url)}`, "_blank", "noopener")}>Share on X</Button>
              <Button className="h-11 rounded-full" variant="secondary" leadingIcon={RiFileCopyLine} onClick={() => copy(url, "Link")}>Copy link</Button>
            </div>
          </div>
        </Tray>
        <Tray>
          <H2 className="mb-3">Share card</H2>
          {card ? <img src={card} alt={`Quantum exposure card: ${r.score} out of 100`} width={1200} height={630} className="h-auto w-full rounded-[16px] ring-1 ring-black/5" /> : <Skeleton className="aspect-[1200/630] rounded-[16px]" />}
        </Tray>
      </div>
    </div>
  );
}

function Explainer() {
  return (
    <Tray>
      <H2 className="mb-4">Why every Solana wallet shows its public key</H2>
      <div className="grid gap-3 md:grid-cols-2">
        {[
          ["Your address is your public key", "On Solana a wallet address is the ed25519 public key itself, so it's public from the first time the address is shared or used. Signing transactions doesn't hide it; nothing can."],
          ["What Shor's algorithm changes", "ed25519 rests on the elliptic-curve discrete log problem. Shor's algorithm solves that problem efficiently on a large, fault-tolerant quantum computer, which would let someone derive a private key from a public key."],
          ["What this score is, and isn't", "No such computer exists today, and nobody can name a date. The score doesn't predict one: it measures how much is in the open and for how long, if that day comes."],
          ["How Enshrinc is different", "An Enshrinc vault is a program address with no ed25519 private key. Moving funds out takes a SHRINCS signature, a hash-based scheme that Shor's algorithm doesn't break."],
        ].map(([t, d]) => (
          <div key={t} className="rounded-[20px] bg-app-tile p-4">
            <p className="flex items-center gap-2 text-body-medium text-text-primary">{t === "How Enshrinc is different" && <RiShieldCheckLine className="size-5 text-accent-500" />}{t}</p>
            <p className="mt-1 text-body-regular text-text-secondary">{d}</p>
          </div>
        ))}
      </div>
    </Tray>
  );
}
