// Quantum Exposure Scanner (hidden update, flag features.scanner): a public, no-login report for
// any Solana address. On Solana the address IS the ed25519 public key, so every wallet's public key
// is on display from the moment the address is used. The report says how long it has been on
// display, how much sits behind it and how often it signed, and turns that into a 0-100
// "exposure" score. Wording is factual on purpose: no dates for when anything breaks.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PublicKey } from "@solana/web3.js";
import type { Ctx } from "./ctx.ts";
import type { KV } from "./kv.ts";
import { kvJson } from "./kv.ts";
import { ApiError, bad } from "./errors.ts";
import { WSOL_MINT } from "../../../packages/enshrinc-sdk/src/index.ts";

export type Rpc = (method: string, params: unknown) => Promise<any>;

export type Kind = "wallet" | "enshrinc_vault" | "program" | "pda";
export type Level = "none" | "low" | "moderate" | "high" | "very_high";

/** Raw on-chain facts about an address (what the RPC told us). */
export interface Facts {
  address: string;
  kind: Kind;
  onCurve: boolean;
  usd: number | null; // SOL + priced fungible tokens; null = could not price
  sol: number;
  firstSeen: number | null; // unix seconds of the oldest transaction that mentions the address
  txCount: number; // transactions that mention the address (capped)
  txCountCapped: boolean; // true = at least txCount
  sampled: number; // newest transactions fetched in full to see who signed
  signedInSample: number;
}

export interface Factor { id: "key" | "value" | "age" | "activity"; points: number; max: number }
export interface Report extends Facts {
  daysPublic: number | null;
  signed: number; // signed by this key: exact when sampled covers all, else an estimate
  signedExact: boolean;
  score: number;
  level: Level;
  factors: Factor[];
  scannedAt: number;
}

export const SCAN = {
  sigPages: 5, // getSignaturesForAddress pages of 1000 -> count is exact up to 5,000
  sample: 50, // newest transactions fetched in full to count signatures
  cacheSec: 15 * 60,
  perIpPerMinute: 10, // fresh scans + reads; cached results are cheap but still counted
  dailyFreshScans: 3000, // global Helius budget guard: past it only cached reports are served
};

// ---------------- facts ----------------

export function makeRpc(url: string, timeoutMs = 10_000): Rpc {
  return async (method, params) => {
    const r = await fetch(url, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) throw new Error(`${method}: HTTP ${r.status}`);
    const j = (await r.json()) as any;
    if (j.error) throw new Error(`${method}: ${j.error.message ?? "rpc error"}`);
    return j.result;
  };
}

const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);

/** Wallet value in USD from Helius DAS (SOL + priced fungible tokens). */
async function value(rpc: Rpc, address: string, lamports: number, solPrice: () => Promise<number | null>) {
  try {
    const r = await rpc("searchAssets", { ownerAddress: address, tokenType: "fungible", limit: 1000, options: { showNativeBalance: true } });
    const nb = r?.nativeBalance ?? {};
    let usd = num(nb.total_price);
    for (const it of r?.items ?? []) usd += num(it?.token_info?.price_info?.total_price);
    return { usd, sol: num(nb.lamports || lamports) / 1e9 };
  } catch {
    const p = await solPrice().catch(() => null);
    return { usd: p ? (lamports / 1e9) * p : null, sol: lamports / 1e9 };
  }
}

/** How many transactions mention the address and when the first one was. */
async function history(rpc: Rpc, address: string) {
  let count = 0, oldest: number | null = null, before: string | undefined;
  for (let page = 0; page < SCAN.sigPages; page++) {
    const sigs: any[] = await rpc("getSignaturesForAddress", [address, { limit: 1000, ...(before ? { before } : {}) }]);
    count += sigs.length;
    if (sigs.length) { oldest = sigs[sigs.length - 1].blockTime ?? oldest; before = sigs[sigs.length - 1].signature; }
    if (sigs.length < 1000) return { count, capped: false, firstSeen: oldest };
  }
  // more than we page through: ask Helius for the very first one directly
  let firstSeen: number | null = null;
  try {
    const r = await rpc("getTransactionsForAddress", [address, { transactionDetails: "signatures", sortOrder: "asc", limit: 1 }]);
    firstSeen = r?.data?.[0]?.blockTime ?? null;
  } catch { /* not a Helius RPC: firstSeen stays unknown */ }
  return { count, capped: true, firstSeen: firstSeen ?? oldest };
}

