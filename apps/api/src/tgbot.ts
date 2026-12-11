// Telegram trading bot (hidden update "tgbot").
//
// A private chat is linked to one vault and one session key the owner already trusted to the
// server for orders (order_keys, AES-256-GCM). The bot trades only through that key, exactly like
// an order fill (orders.tradeWithKey): quote with the key's rules -> the key signs those bytes ->
// relayer co-signs -> Jito. A session key can only swap inside its own vault; the bot has no path
// to a SHRINCS action, so it cannot withdraw, change rules or create keys. Never paste keys here.
//
// Linking: the app asks for a one-time code (10 min) -> t.me/<bot>?start=<code> -> /start <code>
// binds chat_id to the user, vault and key. Webhook mode, secret header, per-chat rate limit,
// update_id dedupe (Telegram retries a slow webhook; a retried "Buy" must not buy twice).
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import type { Ctx } from "./ctx.ts";
import type { KV } from "./kv.ts";
import type { FlagState } from "./settings.ts";
import type { TokenInfo } from "./market.ts";
import { ApiError } from "./errors.ts";
import { ownedVault } from "./vaults.ts";
import { logError } from "./db.ts";
import type { User } from "./auth.ts";
import type { FillResult, Order } from "./orders.ts";
import { dailyLeft, MODE, WSOL_MINT, type SessionState } from "../../../packages/enshrinc-sdk/src/index.ts";

export const CODE_TTL_SEC = 600;
export const PER_MINUTE = 30;
export const BUY_PRESETS = [0.1, 0.5, 1];
export const SELL_PRESETS = [25, 50, 100];
export const TP_PRESETS = [25, 50, 100];
export const SL_PRESETS = [10, 20, 30];
export const DEFAULT_SLIPPAGE_BPS = 1000;

export interface Link { chatId: number; userId: number; vault: string; sessionKey: string; username: string | null }
export interface KeyInfo { rules: SessionState["rules"]; dailyLeftLamports: bigint }
export interface Balances { solLamports: bigint; solUsd: number | null; totalUsd: number; tokens: { mint: string; symbol: string | null; amount: bigint; decimals: number; usd: number | null }[] }
export interface Position { mint: string; symbol: string | null; amount: string; decimals: number | null; costBasisLamports: number; valueLamports: number | null; realizedPnlLamports: number; unrealizedPnlLamports: number | null }
export interface TgApi { call(method: string, params: Record<string, unknown>): Promise<any> }

/** Everything the bot touches, so the unit tests run it on mocks. */
export interface BotDeps {
  tg: TgApi;
  kv: KV;
  flag(): Promise<FlagState>;
  ordersOn(): Promise<boolean>;
  appUrl: string;
  links: {
    get(chatId: number): Promise<Link | null>;
    /** Use a one-time code: link (or re-link) this chat. null = unknown / used / expired code. */
    claim(code: string, chatId: number, username: string | null): Promise<Link | null>;
    remove(chatId: number): Promise<void>;
  };
  token(mint: string): Promise<TokenInfo | null>;
  keyInfo(l: Link): Promise<KeyInfo>;
  balances(vault: string): Promise<Balances>;
  positions(vault: string): Promise<Position[]>;
  trade(l: Link, t: { mint: string; side: "buy" | "sell"; amount: bigint | null; sellBps?: number; slippageBps: number }): Promise<FillResult>;
  orders: {
    create(l: Link, b: { mint: string; kind: "take_profit" | "stop_loss"; triggerPct: number; sellBps: number; slippageBps: number }): Promise<{ id: string; triggerPrice: number | null; groupId: string | null }>;
    list(l: Link): Promise<{ id: string; mint: string; kind: string; triggerPrice: number | null; stopPrice: number | null; amount: string | null; sellBps: number | null; status: string }[]>;
    cancel(l: Link, id: string): Promise<void>;
  };
  log(source: string, e: unknown): Promise<void>;
}

