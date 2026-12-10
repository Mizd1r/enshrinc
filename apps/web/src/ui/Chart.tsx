// Lightweight SVG price chart (no chart library: keeps the terminal fast on phones).
import { useMemo, useState } from "react";
import type { Candle } from "../lib/api.ts";
import { price } from "../lib/format.ts";

export function Chart({ candles, height = 220 }: { candles: Candle[]; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 600, H = height, P = 6;
  const pts = useMemo(() => {
    if (candles.length < 2) return null;
    const closes = candles.map((c) => c[4]);
    const lo = Math.min(...candles.map((c) => c[3])), hi = Math.max(...candles.map((c) => c[2]));
    const span = hi - lo || hi || 1;
    const x = (i: number) => P + (i * (W - 2 * P)) / (candles.length - 1);
    const y = (v: number) => P + (H - 2 * P) * (1 - (v - lo) / span);
    const line = closes.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
    return { line, area: `${line}L${x(closes.length - 1)},${H}L${x(0)},${H}Z`, x, y, closes, up: closes[closes.length - 1] >= closes[0] };
  }, [candles, H]);
  if (!pts) return <div className="chart empty" style={{ height }}>No chart data for this token yet.</div>;
  const hv = hover ?? pts.closes.length - 1;
  const c = candles[hv];
  return (
    <div className="chart" style={{ height }}>
      <div className="chart-tip"><b>{price(c[4])}</b> <span className="muted small">{new Date(c[0] * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span></div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Price chart"
        onMouseMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setHover(Math.max(0, Math.min(pts.closes.length - 1, Math.round(((e.clientX - r.left) / r.width) * (pts.closes.length - 1))))); }}
        onMouseLeave={() => setHover(null)}>
        <defs><linearGradient id="cg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={pts.up ? "#7C42FA" : "#e0567a"} stopOpacity="0.45" /><stop offset="1" stopColor="#000004" stopOpacity="0" /></linearGradient></defs>
        <path d={pts.area} fill="url(#cg)" />
        <path d={pts.line} fill="none" stroke={pts.up ? "#AC7FFB" : "#e0567a"} strokeWidth="2" vectorEffect="non-scaling-stroke" />
        <line x1={pts.x(hv)} x2={pts.x(hv)} y1={0} y2={H} stroke="#ADA3E0" strokeOpacity="0.35" vectorEffect="non-scaling-stroke" />
        <circle cx={pts.x(hv)} cy={pts.y(pts.closes[hv])} r="3.5" fill="#F6F4FF" />
      </svg>
    </div>
  );
}
