export const sol = (l: string | number | null | undefined, d = 4) => (l === null || l === undefined ? "—" : `${(Number(l) / 1e9).toLocaleString("ru-RU", { maximumFractionDigits: d })} SOL`);
export const n = (x: number | null | undefined) => (x === null || x === undefined ? "—" : x.toLocaleString("ru-RU"));
export const short = (a: string | null | undefined, k = 4) => (!a ? "—" : a.length <= 2 * k + 1 ? a : `${a.slice(0, k)}…${a.slice(-k)}`);
export const when = (t: string | number | null | undefined) => (t ? new Date(t).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" }) : "—");
/** "0.5" SOL -> lamports (integer), or null when not a number */
export const toLamports = (s: string) => { const v = Number(String(s).replace(",", ".")); return Number.isFinite(v) && v >= 0 ? Math.round(v * 1e9) : null; };
export const solscan = (kind: "tx" | "account", id: string, cluster?: string) => `https://solscan.io/${kind}/${id}${cluster && cluster !== "mainnet-beta" ? `?cluster=${cluster}` : ""}`;