// ---------------- formatting ----------------

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export function usd(x: number | null | undefined): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return "—";
  const a = Math.abs(x);
  if (a >= 1e9) return `$${(x / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(x / 1e6).toFixed(2)}M`;
  if (a >= 1e4) return `$${(x / 1e3).toFixed(1)}K`;
  if (a >= 1) return `$${x.toFixed(2)}`;
  if (a === 0) return "$0";
  return `$${x.toPrecision(3)}`; // token prices like $0.0000123
}
export function sol(lamports: bigint | number | null): string {
  if (lamports === null) return "—";
  const n = Number(lamports) / 1e9;
  const a = Math.abs(n);
  return `${a >= 100 ? n.toFixed(1) : a >= 1 ? n.toFixed(3) : a >= 0.001 ? n.toFixed(4) : n === 0 ? "0" : n.toPrecision(2)} SOL`;
}
const signed = (lamports: number | null) => (lamports === null ? "—" : `${lamports >= 0 ? "+" : "−"}${sol(Math.abs(lamports))}`);
export function units(raw: bigint | string, decimals: number | null): string {
  const n = Number(raw) / 10 ** (decimals ?? 0);
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(2)}K`;
  return n.toLocaleString("en-US", { maximumFractionDigits: 4 });
}
const STAGE: Record<TokenInfo["stage"], string> = { bonding_curve: "pump.fun bonding curve", graduated: "graduated (PumpSwap)", amm: "DEX pool", unknown: "unknown" };
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

const RULE_TEXT: Record<string, string> = {
  per_trade_limit: "Above this key's per-trade limit",
  daily_limit: "Above what is left of this key's daily limit",
  token_not_allowed: "This token is not on the key's allowed list",
  slippage: "Slippage is above the key's maximum",
  expired: "This session key has expired",
  route_not_allowed: "This route (pump.fun / PumpSwap / Jupiter) is not allowed for this key",
  price_impact: "Price impact is too high for this key's slippage rule",
  stealth_spread: "Stealth spread this token over several addresses",
};
/** The same readable text the web app shows (lib/api.ts errorText), plus the bot's own cases. */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "rule_violation") return `Blocked by key rule: ${RULE_TEXT[String(e.details.rule)] ?? e.details.rule}. ${e.message}`;
    if (e.code === "paused") return `${e.message} Withdrawals with your SHRINCS key are never paused.`;
    if (e.code === "key_missing") return "The server no longer has this session key. In the app: Keys → trust a key for orders → Connect Telegram again.";
    if (e.code === "not_configured") return "Trading from Telegram is not available right now.";
    if (e.status >= 500 && e.code === "internal") return "Something went wrong. Try again in a moment.";
    return e.message;
  }
  return "Something went wrong. Try again in a moment.";
}

/** First Solana address in a message (a bare CA or a pump.fun / dexscreener / solscan link). */
export function findMint(text: string): string | null {
  for (const m of text.matchAll(/[1-9A-HJ-NP-Za-km-z]{32,44}/g)) {
    try { if (new PublicKey(m[0]).toBase58() === m[0]) return m[0]; } catch { /* not an address */ }
  }
  return null;
}
/** A pasted private / session key (32 or 64 bytes base58, longer than any address)? */
export function looksLikeSecret(text: string): boolean {
  for (const m of text.matchAll(/[1-9A-HJ-NP-Za-km-z]{80,90}/g)) {
    try { if (bs58.decode(m[0]).length === 64) return true; } catch { /* no */ }
  }
  return false;
}
/** "0.25", "0,25", "0.25 sol" -> lamports; null when it is not a positive amount. */
export function parseSol(text: string): bigint | null {
  const m = text.trim().replace(",", ".").match(/^(\d+(?:\.\d{1,9})?|\.\d{1,9})\s*(sol)?$/i);
  if (!m) return null;
  const [w, f = ""] = m[1].split(".");
  const v = BigInt(w || "0") * 1_000_000_000n + BigInt((f + "000000000").slice(0, 9));
  return v > 0n ? v : null;
}

type Kb = { text: string; callback_data?: string; url?: string }[][];
const btn = (text: string, data: string) => ({ text, callback_data: data });

// Callback data (<= 64 bytes): b|mint|lamports  bx|mint  s|mint|pct  o|mint  t|mint|pct  l|mint|pct  x|orderId  r|mint  pos  bal  ord  key
function tokenKeyboard(mint: string, ordersOn: boolean): Kb {
  const rows: Kb = [
    [...BUY_PRESETS.map((x) => btn(`Buy ${x} SOL`, `b|${mint}|${Math.round(x * 1e9)}`)), btn("Buy X SOL", `bx|${mint}`)],
    SELL_PRESETS.map((p) => btn(`Sell ${p}%`, `s|${mint}|${p}`)),
  ];
  rows.push(ordersOn ? [btn("Take profit / Stop loss", `o|${mint}`), btn("↻ Refresh", `r|${mint}`)] : [btn("↻ Refresh", `r|${mint}`)]);
  return rows;
}
const MENU: Kb = [[btn("Positions", "pos"), btn("Balance", "bal")], [btn("Orders", "ord"), btn("Key rules", "key")]];

// ---------------- the bot ----------------

export class Bot {
  d: BotDeps;
  constructor(d: BotDeps) { this.d = d; }

  private send(chatId: number, text: string, kb?: Kb) {
    return this.d.tg.call("sendMessage", { chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true, ...(kb ? { reply_markup: { inline_keyboard: kb } } : {}) });
  }

  /** Entry point for one webhook update. Never throws (the webhook already answered 200). */
  async handle(u: any): Promise<void> {
    try {
      if (typeof u?.update_id === "number" && !(await this.d.kv.setNx(`tg:upd:${u.update_id}`, "1", 86_400))) return; // Telegram retry
      const flag = await this.d.flag();
      if (flag === "off") return;
      const msg = u.message, cq = u.callback_query;
      const chat = msg?.chat ?? cq?.message?.chat;
      if (!chat || typeof chat.id !== "number") return;
      if (chat.type !== "private") { if (msg) await this.send(chat.id, "I only work in a private chat."); return; }
      if (!(await this.allow(chat.id))) { if (cq) await this.d.tg.call("answerCallbackQuery", { callback_query_id: cq.id, text: "Too many requests; wait a minute." }); return; }
      if (msg) await this.onMessage(chat.id, msg);
      else if (cq) await this.onCallback(chat.id, cq);
    } catch (e) { await this.d.log("tgbot", e).catch(() => {}); }
  }

  /** Per-chat rate limit; the first refusal in a minute says so. */
  async allow(chatId: number): Promise<boolean> {
    const n = await this.d.kv.incrBy(`tg:rl:${chatId}:${Math.floor(Date.now() / 60_000)}`, 1, 120);
    if (n === PER_MINUTE + 1) await this.send(chatId, "Too many requests. Wait a minute.").catch(() => {});
    return n <= PER_MINUTE;
  }

  private async onMessage(chatId: number, msg: any) {
    const text = typeof msg.text === "string" ? msg.text.trim() : "";
    if (!text) return;
    if (looksLikeSecret(text)) {
      await this.d.tg.call("deleteMessage", { chat_id: chatId, message_id: msg.message_id }).catch(() => {});
      await this.send(chatId, "⚠️ That looked like a private key, so I deleted it. Never paste keys into Telegram. To trade here, trust a session key in the app (Keys) and tap Connect Telegram.");
      return;
    }
    const [cmd, arg] = text.split(/\s+/, 2);
    if (cmd === "/start" && arg) return this.link(chatId, arg, msg.from?.username ?? null);
    const l = await this.d.links.get(chatId);
    if (!l) {
      await this.send(chatId, `This chat is not connected.\n\nOpen <a href="${this.d.appUrl}">the Enshrinc app</a> → Keys → trust a session key for orders → <b>Connect Telegram</b>, then tap the link it gives you.`);
      return;
    }
    // a custom amount we asked for
    const waiting = await this.d.kv.get(`tg:await:${chatId}`);
    if (waiting && !text.startsWith("/")) {
      await this.d.kv.del(`tg:await:${chatId}`);
      const lamports = parseSol(text);
      if (lamports === null) { await this.send(chatId, "That is not an amount. Tap Buy X SOL again and send e.g. <code>0.25</code>."); return; }
      return this.buy(chatId, l, waiting, lamports);
    }
    switch (cmd.split("@")[0]) {
      case "/start": case "/help": case "/menu": return this.help(chatId, l);
      case "/positions": return this.positions(chatId, l);
      case "/balance": return this.balance(chatId, l);
      case "/orders": return this.orderList(chatId, l);
      case "/key": return this.keyRules(chatId, l);
      case "/disconnect":
        await this.d.links.remove(chatId);
        await this.send(chatId, "Disconnected. This chat can no longer trade. The key stays trusted for your orders; remove it in the app (Keys) if you want.");
        return;
    }
    const mint = findMint(text);
    if (mint) return this.card(chatId, l, mint);
    await this.send(chatId, "Send a token address (CA) to trade it, or use the menu.", MENU);
  }

  private async link(chatId: number, code: string, username: string | null) {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(code)) { await this.send(chatId, "This link is not valid. Get a new one in the app (Keys → Connect Telegram)."); return; }
    const l = await this.d.links.claim(code, chatId, username);
    if (!l) { await this.send(chatId, "This link has expired or was already used. Get a new one in the app (Keys → Connect Telegram)."); return; }
    await this.send(chatId, `✅ Connected to wallet <code>${short(l.vault)}</code> with session key <code>${short(l.sessionKey)}</code>.\n\nI trade only with this key and only under its rules. I can't withdraw or move funds out of your wallet.\n\nSend a token address (CA) to start.`, MENU);
  }

  private async help(chatId: number, l: Link) {
    await this.send(chatId, [
      `<b>Enshrinc</b> · wallet <code>${short(l.vault)}</code> · key <code>${short(l.sessionKey)}</code>`, "",
      "Send a token address (CA) → card with Buy / Sell.",
      "/positions — open positions with PnL", "/balance — SOL and tokens", "/orders — take profit / stop loss", "/key — what this key is allowed to do", "/disconnect — unlink this chat", "",
      "Withdrawals need your SHRINCS key in the app. This bot can't withdraw.",
    ].join("\n"), MENU);
  }

  private async slippage(l: Link) {
    const k = await this.d.keyInfo(l);
    return Math.max(1, Math.min(DEFAULT_SLIPPAGE_BPS, k.rules.maxSlippageBps));
  }

  async card(chatId: number, l: Link, mint: string, editId?: number) {
    const [t, bal, ordersOn] = await Promise.all([this.d.token(mint), this.d.balances(l.vault).catch(() => null), this.d.ordersOn()]);
    if (mint === WSOL_MINT.toBase58()) { await this.send(chatId, "That is SOL. Send the address of the token you want to trade."); return; }
    if (!t) { await this.send(chatId, `No token found at <code>${esc(mint)}</code>.`); return; }
    const held = bal?.tokens.find((x) => x.mint === mint);
    const lines = [
      `<b>${esc(t.name)}</b> ($${esc(t.symbol)})${t.verified ? " ✓" : ""}`,
      `<code>${mint}</code>`, "",
      `Price: <b>${usd(t.priceUsd)}</b>${t.priceChange24h !== null ? ` (${t.priceChange24h >= 0 ? "+" : ""}${t.priceChange24h.toFixed(1)}% 24h)` : ""}`,
      `Market cap: ${usd(t.mcapUsd)}`, `Liquidity: ${usd(t.liquidityUsd)}`, `Stage: ${STAGE[t.stage]}`, "",
      `You hold: ${held ? `${units(held.amount, held.decimals)} (${usd(held.usd)})` : "0"}`,
      `Wallet: ${bal ? sol(bal.solLamports) : "—"}`,
    ];
    const kb = tokenKeyboard(mint, ordersOn);
    if (editId) await this.d.tg.call("editMessageText", { chat_id: chatId, message_id: editId, text: lines.join("\n"), parse_mode: "HTML", disable_web_page_preview: true, reply_markup: { inline_keyboard: kb } }).catch(() => {});
    else await this.send(chatId, lines.join("\n"), kb);
  }

  private async onCallback(chatId: number, cq: any) {
    const data = String(cq.data ?? "");
    const ack = (text?: string) => this.d.tg.call("answerCallbackQuery", { callback_query_id: cq.id, ...(text ? { text } : {}) }).catch(() => {});
    const l = await this.d.links.get(chatId);
    if (!l) { await ack("This chat is not connected"); return; }
    const [op, a, b] = data.split("|");
    const mintOk = (m: string | undefined): m is string => !!m && findMint(m) === m;
    switch (op) {
      case "pos": await ack(); return this.positions(chatId, l);
      case "bal": await ack(); return this.balance(chatId, l);
      case "ord": await ack(); return this.orderList(chatId, l);
      case "key": await ack(); return this.keyRules(chatId, l);
      case "r": if (!mintOk(a)) break; await ack("Refreshed"); return this.card(chatId, l, a, cq.message?.message_id);
      case "b": {
        if (!mintOk(a) || !/^\d{1,12}$/.test(b ?? "")) break;
        await ack(`Buying ${sol(BigInt(b))}…`);
        return this.buy(chatId, l, a, BigInt(b));
      }
      case "bx":
        if (!mintOk(a)) break;
        await this.d.kv.set(`tg:await:${chatId}`, a, 300);
        await ack();
        await this.send(chatId, "How much SOL? Send a number, e.g. <code>0.25</code>.");
        return;
      case "s": {
        const pct = Number(b);
        if (!mintOk(a) || !SELL_PRESETS.includes(pct)) break;
        await ack(`Selling ${pct}%…`);
        return this.sell(chatId, l, a, pct * 100);
      }
      case "o":
        if (!mintOk(a)) break;
        await ack();
        await this.send(chatId, "Sell 100% of this token when the price reaches:\n\n<b>Take profit</b> — above the current price\n<b>Stop loss</b> — below it\n\nPlace both and the first to fill cancels the other.", [
          TP_PRESETS.map((p) => btn(`TP +${p}%`, `t|${a}|${p}`)),
          SL_PRESETS.map((p) => btn(`SL −${p}%`, `l|${a}|${p}`)),
        ]);
        return;
      case "t": case "l": {
        const pct = Number(b);
        if (!mintOk(a) || !(op === "t" ? TP_PRESETS : SL_PRESETS).includes(pct)) break;
        await ack();
        return this.placeOrder(chatId, l, a, op === "t" ? "take_profit" : "stop_loss", pct);
      }
      case "x":
        if (!/^[0-9a-f-]{36}$/.test(a ?? "")) break;
        try { await this.d.orders.cancel(l, a); await ack("Cancelled"); await this.send(chatId, "Order cancelled."); } catch (e) { await ack(); await this.send(chatId, `❌ ${esc(errorText(e))}`); }
        return;
    }
    await ack("Unknown button");
  }

  /** One trade at a time per chat (a double tap must not buy twice). */
  private async locked(chatId: number, f: () => Promise<void>) {
    const k = `tg:busy:${chatId}`;
    if (!(await this.d.kv.setNx(k, "1", 90))) { await this.send(chatId, "Still working on your last trade. One moment."); return; }
    try { await f(); } finally { await this.d.kv.del(k); }
  }

  async buy(chatId: number, l: Link, mint: string, lamports: bigint) {
    await this.locked(chatId, async () => {
      try {
        const slippageBps = await this.slippage(l);
        const t = await this.d.token(mint).catch(() => null);
        const r = await this.d.trade(l, { mint, side: "buy", amount: lamports, slippageBps });
        await this.d.kv.set(`tg:sig:${r.signature}`, "1", 86_400);
        await this.send(chatId, `✅ Bought ${t ? units(r.outAmount, t.decimals) : r.outAmount} $${esc(t?.symbol ?? short(mint))} for ${sol(BigInt(r.inAmount))}\n<a href="https://solscan.io/tx/${r.signature}">View transaction</a>`, [[btn("Open token", `r|${mint}`), btn("Positions", "pos")]]);
      } catch (e) {
        await this.reportError(chatId, e);
      }
    });
  }

  async sell(chatId: number, l: Link, mint: string, bps: number) {
    await this.locked(chatId, async () => {
      try {
        const slippageBps = await this.slippage(l);
        const t = await this.d.token(mint).catch(() => null);
        const r = await this.d.trade(l, { mint, side: "sell", amount: null, sellBps: bps, slippageBps });
        await this.d.kv.set(`tg:sig:${r.signature}`, "1", 86_400);
        await this.send(chatId, `✅ Sold ${t ? units(r.inAmount, t.decimals) : r.inAmount} $${esc(t?.symbol ?? short(mint))} for ${sol(BigInt(r.outAmount))}\n<a href="https://solscan.io/tx/${r.signature}">View transaction</a>`, [[btn("Open token", `r|${mint}`), btn("Positions", "pos")]]);
      } catch (e) {
        await this.reportError(chatId, e);
      }
    });
  }

  private async reportError(chatId: number, e: unknown) {
    if (!(e instanceof ApiError) || e.status >= 500) await this.d.log("tgbot_trade", e);
    await this.send(chatId, `❌ ${esc(errorText(e))}`);
  }

  private async placeOrder(chatId: number, l: Link, mint: string, kind: "take_profit" | "stop_loss", pct: number) {
    if (!(await this.d.ordersOn())) { await this.send(chatId, "Orders are not available right now."); return; }
    try {
      const o = await this.d.orders.create(l, { mint, kind, triggerPct: pct, sellBps: 10_000, slippageBps: await this.slippage(l) });
      await this.send(chatId, `✅ ${kind === "take_profit" ? "Take profit" : "Stop loss"} placed: sell 100% at ${usd(o.triggerPrice)} (${kind === "take_profit" ? "+" : "−"}${pct}%).${o.groupId ? "\nPaired with your other order on this token: the first to fill cancels the other." : ""}\nI'll message you when it fills.`, [[btn("Orders", "ord")]]);
    } catch (e) { await this.reportError(chatId, e); }
  }

  async positions(chatId: number, l: Link) {
    const list = (await this.d.positions(l.vault)).filter((p) => p.amount !== "0");
    if (!list.length) { await this.send(chatId, "No open positions. Send a token address to buy."); return; }
    const lines = ["<b>Positions</b>", ""];
    for (const p of list.slice(0, 20)) {
      const pnlPct = p.unrealizedPnlLamports !== null && p.costBasisLamports > 0 ? ` (${p.unrealizedPnlLamports >= 0 ? "+" : ""}${((p.unrealizedPnlLamports / p.costBasisLamports) * 100).toFixed(1)}%)` : "";
      lines.push(`<b>$${esc(p.symbol ?? short(p.mint))}</b> ${units(p.amount, p.decimals)}`, `  value ${sol(p.valueLamports)} · PnL ${signed(p.unrealizedPnlLamports)}${pnlPct}${p.realizedPnlLamports ? ` · realized ${signed(p.realizedPnlLamports)}` : ""}`);
    }
    if (list.length > 20) lines.push("", `…and ${list.length - 20} more in the app.`);
    lines.push("", "PnL is an estimate at the current price.");
    await this.send(chatId, lines.join("\n"), list.slice(0, 8).map((p) => [btn(`$${p.symbol ?? short(p.mint)}`, `r|${p.mint}`)]));
  }

  async balance(chatId: number, l: Link) {
    const b = await this.d.balances(l.vault);
    const lines = [`<b>Wallet</b> <code>${short(l.vault)}</code>`, "", `SOL: <b>${sol(b.solLamports)}</b> (${usd(b.solUsd)})`];
    for (const t of b.tokens.slice(0, 15)) lines.push(`$${esc(t.symbol ?? short(t.mint))}: ${units(t.amount, t.decimals)} (${usd(t.usd)})`);
    lines.push("", `Total: <b>${usd(b.totalUsd)}</b>`, "", "To deposit, send SOL to the wallet address above. Withdrawals are done in the app with your SHRINCS key.");
    await this.send(chatId, lines.join("\n"), [[btn("Positions", "pos"), btn("Orders", "ord")]]);
  }

  async orderList(chatId: number, l: Link) {
    if (!(await this.d.ordersOn())) { await this.send(chatId, "Orders are not available right now."); return; }
    const list = await this.d.orders.list(l);
    if (!list.length) { await this.send(chatId, "No open orders. Open a token and tap Take profit / Stop loss."); return; }
    const names = new Map<string, string>();
    for (const m of new Set(list.map((o) => o.mint))) names.set(m, (await this.d.token(m).catch(() => null))?.symbol ?? short(m));
    const KIND: Record<string, string> = { take_profit: "Take profit", stop_loss: "Stop loss", limit_buy: "Limit buy", trailing_stop: "Trailing stop" };
    const lines = ["<b>Open orders</b>", ""];
    const kb: Kb = [];
    for (const o of list.slice(0, 15)) {
      const what = o.kind === "limit_buy" ? `buy ${sol(o.amount === null ? null : BigInt(o.amount))}` : o.sellBps ? `sell ${o.sellBps / 100}%` : `sell ${o.amount}`;
      lines.push(`${KIND[o.kind] ?? o.kind} $${esc(names.get(o.mint)!)}: ${what} at ${usd(o.triggerPrice ?? o.stopPrice)}${o.status === "executing" ? " (filling…)" : ""}`);
      if (o.status === "active") kb.push([btn(`Cancel ${KIND[o.kind] ?? o.kind} $${names.get(o.mint)}`.slice(0, 60), `x|${o.id}`)]);
    }
    await this.send(chatId, lines.join("\n"), kb);
  }

  async keyRules(chatId: number, l: Link) {
    const k = await this.d.keyInfo(l);
    const r = k.rules;
    const exp = new Date(Number(r.expiresAt) * 1000);
    await this.send(chatId, [
      `<b>Session key</b> <code>${short(l.sessionKey)}</code>`, "",
      `Per trade: up to ${sol(r.perTradeLamports)}`, `Per day: ${sol(r.dailyLamports)} (${sol(k.dailyLeftLamports)} left today)`,
      `Max slippage: ${r.maxSlippageBps / 100}% (bot uses ${Math.min(DEFAULT_SLIPPAGE_BPS, r.maxSlippageBps) / 100}%)`,
      `Tokens: ${r.mode === MODE.ANY ? "any" : `only ${r.mints.length} allowed`}`,
      `Expires: ${exp.toISOString().slice(0, 16).replace("T", " ")} UTC${exp.getTime() < Date.now() ? " (expired)" : ""}`, "",
      "The key can only swap inside your wallet under these rules. It can't withdraw. Change the rules or revoke it in the app.",
    ].join("\n"));
  }

  /** An order filled or failed for good: tell the linked chats of that wallet. */
  async orderNotice(chats: number[], o: Pick<Order, "kind" | "mint" | "error">, r: { filled: FillResult; price: number } | { failed: string }, symbol: string | null, decimals: number | null) {
    const KIND: Record<string, string> = { take_profit: "Take profit", stop_loss: "Stop loss", limit_buy: "Limit buy", trailing_stop: "Trailing stop" };
    const name = `$${esc(symbol ?? short(o.mint))}`;
    const text = "filled" in r
      ? o.kind === "limit_buy"
        ? `✅ ${KIND[o.kind]} filled: bought ${units(r.filled.outAmount, decimals)} ${name} for ${sol(BigInt(r.filled.inAmount))} at ${usd(r.price)}\n<a href="https://solscan.io/tx/${r.filled.signature}">View transaction</a>`
        : `✅ ${KIND[o.kind]} filled: sold ${units(r.filled.inAmount, decimals)} ${name} for ${sol(BigInt(r.filled.outAmount))} at ${usd(r.price)}\n<a href="https://solscan.io/tx/${r.filled.signature}">View transaction</a>`
      : `❌ ${KIND[o.kind]} on ${name} failed: ${esc(r.failed)}`;
    for (const c of chats) await this.send(c, text, [[btn("Open token", `r|${o.mint}`)]]).catch(() => {});
  }

  /** A swap the bot did not make (web app, another device): tell the linked chats. */
  async tradeNotice(chats: number[], ev: { side: string; mint: string; amount: string; solAmount: string; sig: string }, symbol: string | null, decimals: number | null) {
    const name = `$${esc(symbol ?? short(ev.mint))}`;
    const text = `${ev.side === "buy" ? "🟢 Bought" : "🔴 Sold"} ${units(ev.amount, decimals)} ${name} for ${sol(BigInt(ev.solAmount))}\n<a href="https://solscan.io/tx/${ev.sig}">View transaction</a>`;
    for (const c of chats) await this.send(c, text, [[btn("Open token", `r|${ev.mint}`)]]).catch(() => {});
  }
}

