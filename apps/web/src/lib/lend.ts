// Lend your bag in the browser: the trader's mandate keys, invite links, joining, and the terms
// form shared by "invite link" and "request" mandates.
//
// Keys reuse the session-key store (encrypted with this browser's non-extractable device key):
//  - "lend"        trader side: keys this browser trades mandates with
//  - "lend-invite" owner side: the key put in an invite link, kept so the link can be shown again
// An invite link carries the key's secret in the #fragment, which browsers never send to a server.
import bs58 from "bs58";
import { api, type RulesJson } from "./api.ts";
import { sessionKeys } from "./sessions.ts";
import { toBase } from "./format.ts";

export const TRADER = "lend";
export const INVITE = "lend-invite";

/** /m/<mandate> (mandate page) and /desk (trader desk): outside the wallet shell, login only. */
export const mandatePath = () => /^\/m\/([1-9A-HJ-NP-Za-km-z]{32,44})\/?$/.exec(location.pathname)?.[1] ?? null;
export const isDesk = () => /^\/desk\/?$/.test(location.pathname);

export const inviteLink = (mandate: string, secret: string) => `${location.origin}/m/${mandate}#k=${secret}`;
export const inviteSecret = () => new URLSearchParams(location.hash.slice(1)).get("k");

/** Import the key from an invite link into this browser and prove it to the API (joins the mandate). */
export async function join(mandate: string, secret: string) {
  const pub = await sessionKeys.import(TRADER, secret, `Mandate ${mandate.slice(0, 4)}`);
  const sk = await sessionKeys.get(pub, TRADER);
  if (!sk) throw new Error("Could not store the key on this device");
  const { message } = await api.lend.claimMessage(mandate);
  const r = await api.lend.claim(mandate, bs58.encode(sk.sign(new TextEncoder().encode(message))));
  history.replaceState(null, "", location.pathname); // drop the secret from the address bar
  return r.mandate;
}

export const traderKey = (pub: string) => sessionKeys.get(pub, TRADER);
export const hasTraderKey = async (pub: string) => (await sessionKeys.list(TRADER)).some((k) => k.pubkey === pub);

/** Owner: a fresh key for an invite link, kept on this device so the link can be copied again. */
export const newInviteKey = (label: string) => sessionKeys.create(INVITE, label);
export async function inviteFor(mandate: string, key: string) {
  if (!(await sessionKeys.list(INVITE)).some((k) => k.pubkey === key)) return null;
  return inviteLink(mandate, await sessionKeys.export(key, INVITE));
}

// ---------- terms form ----------
export interface Terms { amountSol: string; sharePct: string; days: string; perTradeSol: string; dailySol: string; slippagePct: string; routes: number }
export const DEFAULT_TERMS: Terms = { amountSol: "", sharePct: "20", days: "30", perTradeSol: "", dailySol: "", slippagePct: "5", routes: 7 };

/** Readable problems with the form, or the API shapes. */
export function termsOf(t: Terms, spendableLamports: bigint | null): { err: string | null; amount?: bigint; shareBps?: number; rules?: RulesJson } {
  let amount: bigint, perTrade: bigint, daily: bigint;
  try { amount = toBase(t.amountSol || "0", 9); perTrade = toBase(t.perTradeSol || t.amountSol || "0", 9); daily = toBase(t.dailySol || t.amountSol || "0", 9); } catch { return { err: "Enter amounts in SOL" }; }
  const share = Number(t.sharePct), days = Number(t.days), slip = Number(t.slippagePct);
  if (amount <= 0n) return { err: "Enter how much SOL the trader manages" };
  if (spendableLamports !== null && amount > spendableLamports) return { err: "More than your wallet holds" };
  if (!(share >= 0 && share <= 50)) return { err: "Trader’s share: 0–50% of profit" };
  if (!(days >= 1 && days <= 365)) return { err: "Term: 1–365 days" };
  if (perTrade <= 0n || daily <= 0n) return { err: "Limits must be above 0" };
  if (!(slip > 0 && slip <= 50)) return { err: "Max slippage: up to 50%" };
  if (!t.routes) return { err: "Allow at least one route" };
  return {
    err: null, amount, shareBps: Math.round(share * 100),
    rules: { mode: "any", routes: t.routes, maxSlippageBps: Math.round(slip * 100), perTradeLamports: perTrade.toString(), dailyLamports: daily.toString(), expiresAt: Math.floor(Date.now() / 1000) + Math.round(days * 86400), mints: [] },
  };
}
