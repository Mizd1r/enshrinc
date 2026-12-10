// Price chart for the terminal's token card: OHLCV of the token's deepest pool from the public
// GeckoTerminal API, cached in KV. Numbers only (no third-party text reaches the client).
import { kvJson, type KV } from "./kv.ts";

export type Candle = [t: number, o: number, h: number, l: number, c: number, v: number];
export const CHART_RANGES = { "1h": ["minute", 1, 60], "6h": ["minute", 5, 72], "24h": ["minute", 15, 96], "7d": ["hour", 2, 84] } as const;
export type ChartRange = keyof typeof CHART_RANGES;

const GT = "https://api.geckoterminal.com/api/v2/networks/solana";
const fin = (x: unknown) => typeof x === "number" && Number.isFinite(x);

export async function tokenChart(kv: KV, mint: string, range: ChartRange, fetchImpl: typeof fetch = fetch): Promise<{ pool: string | null; candles: Candle[] }> {
  const key = `chart:${mint}:${range}`;
  const hit = await kvJson.get<{ pool: string | null; candles: Candle[] }>(kv, key);
  if (hit) return hit;
  const get = async (path: string) => {
    const r = await fetchImpl(GT + path, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`geckoterminal ${path.split("?")[0]}: HTTP ${r.status}`);
    return r.json() as Promise<any>;
  };
  let pool = await kvJson.get<string>(kv, `chart:pool:${mint}`);
  if (!pool) {
    const pools = await get(`/tokens/${mint}/pools?page=1`);
    const best = (pools.data ?? []).map((p: any) => ({ a: String(p.attributes?.address ?? ""), r: Number(p.attributes?.reserve_in_usd ?? 0) }))
      .filter((p: any) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(p.a)).sort((x: any, y: any) => y.r - x.r)[0];
    if (!best) { const empty = { pool: null, candles: [] }; await kvJson.set(kv, key, empty, 60); return empty; }
    pool = best.a as string;
    await kvJson.set(kv, `chart:pool:${mint}`, pool, 3600);
  }
  const [tf, agg, limit] = CHART_RANGES[range];
  const o = await get(`/pools/${pool}/ohlcv/${tf}?aggregate=${agg}&limit=${limit}&currency=usd&token=${mint}`);
  const candles: Candle[] = (o.data?.attributes?.ohlcv_list ?? [])
    .filter((c: unknown) => Array.isArray(c) && c.length >= 6 && c.slice(0, 6).every(fin))
    .map((c: number[]) => c.slice(0, 6) as Candle)
    .sort((a: Candle, b: Candle) => a[0] - b[0]);
  const out = { pool, candles };
  await kvJson.set(kv, key, out, range === "1h" ? 30 : 120);
  return out;
}