// ---------------- wiring to the real server ----------------

export const webhookSecret = (token: string, explicit = "") => explicit || createHmac("sha256", token).update("enshrinc-tg-webhook").digest("hex");
export function secretOk(expected: string, got: unknown): boolean {
  const g = typeof got === "string" ? got : "";
  return !!expected && g.length === expected.length && timingSafeEqual(Buffer.from(g), Buffer.from(expected));
}

export function telegram(token: string): TgApi {
  return {
    async call(method, params) {
      const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(params), signal: AbortSignal.timeout(10_000) });
      const j: any = await r.json().catch(() => ({}));
      if (!j.ok) throw new Error(`telegram ${method}: ${j.description ?? r.status}`); // never includes the token
      return j.result;
    },
  };
}

let botUsername: string | null = null;
export const username = () => botUsername;

/** Linked to the server: Postgres links, KV codes, the orders module for trades. */
export function realDeps(c: Ctx, tg: TgApi): BotDeps {
  const Ord = () => import("./orders.ts");
  const user = async (l: Link): Promise<User> => (await Ord()).userById(c, l.userId);
  const toLink = (r: any): Link => ({ chatId: Number(r.chat_id), userId: Number(r.user_id), vault: r.vault, sessionKey: r.session_key, username: r.username });
  return {
    tg, kv: c.kv, appUrl: c.env.appUrl,
    flag: async () => (await c.settings.get()).features.tgbot,
    ordersOn: async () => { const s = await c.settings.get(); return s.features.orders !== "off" && !!process.env.ORDERS_MASTER_KEY; },
    links: {
      async get(chatId) {
        const { rows } = await c.db.query("SELECT * FROM tg_links WHERE chat_id = $1", [chatId]);
        return rows[0] ? toLink(rows[0]) : null;
      },
      async claim(code, chatId, uname) {
        const raw = await c.kv.get(`tg:code:${code}`);
        if (!raw || !(await c.kv.setNx(`tg:used:${code}`, "1", CODE_TTL_SEC))) return null;
        await c.kv.del(`tg:code:${code}`);
        const x = JSON.parse(raw) as { userId: number; vault: string; key: string };
        const { rows: k } = await c.db.query("SELECT 1 FROM order_keys WHERE pubkey = $1 AND vault = $2 AND user_id = $3", [x.key, x.vault, x.userId]);
        if (!k[0]) return null;
        const { rows } = await c.db.query(
          `INSERT INTO tg_links(chat_id, user_id, vault, session_key, username) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (chat_id) DO UPDATE SET user_id = EXCLUDED.user_id, vault = EXCLUDED.vault, session_key = EXCLUDED.session_key, username = EXCLUDED.username, created_at = now()
           RETURNING *`, [chatId, x.userId, x.vault, x.key, uname]);
        return toLink(rows[0]);
      },
      async remove(chatId) { await c.db.query("DELETE FROM tg_links WHERE chat_id = $1", [chatId]); },
    },
    token: async (mint) => (await c.market.tokens([mint])).get(mint) ?? null,
    async keyInfo(l) {
      const s = await (await Ord()).sessionOf(c, l.vault, l.sessionKey);
      return { rules: s.rules, dailyLeftLamports: dailyLeft(s, Math.floor(Date.now() / 1000)) };
    },
    async balances(vault) {
      const V = await import("./vaults.ts");
      const b = await V.balances(c, vault);
      return { solLamports: BigInt(b.sol.lamports), solUsd: b.sol.usd, totalUsd: b.totalUsd, tokens: b.tokens.map((t) => ({ mint: t.mint, symbol: t.symbol, amount: BigInt(t.amount), decimals: t.decimals, usd: t.usd })) };
    },
    positions: async (vault) => (await (await import("./vaults.ts")).positions(c, vault)).positions,
    async trade(l, t) {
      const s = await c.settings.get();
      if (s.pause.trading) throw new ApiError(503, "paused", "Trading is paused.");
      if (!process.env.ORDERS_MASTER_KEY) throw new ApiError(503, "not_configured", "Not configured");
      return (await Ord()).tradeWithKey(c, { userId: l.userId, vault: l.vault, sessionKey: l.sessionKey, ...t });
    },
    orders: {
      async create(l, b) {
        const O = await Ord();
        const u = await user(l);
        // a TP next to an active SL on the same token (or the other way round) becomes a one-cancels-other pair
        const other = b.kind === "take_profit" ? "stop_loss" : "take_profit";
        const { rows } = await c.db.query("SELECT id FROM orders WHERE user_id = $1 AND vault = $2 AND mint = $3 AND kind = $4 AND status = 'active' ORDER BY created_at DESC LIMIT 1", [l.userId, l.vault, b.mint, other]);
        const o = await O.create(c, u, { vault: l.vault, sessionKey: l.sessionKey, mint: b.mint, kind: b.kind, triggerPct: b.triggerPct, sellBps: b.sellBps, slippageBps: b.slippageBps, ...(rows[0] ? { ocoWith: rows[0].id } : {}) });
        return { id: o.id, triggerPrice: o.triggerPrice, groupId: o.groupId };
      },
      list: async (l) => (await (await Ord()).list(c, await user(l), l.vault, "active")).items,
      async cancel(l, id) { await (await Ord()).cancel(c, await user(l), id); },
    },
    log: (src, e) => logError(c.db, src, e),
  };
}