/** Of the newest transactions, how many this key signed (it is a required signer). */
async function signedSample(rpc: Rpc, address: string) {
  try {
    const r = await rpc("getTransactionsForAddress", [address, { transactionDetails: "full", sortOrder: "desc", limit: SCAN.sample, encoding: "json", maxSupportedTransactionVersion: 0 }]);
    const txs: any[] = r?.data ?? [];
    let signed = 0;
    for (const t of txs) {
      const m = t?.transaction?.message;
      const n = num(m?.header?.numRequiredSignatures);
      if ((m?.accountKeys ?? []).slice(0, n).includes(address)) signed++;
    }
    return { sampled: txs.length, signed };
  } catch { return { sampled: 0, signed: 0 }; }
}

export async function collect(rpc: Rpc, address: string, o: { programId: string; solPrice: () => Promise<number | null> }): Promise<Facts> {
  let pk: PublicKey;
  try { pk = new PublicKey(address); } catch { throw bad("Not a Solana address"); }
  address = pk.toBase58();
  const onCurve = PublicKey.isOnCurve(pk.toBytes());
  const info = await rpc("getAccountInfo", [address, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }]);
  const acc = info?.value ?? null;
  const lamports = num(acc?.lamports);
  const kind: Kind = acc?.executable ? "program" : onCurve ? "wallet" : acc?.owner === o.programId ? "enshrinc_vault" : "pda";
  const [v, h, s] = await Promise.all([
    value(rpc, address, lamports, o.solPrice),
    history(rpc, address),
    kind === "wallet" ? signedSample(rpc, address) : Promise.resolve({ sampled: 0, signed: 0 }),
  ]);
  return { address, kind, onCurve, usd: v.usd, sol: v.sol, firstSeen: h.firstSeen, txCount: h.count, txCountCapped: h.capped, sampled: s.sampled, signedInSample: s.signed };
}

// ---------------- score ----------------

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/**
 * 0-100. Only keys that exist can be exposed: program-derived addresses (Enshrinc vaults included)
 * have no private key, so they score 0. For a normal wallet:
 *   key      40  the public key is on-chain (20 if the address was never used)
 *   value    35  log scale, $1M+ gets all of it
 *   age      15  days on display, 2 years+ gets all of it
 *   activity 10  signatures made with the key, 1,000+ gets all of it
 */
export function score(f: Facts, now = Math.floor(Date.now() / 1000)): Report {
  const daysPublic = f.firstSeen ? Math.max(0, Math.floor((now - f.firstSeen) / 86_400)) : null;
  const signedExact = f.sampled >= f.txCount && !f.txCountCapped;
  const signed = signedExact || !f.sampled ? f.signedInSample : Math.round((f.txCount * f.signedInSample) / f.sampled);
  let factors: Factor[];
  const keyed = f.kind === "wallet"; // programs are run by their code (an on-curve program id's keypair can't move funds)
  if (!keyed) {
    factors = [{ id: "key", points: 0, max: 40 }, { id: "value", points: 0, max: 35 }, { id: "age", points: 0, max: 15 }, { id: "activity", points: 0, max: 10 }];
  } else {
    factors = [
      { id: "key", points: f.txCount > 0 ? 40 : 20, max: 40 },
      { id: "value", points: Math.round(clamp((35 * Math.log10(1 + (f.usd ?? 0))) / 6, 0, 35)), max: 35 },
      { id: "age", points: Math.round(clamp((15 * (daysPublic ?? 0)) / 730, 0, 15)), max: 15 },
      { id: "activity", points: Math.round(clamp((10 * Math.log10(1 + signed)) / 3, 0, 10)), max: 10 },
    ];
  }
  const total = factors.reduce((a, x) => a + x.points, 0);
  const level: Level = !keyed ? "none" : total < 40 ? "low" : total < 60 ? "moderate" : total < 80 ? "high" : "very_high";
  return { ...f, daysPublic, signed, signedExact, score: total, level, factors, scannedAt: now };
}

// ---------------- cached entry point ----------------

const inflight = new Map<string, Promise<Report>>();

export interface ScanDeps { kv: KV; rpc: Rpc; programId: string; solPrice: () => Promise<number | null>; now?: () => number }

