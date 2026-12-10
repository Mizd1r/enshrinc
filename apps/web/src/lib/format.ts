// Number and address formatting. Amounts stay strings/bigints in base units until display.
export const LAMPORTS = 1_000_000_000n;
export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export function toBase(ui: string, decimals: number): bigint {
  const s = ui.trim().replace(/,/g, "");
  if (!/^\d*\.?\d*$/.test(s) || s === "" || s === ".") throw new Error("Enter a number");
  const [i, f = ""] = s.split(".");
  if (f.length > decimals) throw new Error(`At most ${decimals} decimal places`);
  return BigInt(i || "0") * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
}
export function fromBase(v: bigint | string | number, decimals: number, maxFrac = 6): string {
  const n = BigInt(typeof v === "number" ? Math.trunc(v) : v);
  const neg = n < 0n; const a = neg ? -n : n;
  const d = 10n ** BigInt(decimals);
  const i = a / d; const f = (a % d).toString().padStart(decimals, "0").slice(0, Math.min(maxFrac, decimals)).replace(/0+$/, "");
  // never show a nonzero amount as 0
  if (i === 0n && f === "" && a > 0n) return `${neg ? ">-" : "<"}0.${"0".repeat(Math.max(0, Math.min(maxFrac, decimals) - 1))}1`;
  return `${neg ? "-" : ""}${i.toLocaleString("en-US")}${f ? "." + f : ""}`;
}
export const sol = (lamports: bigint | string | number, frac = 4) => fromBase(lamports, 9, frac);

export function usd(v: number | null | undefined, opts: { compact?: boolean } = {}) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (opts.compact && Math.abs(v) >= 10_000) return "$" + Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(v);
  if (Math.abs(v) > 0 && Math.abs(v) < 0.01) return "$" + v.toPrecision(3);
  return "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
export function price(v: number | null | undefined) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (v >= 1) return "$" + v.toLocaleString("en-US", { maximumFractionDigits: 4 });
  return "$" + v.toPrecision(4);
}
export const pct = (v: number | null | undefined, signed = true) =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : `${signed && v > 0 ? "+" : ""}${v.toFixed(2)}%`;
export const short = (a: string, n = 4) => (a.length > 2 * n + 3 ? `${a.slice(0, n)}…${a.slice(-n)}` : a);

export function ago(iso: string | number) {
  const t = typeof iso === "number" ? iso * 1000 : Date.parse(iso);
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
export function until(unix: number) {
  const s = unix - Math.floor(Date.now() / 1000);
  if (s <= 0) return "expired";
  if (s < 3600) return `${Math.ceil(s / 60)}m left`;
  if (s < 86400 * 2) return `${Math.floor(s / 3600)}h left`;
  return `${Math.floor(s / 86400)}d left`;
}

export function isAddress(s: string) {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) return false;
  try { return bs58len(s) === 32; } catch { return false; }
}
function bs58len(s: string) {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const c of s) n = n * 58n + BigInt(A.indexOf(c));
  let len = 0; while (n > 0n) { n >>= 8n; len++; }
  for (const c of s) { if (c === "1") len++; else break; }
  return len;
}

export function explorer(network: string, kind: "tx" | "account" | "token", id: string) {
  const custom = import.meta.env.VITE_EXPLORER_CLUSTER as string | undefined;
  const q = custom ? `?cluster=custom&customUrl=${encodeURIComponent(custom)}` : network === "devnet" ? "?cluster=devnet" : "";
  return `https://solscan.io/${kind}/${id}${q}`;
}