let bot: Bot | null = null;
const getBot = (c: Ctx) => {
  if (!c.env.tgBotToken) return null;
  bot ??= new Bot(realDeps(c, telegram(c.env.tgBotToken)));
  return bot;
};

/** Webhook body -> bot, in the background (the webhook answers at once; dedupe by update_id). */
export function onUpdate(c: Ctx, update: unknown) {
  const b = getBot(c);
  if (b) void b.handle(update);
}

/** One-time link code for Connect Telegram in the app. The key must already be trusted for orders. */
export async function createLink(c: Ctx, u: User, b: { vault: string; sessionKey: string }) {
  await ownedVault(c, u, b.vault);
  if (!c.env.tgBotToken || !botUsername) throw new ApiError(503, "not_configured", "The Telegram bot is not set up yet");
  const { rows } = await c.db.query("SELECT 1 FROM order_keys WHERE pubkey = $1 AND vault = $2 AND user_id = $3", [b.sessionKey, b.vault, u.id]);
  if (!rows[0]) throw new ApiError(422, "key_missing", "Let the server use this session key for orders first");
  const code = randomBytes(18).toString("base64url"); // 24 chars, [A-Za-z0-9_-] as /start allows
  await c.kv.set(`tg:code:${code}`, JSON.stringify({ userId: u.id, vault: b.vault, key: b.sessionKey }), CODE_TTL_SEC);
  return { url: `https://t.me/${botUsername}?start=${code}`, expiresInSec: CODE_TTL_SEC };
}

