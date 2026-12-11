// Wallet history events in words: titles, details, amounts and the icon/tone of each kind.
import { RiArrowDownLine, RiArrowUpLine, RiCloseCircleLine, RiDownloadLine, RiErrorWarningLine, RiKey2Line, RiSendPlaneLine, RiSafe2Line, RiSettings3Line } from "@remixicon/react";
import type { HistoryEvent, TokenInfo } from "./api.ts";
import { fromBase, short, sol } from "./format.ts";

const TITLE: Record<string, string> = {
  deposit: "Deposit", withdraw: "Withdrawal", swap: "Trade", session_create: "Session key created", session_update: "Session key changed",
  session_revoke: "Session key revoked", vault_create: "Wallet created", rejected: "Rejected transaction",
};
const LEND_TITLE: Record<string, string> = { mandate_create: "Lent to a trader", mandate_close: "Mandate closed", mandate_sweep: "Position back from a mandate" };
export const eventTitle = (e: HistoryEvent, sym?: string) => LEND_TITLE[e.kind] ??
  (e.kind === "swap" ? `${e.side === "sell" ? "Sell" : "Buy"}${sym ? ` ${sym}` : ""}` : (TITLE[e.kind] ?? e.kind) + (sym && (e.kind === "deposit" || e.kind === "withdraw") ? ` ${sym}` : ""));

export const KIND_ICON = (e: HistoryEvent) =>
  e.kind === "deposit" ? RiDownloadLine : e.kind === "withdraw" ? RiSendPlaneLine : e.kind === "swap" ? (e.side === "sell" ? RiArrowDownLine : RiArrowUpLine)
  : e.kind === "session_revoke" ? RiCloseCircleLine : e.kind === "session_update" ? RiSettings3Line : e.kind.startsWith("session") ? RiKey2Line : e.kind === "vault_create" ? RiSafe2Line : RiErrorWarningLine;
export const KIND_TONE = (e: HistoryEvent) =>
  !e.ok ? "bg-down-soft text-down" : e.kind === "deposit" ? "bg-accent-100 text-accent-700" : e.kind === "swap" ? (e.side === "sell" ? "bg-warn-soft text-warn" : "bg-up-soft text-up")
  : e.kind === "session_revoke" ? "bg-down-soft text-down" : "bg-app-tray text-foreground-icon-primary";

export function eventSym(e: HistoryEvent, tokens: Record<string, TokenInfo>) {
  if (!e.mint) return e.kind === "deposit" || e.kind === "withdraw" ? "SOL" : undefined;
  return tokens[e.mint]?.symbol ?? short(e.mint);
}

/** Signed amount shown in the Amount column, e.g. "+2 SOL", "−800 WIF". */
export function eventAmount(e: HistoryEvent, tokens: Record<string, TokenInfo>): { main: string; sub?: string } {
  const t = e.mint ? tokens[e.mint] : undefined;
  const sym = eventSym(e, tokens);
  const tok = e.amount && e.mint ? `${fromBase(e.amount, t?.decimals ?? 0)} ${sym}` : null;
  if (e.kind === "swap") {
    const s = `${sol(e.solAmount ?? 0)} SOL`;
    return e.side === "sell" ? { main: `−${tok ?? sym}`, sub: `+${s}` } : { main: `+${tok ?? sym}`, sub: `−${s}` };
  }
  if (e.kind === "deposit") return { main: `+${e.mint ? tok ?? "" : `${sol(e.solAmount ?? e.amount ?? 0)} SOL`}` };
  if (e.kind === "withdraw") return { main: `−${e.mint ? tok ?? "" : `${sol(e.solAmount ?? e.amount ?? 0)} SOL`}` };
  if (e.kind === "mandate_create") return { main: `−${sol(e.solAmount ?? 0)} SOL` };
  if (e.kind === "mandate_close") return { main: `+${sol(e.solAmount ?? 0)} SOL` };
  if (e.kind === "mandate_sweep") return { main: `+${tok ?? sym ?? ""}` };
  return { main: "—" };
}

export function eventDetail(e: HistoryEvent) {
  const parts: string[] = [];
  if (e.counterparty && (e.kind === "withdraw" || e.kind === "deposit")) parts.push(`${e.kind === "withdraw" ? "to" : "from"} ${short(e.counterparty)}`);
  if (e.counterparty && e.kind.startsWith("mandate_")) parts.push(`mandate ${short(e.counterparty)}`);
  if (e.kind === "swap" && e.fee) parts.push(`fee ${sol(e.fee, 6)} SOL`);
  if (e.error) parts.push(e.error);
  return parts.join(" · ");
}

/** Every loaded event as CSV (for "Export CSV"). */
export function eventsCsv(items: HistoryEvent[], tokens: Record<string, TokenInfo>) {
  const esc = (v: unknown) => { const s = v === null || v === undefined ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const rows = [["time", "kind", "side", "status", "token", "mint", "amount", "sol", "fee_sol", "session_key", "counterparty", "error", "signature"]];
  for (const e of items) {
    const t = e.mint ? tokens[e.mint] : undefined;
    rows.push([e.time, e.kind, e.side ?? "", e.ok ? "ok" : "failed", t?.symbol ?? (e.mint ? "" : "SOL"), e.mint ?? "", e.amount && e.mint ? fromBase(e.amount, t?.decimals ?? 0, 12).replace(/,/g, "") : "", e.solAmount ? sol(e.solAmount, 9).replace(/,/g, "") : "", e.fee ? sol(e.fee, 9) : "", e.sessionKey ?? "", e.counterparty ?? "", e.error ?? "", e.signature]);
  }
  return rows.map((r) => r.map(esc).join(",")).join("\n");
}
export function download(name: string, text: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