/** Cached report for an address; fresh scans are deduplicated and capped per day (Helius budget). */
export async function scan(d: ScanDeps, address: string): Promise<Report> {
  let key: string;
  try { key = new PublicKey(address).toBase58(); } catch { throw bad("Not a Solana address"); }
  const hit = await kvJson.get<Report>(d.kv, `scan:r:${key}`);
  if (hit) return hit;
  const running = inflight.get(key);
  if (running) return running;
  const p = (async () => {
    const day = new Date().toISOString().slice(0, 10);
    if ((await d.kv.incrBy(`scan:budget:${day}`, 1, 2 * 86_400)) > SCAN.dailyFreshScans) throw new ApiError(429, "limit", "The scanner is busy today; try again later");
    let facts: Facts;
    try { facts = await collect(d.rpc, key, d); } catch (e) { if (e instanceof ApiError) throw e; throw new ApiError(502, "upstream", "Could not read the chain right now; try again in a minute"); }
    const r = score(facts, d.now?.());
    await kvJson.set(d.kv, `scan:r:${key}`, r, SCAN.cacheSec);
    return r;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

export const scanDeps = (c: Ctx): ScanDeps => ({
  kv: c.kv, rpc: makeRpc(c.env.rpcUrl), programId: c.chain.program.programId.toBase58(),
  solPrice: async () => (await c.market.prices([WSOL_MINT.toBase58()])).get(WSOL_MINT.toBase58()) ?? null,
});

// ---------------- share card ----------------

export const LEVEL_TEXT: Record<Level, string> = { none: "No key to expose", low: "Low", moderate: "Moderate", high: "High", very_high: "Very high" };
const LEVEL_COLOR: Record<Level, string> = { none: "#16a34a", low: "#16a34a", moderate: "#d97706", high: "#ea580c", very_high: "#dc2626" };

export const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
export function usdText(x: number | null) {
  if (x === null) return "n/a";
  if (x < 1) return "<$1";
  if (x < 10_000) return `$${Math.round(x).toLocaleString("en-US")}`;
  if (x < 1e6) return `$${(x / 1e3).toFixed(x < 1e5 ? 1 : 0)}K`;
  if (x < 1e9) return `$${(x / 1e6).toFixed(x < 1e7 ? 2 : 1)}M`;
  return `$${(x / 1e9).toFixed(2)}B`;
}
const int = (n: number) => n.toLocaleString("en-US");
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

/** One-line summary used for the card, OG description and share text. */
export function headline(r: Report) {
  if (r.kind === "enshrinc_vault") return "Enshrinc vault: no ed25519 key, guarded by a hash-based SHRINCS key";
  if (r.kind === "program") return "Program account: its code decides what moves, not an ed25519 key (check who holds the upgrade authority)";
  if (r.kind !== "wallet") return "Program-derived address: there is no private key to recover";
  if (!r.txCount) return "This public key has not been used on-chain yet";
  const days = r.daysPublic === null ? "" : ` for ${int(r.daysPublic)} day${r.daysPublic === 1 ? "" : "s"}`;
  return `Public key on display${days}, ${usdText(r.usd)} behind it`;
}

export function cardSvg(r: Report) {
  const W = 1200, H = 630, color = LEVEL_COLOR[r.level];
  const stats: [string, string][] = r.kind === "wallet"
    ? [["Value behind key", usdText(r.usd)], ["Public for", r.daysPublic === null ? "n/a" : `${int(r.daysPublic)} day${r.daysPublic === 1 ? "" : "s"}`], ["Signatures", `${r.signedExact ? "" : "≈"}${int(r.signed)}`]]
    : r.kind === "enshrinc_vault" ? [["Value", usdText(r.usd)], ["ed25519 key", "none"], ["Guarded by", "SHRINCS"]]
    : [["Value", usdText(r.usd)], r.kind === "program" ? ["Signs for it", "its code"] : ["Private key", "none"], ["Type", r.kind === "program" ? "Program" : "PDA"]];
  const note = r.kind === "wallet"
    ? ["On Solana the address is the ed25519 public key. Shor's", "algorithm on a large quantum computer could recover its private key."]
    : r.kind === "program" ? ["A program account is run by its code, not by a key.", "The key to check is the one holding its upgrade authority."]
    : ["This address has no ed25519 private key,", "so there is nothing for Shor's algorithm to recover."];
  // gauge: 270° arc, score fills it
  const cx = 930, cy = 300, rad = 150, start = 135, sweep = 270;
  const pt = (deg: number) => [cx + rad * Math.cos((deg * Math.PI) / 180), cy + rad * Math.sin((deg * Math.PI) / 180)];
  const arc = (from: number, to: number) => { const [x1, y1] = pt(from), [x2, y2] = pt(to); return `M${x1.toFixed(1)} ${y1.toFixed(1)} A${rad} ${rad} 0 ${to - from > 180 ? 1 : 0} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`; };
  const filled = (sweep * clamp(r.score, 0, 100)) / 100;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<rect width="${W}" height="${H}" fill="#f4f5f7"/>
<rect x="32" y="32" width="${W - 64}" height="${H - 64}" rx="36" fill="#ffffff"/>
<g transform="translate(96 104) scale(0.62)" fill="#7c42fa"><ellipse cx="0" cy="-17.53" rx="19.89" ry="14.5"/><ellipse cx="0" cy="17.53" rx="19.89" ry="14.5"/><ellipse cx="-30.38" cy="0" rx="6.65" ry="15.28"/><ellipse cx="30.38" cy="0" rx="6.65" ry="15.28"/></g>
<text x="128" y="114" font-family="Geist" font-weight="600" font-size="30" fill="#0b0b10">Enshrinc</text>
<text x="80" y="196" font-family="Geist" font-weight="600" font-size="54" fill="#0b0b10">Quantum exposure</text>
<text x="80" y="246" font-family="Geist Mono" font-weight="500" font-size="30" fill="#6b6b78">${esc(short(r.address))}</text>
${stats.map(([k, v], i) => `<text x="${80 + i * 215}" y="350" font-family="Geist" font-size="22" fill="#6b6b78">${esc(k)}</text><text x="${80 + i * 215}" y="392" font-family="Geist" font-weight="600" font-size="36" fill="#0b0b10">${esc(v)}</text>`).join("\n")}
<path d="M80 438 H700" stroke="#ececf1" stroke-width="2"/>
${note.map((t, i) => `<text x="80" y="${482 + i * 32}" font-family="Geist" font-size="22" fill="#6b6b78">${esc(t)}</text>`).join("\n")}
<path d="${arc(start, start + sweep)}" stroke="#ececf1" stroke-width="28" fill="none" stroke-linecap="round"/>
${filled > 0.5 ? `<path d="${arc(start, start + filled)}" stroke="${color}" stroke-width="28" fill="none" stroke-linecap="round"/>` : ""}
<text x="${cx}" y="${cy + 30}" text-anchor="middle" font-family="Geist" font-weight="600" font-size="104" fill="#0b0b10">${r.score}</text>
<text x="${cx}" y="${cy + 72}" text-anchor="middle" font-family="Geist" font-size="26" fill="#6b6b78">out of 100</text>
<text x="${cx}" y="${cy + 196}" text-anchor="middle" font-family="Geist" font-weight="600" font-size="34" fill="${color}">${esc(LEVEL_TEXT[r.level])}</text>
<text x="80" y="${H - 64}" font-family="Geist" font-weight="600" font-size="24" fill="#7c42fa">Scan any Solana address: app.enshrinc.com/scan</text>
</svg>`;
}

const FONT_DIR = fileURLToPath(new URL("../assets/fonts/", import.meta.url));
let resvg: Promise<any> | null = null;
let fontFiles: string[] | null = null;

/** PNG of the share card (1200×630, what X shows for summary_large_image). */
export async function cardPng(r: Report): Promise<Buffer> {
  resvg ??= import("@resvg/resvg-js");
  const { Resvg } = await resvg;
  fontFiles ??= ["Geist-Regular.ttf", "Geist-SemiBold.ttf", "GeistMono-Medium.ttf"].map((f) => FONT_DIR + f);
  const out = new Resvg(cardSvg(r), { font: { fontFiles, loadSystemFonts: false, defaultFontFamily: "Geist" }, fitTo: { mode: "original" } }).render().asPng();
  return Buffer.from(out);
}

// ---------------- link preview page ----------------

/** /scan/<address> HTML for link previews: the web app's index.html with the report's OG tags. */
export async function scanPageHtml(c: Ctx, address: string | null, visible: boolean, report: Report | null) {
  if (!c.env.webIndexPath) throw new ApiError(404, "not_found", "Not found");
  const html = await readFile(c.env.webIndexPath, "utf8");
  if (!visible) return html;
  const title = report ? `Quantum exposure ${report.score}/100: ${short(report.address)}` : "Quantum Exposure Scanner · Enshrinc";
  const desc = report
    ? `${headline(report)}. On Solana the address is the ed25519 public key. Check any wallet's quantum exposure.`
    : "Paste any Solana address: see how long its ed25519 public key has been on display, what sits behind it and its quantum exposure score.";
  const image = report ? `${c.env.publicApiUrl}/v1/scan/${report.address}/card.png?v=${report.scannedAt}` : null;
  const url = `${c.env.appUrl}/scan${address ? `/${address}` : ""}`;
  const tags = [
    `<meta property="og:title" content="${esc(title)}">`, `<meta property="og:description" content="${esc(desc)}">`,
    `<meta property="og:url" content="${esc(url)}">`, `<meta property="og:type" content="website">`,
    ...(image ? [`<meta property="og:image" content="${esc(image)}">`, `<meta property="og:image:width" content="1200">`, `<meta property="og:image:height" content="630">`, `<meta name="twitter:image" content="${esc(image)}">`] : []),
    `<meta name="twitter:card" content="${image ? "summary_large_image" : "summary"}">`,
    `<meta name="twitter:title" content="${esc(title)}">`, `<meta name="twitter:description" content="${esc(desc)}">`,
  ].join("");
  return html.replace(/<meta (property|name)="(og:[^"]+|twitter:[^"]+)"[^>]*>/g, "").replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`).replace("</head>", `${tags}</head>`);
}