export async function linksOf(c: Ctx, u: User, vault: string) {
  await ownedVault(c, u, vault);
  const { rows } = await c.db.query("SELECT session_key, username, created_at FROM tg_links WHERE vault = $1 AND user_id = $2 ORDER BY created_at", [vault, u.id]);
  return { bot: c.env.tgBotToken ? botUsername : null, chats: rows.map((r: any) => ({ key: r.session_key, username: r.username, since: new Date(r.created_at).toISOString() })) };
}

export async function unlink(c: Ctx, u: User, b: { vault: string }) {
  await ownedVault(c, u, b.vault);
  const { rows } = await c.db.query("DELETE FROM tg_links WHERE vault = $1 AND user_id = $2 RETURNING chat_id", [b.vault, u.id]);
  const tg = getBot(c);
  for (const r of rows) await tg?.d.tg.call("sendMessage", { chat_id: Number(r.chat_id), text: "This chat was disconnected in the app. It can no longer trade." }).catch(() => {});
  return { ok: true, removed: rows.length };
}

async function chatsOf(c: Ctx, vault: string): Promise<number[]> {
  const s = await c.settings.get();
  if (s.features.tgbot === "off") return [];
  const { rows } = await c.db.query("SELECT chat_id FROM tg_links WHERE vault = $1", [vault]);
  return rows.map((r: any) => Number(r.chat_id));
}

