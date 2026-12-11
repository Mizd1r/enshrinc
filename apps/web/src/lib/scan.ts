// Quantum Exposure Scanner: pure helpers for the /scan screen.
import type { ScanReport } from "./api.ts";

export function usd(x: number | null) {
  if (x === null) return "n/a";
  if (x < 1) return "<$1";
  return x.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: x < 10_000 ? 2 : 0 });
}
export const int = (n: number) => n.toLocaleString("en-US");

/** Text for the X post: the numbers, no prediction. */
export function shareText(r: ScanReport) {
  if (r.kind !== "wallet") return `My Solana address has no ed25519 private key to recover. Quantum exposure: ${r.score}/100. Check yours:`;
  const days = r.daysPublic === null ? "" : ` for ${int(r.daysPublic)} day${r.daysPublic === 1 ? "" : "s"}`;
  return `My Solana wallet's public key has been on display${days}. Quantum exposure score: ${r.score}/100. Check yours:`;
}