/** Called by the orders worker. */
export async function notifyOrder(c: Ctx, o: Order, r: { filled: FillResult; price: number } | { failed: string }) {
  const b = getBot(c);
  if (!b) return;
  const chats = await chatsOf(c, o.vault);
  if (!chats.length) return;
  if ("filled" in r) await c.kv.set(`tg:sig:${r.filled.signature}`, "1", 86_400);
  const t = await c.market.tokens([o.mint]).then((m) => m.get(o.mint) ?? null).catch(() => null);
  await b.orderNotice(chats, o, r, t?.symbol ?? null, t?.decimals ?? null);
}

/** Swaps of linked wallets the bot did not make itself (web app, other devices). */
export async function tradeTick(c: Ctx, b: Bot) {
  const cur = await c.kv.get("tg:evcursor");
  if (cur === null) {
    const { rows } = await c.db.query("SELECT COALESCE(MAX(id), 0) AS id FROM events");
    await c.kv.set("tg:evcursor", String(rows[0].id));
    return;
  }
  if ((await c.settings.get()).features.tgbot === "off") return;
  const { rows } = await c.db.query(
    `SELECT e.id, e.vault, e.sig, e.mint, e.amount, e.sol_amount, e.side FROM events e
     WHERE e.id > $1 AND e.kind = 'swap' AND e.ok AND EXISTS (SELECT 1 FROM tg_links l WHERE l.vault = e.vault) ORDER BY e.id LIMIT 100`, [Number(cur)]);
  const { rows: top } = await c.db.query("SELECT COALESCE(MAX(id), 0) AS id FROM events");
  const next = rows.length === 100 ? rows[rows.length - 1].id : top[0].id;
  for (const r of rows) {
    if (await c.kv.get(`tg:sig:${r.sig}`)) continue; // the bot or an order already said so
    const chats = await chatsOf(c, r.vault);
    if (!chats.length || !r.mint) continue;
    const t = await c.market.tokens([r.mint]).then((m) => m.get(r.mint) ?? null).catch(() => null);
    await b.tradeNotice(chats, { side: r.side, mint: r.mint, amount: String(r.amount), solAmount: String(r.sol_amount ?? 0), sig: r.sig }, t?.symbol ?? null, t?.decimals ?? null);
  }
  await c.kv.set("tg:evcursor", String(next));
}

/** Startup: who am I, webhook, command menu, trade notifications. No token -> nothing. */
export function start(c: Ctx, everyMs = 10_000) {
  const b = getBot(c);
  if (!b) return () => {};
  const tg = b.d.tg;
  const setup = async () => {
    const me = await tg.call("getMe", {});
    botUsername = me.username;
    await tg.call("setWebhook", { url: `${c.env.publicApiUrl}/v1/hooks/telegram`, secret_token: webhookSecret(c.env.tgBotToken, c.env.tgWebhookSecret), allowed_updates: ["message", "callback_query"], max_connections: 20 });
    await tg.call("setMyCommands", { commands: [
      { command: "positions", description: "Open positions with PnL" }, { command: "balance", description: "SOL and tokens" },
      { command: "orders", description: "Take profit / stop loss" }, { command: "key", description: "What this key may do" },
      { command: "help", description: "How it works" }, { command: "disconnect", description: "Unlink this chat" },
    ] });
  };
  setup().catch((e) => logError(c.db, "tgbot_setup", e));
  let busy = false;
  const t = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await tradeTick(c, b); } catch (e) { await logError(c.db, "tgbot_notify", e); } finally { busy = false; }
  }, everyMs);
  t.unref();
  return () => clearInterval(t);
}

