// Telegram trading bot: everything on mocks (no Telegram, no chain).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { memoryKV } from "../src/kv.ts";
import { ApiError, ruleViolation } from "../src/errors.ts";
import { DEFAULTS, SettingsStore } from "../src/settings.ts";
import * as T from "../src/tgbot.ts";
import { MODE } from "../../../packages/enshrinc-sdk/src/index.ts";

const MINT = Keypair.generate().publicKey.toBase58();
const VAULT = Keypair.generate().publicKey.toBase58();
const KEY = Keypair.generate().publicKey.toBase58();
const CHAT = 4242;

function harness(o: { flag?: "off" | "admin" | "on"; linked?: boolean; maxSlip?: number; tradeErr?: unknown; slowTrade?: Promise<void> } = {}) {
  const calls: { method: string; p: any }[] = [];
  const trades: any[] = [];
  const created: any[] = [];
  const cancelled: string[] = [];
  const logs: unknown[] = [];
  let link: T.Link | null = o.linked === false ? null : { chatId: CHAT, userId: 7, vault: VAULT, sessionKey: KEY, username: "bob" };
  const codes = new Map([["GOODCODE_abcdefghijklmnop", { userId: 7, vault: VAULT, key: KEY }]]);
  const d: T.BotDeps = {
    tg: { call: async (method, p) => { calls.push({ method, p }); return {}; } },
    kv: memoryKV(), appUrl: "https://app.enshrinc.com",
    flag: async () => o.flag ?? "admin",
    ordersOn: async () => true,
    links: {
      get: async (id) => (link && link.chatId === id ? link : null),
      claim: async (code, chatId, username) => { const x = codes.get(code); if (!x) return null; codes.delete(code); link = { chatId, userId: x.userId, vault: x.vault, sessionKey: x.key, username }; return link; },
      remove: async () => { link = null; },
    },
    token: async (m) => (m === MINT ? { mint: MINT, name: "Pepe <b>", symbol: "PEPE", decimals: 6, icon: null, tokenProgram: null, priceUsd: 0.0000123, mcapUsd: 12_300, liquidityUsd: 4_500, stage: "bonding_curve", launchpad: "pump.fun", verified: false, links: { website: null, twitter: null, telegram: null }, priceChange24h: 12.5 } : null),
    keyInfo: async () => ({ rules: { mode: MODE.ANY, routes: 7, maxSlippageBps: o.maxSlip ?? 3000, perTradeLamports: 1_000_000_000n, dailyLamports: 5_000_000_000n, expiresAt: BigInt(Math.floor(Date.now() / 1000) + 86400), mints: [] }, dailyLeftLamports: 4_000_000_000n }),
    balances: async () => ({ solLamports: 2_500_000_000n, solUsd: 500, totalUsd: 530, tokens: [{ mint: MINT, symbol: "PEPE", amount: 1_000_000_000n, decimals: 6, usd: 30 }] }),
    positions: async () => [{ mint: MINT, symbol: "PEPE", amount: "1000000000", decimals: 6, costBasisLamports: 100_000_000, valueLamports: 150_000_000, realizedPnlLamports: 0, unrealizedPnlLamports: 50_000_000 }],
    trade: async (_l, t) => { trades.push(t); if (o.slowTrade) await o.slowTrade; if (o.tradeErr) throw o.tradeErr; return { signature: "SIG" + trades.length, inAmount: t.side === "buy" ? String(t.amount) : "500000000", outAmount: t.side === "buy" ? "8000000000" : "70000000" }; },
    orders: {
      create: async (_l, b) => { created.push(b); return { id: "11111111-2222-3333-4444-555555555555", triggerPrice: 0.0000185, groupId: null }; },
      list: async () => [{ id: "11111111-2222-3333-4444-555555555555", mint: MINT, kind: "take_profit", triggerPrice: 0.0000185, stopPrice: null, amount: null, sellBps: 10_000, status: "active" }],
      cancel: async (_l, id) => { cancelled.push(id); },
    },
    log: async (_s, e) => { logs.push(e); },
  };
  const bot = new T.Bot(d);
  let upd = 1;
  const msg = (text: string, chat: any = { id: CHAT, type: "private" }) => bot.handle({ update_id: upd++, message: { message_id: 99, chat, from: { id: CHAT, username: "bob" }, text } });
  const tap = (data: string) => bot.handle({ update_id: upd++, callback_query: { id: "cq" + upd, data, message: { message_id: 5, chat: { id: CHAT, type: "private" } } } });
  const sent = () => calls.filter((c) => c.method === "sendMessage").map((c) => c.p);
  const last = () => sent().at(-1)!;
  return { bot, d, calls, trades, created, cancelled, logs, msg, tap, sent, last, getLink: () => link };
}

test("tgbot: parsing a CA out of a message, a pasted secret, a SOL amount", () => {
  assert.equal(T.findMint(MINT), MINT);
  assert.equal(T.findMint(`https://pump.fun/coin/${MINT}`), MINT);
  assert.equal(T.findMint("hello"), null);
  const secret = bs58.encode(Keypair.generate().secretKey);
  assert.equal(T.looksLikeSecret(`my key ${secret}`), true);
  assert.equal(T.looksLikeSecret(MINT), false);
  assert.equal(T.parseSol("0.25"), 250_000_000n);
  assert.equal(T.parseSol("0,5 SOL"), 500_000_000n);
  assert.equal(T.parseSol(".1"), 100_000_000n);
  assert.equal(T.parseSol("1.0000000001"), null); // more than 9 decimals
  for (const bad of ["0", "-1", "abc", "1e9", ""]) assert.equal(T.parseSol(bad), null, bad);
  assert.equal(T.usd(12_300), "$12.3K");
  assert.equal(T.usd(0.0000123), "$0.0000123");
  assert.equal(T.usd(null), "—");
  assert.equal(T.sol(1_500_000_000n), "1.500 SOL");
  assert.equal(T.esc("<a&b>"), "&lt;a&amp;b&gt;");
});

test("tgbot: webhook secret is derived from the token unless set, compared in constant time", () => {
  const s = T.webhookSecret("123:abc");
  assert.match(s, /^[0-9a-f]{64}$/); // Telegram allows A-Z a-z 0-9 _ -
  assert.notEqual(s, T.webhookSecret("123:abd"));
  assert.equal(T.webhookSecret("123:abc", "explicit"), "explicit");
  assert.equal(T.secretOk(s, s), true);
  assert.equal(T.secretOk(s, s.slice(1)), false);
  assert.equal(T.secretOk(s, undefined), false);
  assert.equal(T.secretOk("", ""), false);
});

test("tgbot: flag off = silent; groups refused; unknown chats get the connect hint", async () => {
  let h = harness({ flag: "off" });
  await h.msg(MINT);
  assert.equal(h.calls.length, 0);
  h = harness();
  await h.msg(MINT, { id: -100, type: "group" });
  assert.match(h.last().text, /private chat/);
  assert.equal(h.trades.length, 0);
  h = harness({ linked: false });
  await h.msg(MINT);
  assert.match(h.last().text, /not connected.*Connect Telegram/s);
  await h.tap(`b|${MINT}|100000000`);
  assert.equal(h.trades.length, 0);
});

test("tgbot: /start with a one-time code links the chat; reused or bad codes are refused", async () => {
  const h = harness({ linked: false });
  await h.msg("/start GOODCODE_abcdefghijklmnop");
  assert.equal(h.getLink()?.chatId, CHAT);
  assert.match(h.last().text, /Connected.*can't withdraw/s);
  await h.d.links.remove(CHAT);
  await h.msg("/start GOODCODE_abcdefghijklmnop");
  assert.match(h.last().text, /expired or was already used/);
  await h.msg("/start <script>");
  assert.match(h.last().text, /not valid/);
});

test("tgbot: CA -> token card with price, mcap, liquidity, stage, holding and trade buttons (callback data <= 64 bytes)", async () => {
  const h = harness();
  await h.msg(`look ${MINT}`);
  const m = h.last();
  assert.equal(m.parse_mode, "HTML");
  assert.match(m.text, /Pepe &lt;b&gt;/); // token metadata is escaped
  for (const re of [/\$0\.0000123/, /\+12\.5% 24h/, /Market cap: \$12\.3K/, /Liquidity: \$4500\.00/, /bonding curve/, /You hold: 1\.00K/]) assert.match(m.text, re);
  const kb = m.reply_markup.inline_keyboard.flat();
  assert.deepEqual(kb.map((b: any) => b.text).slice(0, 7), ["Buy 0.1 SOL", "Buy 0.5 SOL", "Buy 1 SOL", "Buy X SOL", "Sell 25%", "Sell 50%", "Sell 100%"]);
  for (const b of kb) assert.ok(Buffer.byteLength(b.callback_data) <= 64, b.callback_data);
  await h.msg(Keypair.generate().publicKey.toBase58());
  assert.match(h.last().text, /No token found/);
});

test("tgbot: buy / sell buttons trade through the trusted key with the key's slippage cap", async () => {
  const h = harness({ maxSlip: 500 });
  await h.tap(`b|${MINT}|500000000`);
  assert.deepEqual(h.trades[0], { mint: MINT, side: "buy", amount: 500_000_000n, slippageBps: 500 });
  assert.match(h.last().text, /Bought 8\.00K \$PEPE for 0\.5000 SOL.*solscan\.io\/tx\/SIG1/s);
  assert.equal(await h.d.kv.get("tg:sig:SIG1"), "1"); // the trade notifier won't repeat it
  await h.tap(`s|${MINT}|50`);
  assert.deepEqual(h.trades[1], { mint: MINT, side: "sell", amount: null, sellBps: 5000, slippageBps: 500 });
  assert.match(h.last().text, /Sold 500 \$PEPE for 0\.0700 SOL/);
  const h2 = harness({ maxSlip: 3000 });
  await h2.tap(`b|${MINT}|100000000`);
  assert.equal(h2.trades[0].slippageBps, T.DEFAULT_SLIPPAGE_BPS);
});

test("tgbot: forged buttons are ignored (bad mint, odd sell %, huge numbers)", async () => {
  const h = harness();
  for (const d of [`s|${MINT}|33`, `b|notamint|100`, `b|${MINT}|-5`, `b|${MINT}|9999999999999`, "w|withdraw", `t|${MINT}|7`]) await h.tap(d);
  assert.equal(h.trades.length, 0);
  assert.equal(h.created.length, 0);
});

test("tgbot: Buy X SOL asks for an amount, then buys it", async () => {
  const h = harness();
  await h.tap(`bx|${MINT}`);
  assert.match(h.last().text, /How much SOL/);
  await h.msg("abc");
  assert.match(h.last().text, /not an amount/);
  assert.equal(h.trades.length, 0);
  await h.tap(`bx|${MINT}`);
  await h.msg("0.25");
  assert.equal(h.trades[0].amount, 250_000_000n);
});

test("tgbot: a Telegram retry of the same update and a double tap never trade twice", async () => {
  const h = harness();
  const u = { update_id: 777, callback_query: { id: "c", data: `b|${MINT}|100000000`, message: { message_id: 1, chat: { id: CHAT, type: "private" } } } };
  await h.bot.handle(u);
  await h.bot.handle(u);
  assert.equal(h.trades.length, 1);
  let release!: () => void;
  const h2 = harness({ slowTrade: new Promise<void>((r) => { release = r; }) });
  const first = h2.tap(`b|${MINT}|100000000`);
  await new Promise((r) => setTimeout(r, 10));
  await h2.tap(`b|${MINT}|100000000`);
  assert.match(h2.last().text, /Still working/);
  release();
  await first;
  assert.equal(h2.trades.length, 1);
  await h2.tap(`b|${MINT}|100000000`); // lock released after the trade
  assert.equal(h2.trades.length, 2);
});

test("tgbot: key rules and errors read like the web app", async () => {
  let h = harness({ tradeErr: ruleViolation("per_trade_limit", "Over the per-trade limit (1 SOL)") });
  await h.tap(`b|${MINT}|1000000000`);
  assert.match(h.last().text, /Blocked by key rule: Above this key's per-trade limit\. Over the per-trade limit \(1 SOL\)/);
  h = harness({ tradeErr: new ApiError(404, "key_missing", "x") });
  await h.tap(`b|${MINT}|1000000000`);
  assert.match(h.last().text, /no longer has this session key/);
  h = harness({ tradeErr: new Error("rpc exploded at https://secret-rpc/?api-key=XYZ") });
  await h.tap(`b|${MINT}|1000000000`);
  assert.match(h.last().text, /Something went wrong/);
  assert.doesNotMatch(h.last().text, /api-key/);
  assert.equal(h.logs.length, 1);
  await h.msg("/key");
  assert.match(h.last().text, /Per trade: up to 1\.000 SOL.*4\.000 SOL left today.*can't withdraw/s);
});

test("tgbot: a pasted private key is deleted and never used", async () => {
  const h = harness();
  await h.msg(bs58.encode(Keypair.generate().secretKey));
  assert.ok(h.calls.some((c) => c.method === "deleteMessage" && c.p.message_id === 99));
  assert.match(h.last().text, /Never paste keys/);
  assert.equal(h.trades.length, 0);
});

test("tgbot: rate limit per chat", async () => {
  const h = harness();
  for (let i = 0; i < T.PER_MINUTE + 5; i++) await h.msg("/help");
  const limited = h.sent().filter((m) => /Too many requests/.test(m.text));
  assert.equal(limited.length, 1);
  assert.equal(h.sent().length, T.PER_MINUTE + 1);
});

test("tgbot: positions with PnL, balance, TP/SL through the orders API, cancel", async () => {
  const h = harness();
  await h.msg("/positions");
  assert.match(h.last().text, /\$PEPE.*value 0\.1500 SOL · PnL \+0\.0500 SOL \(\+50\.0%\)/s);
  await h.msg("/balance");
  assert.match(h.last().text, /SOL: <b>2\.500 SOL<\/b>.*Total: <b>\$530\.00<\/b>.*can't|Withdrawals are done in the app/s);
  await h.tap(`o|${MINT}`);
  await h.tap(`t|${MINT}|50`);
  await h.tap(`l|${MINT}|20`);
  assert.deepEqual(h.created, [
    { mint: MINT, kind: "take_profit", triggerPct: 50, sellBps: 10_000, slippageBps: 1000 },
    { mint: MINT, kind: "stop_loss", triggerPct: 20, sellBps: 10_000, slippageBps: 1000 },
  ]);
  await h.msg("/orders");
  const kb = h.last().reply_markup.inline_keyboard.flat();
  assert.match(h.last().text, /Take profit \$PEPE: sell 100% at \$0\.0000185/);
  await h.tap(kb[0].callback_data);
  assert.deepEqual(h.cancelled, ["11111111-2222-3333-4444-555555555555"]);
});

test("tgbot: /disconnect unlinks; order and trade notices", async () => {
  const h = harness();
  await h.bot.orderNotice([CHAT], { kind: "take_profit", mint: MINT, error: null }, { filled: { signature: "S", inAmount: "1000000", outAmount: "50000000" }, price: 0.00002 }, "PEPE", 6);
  assert.match(h.last().text, /Take profit filled: sold 1 \$PEPE for 0\.0500 SOL at \$0\.0000200/);
  await h.bot.orderNotice([CHAT], { kind: "stop_loss", mint: MINT, error: null }, { failed: "Blocked <x>" }, "PEPE", 6);
  assert.match(h.last().text, /Stop loss on \$PEPE failed: Blocked &lt;x&gt;/);
  await h.bot.tradeNotice([CHAT], { side: "buy", mint: MINT, amount: "2000000", solAmount: "10000000", sig: "Z" }, "PEPE", 6);
  assert.match(h.last().text, /Bought 2 \$PEPE for 0\.0100 SOL/);
  await h.msg("/disconnect");
  assert.equal(h.getLink(), null);
  await h.tap(`b|${MINT}|100000000`);
  assert.equal(h.trades.length, 0);
});

test("tgbot: can't withdraw — the bot reaches funds only through tradeWithKey (swaps), never SHRINCS actions", () => {
  const src = readFileSync(new URL("../src/tgbot.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /actions\.ts|withdraw_|prepare\(|execute\(|revokeByGuardian|submitParked/);
  const orders = readFileSync(new URL("../src/orders.ts", import.meta.url), "utf8");
  const trade = orders.slice(orders.indexOf("export async function tradeWithKey"), orders.indexOf("/** Fill one order"));
  // the only transaction it signs is a swap quote (W.quote / St.quote)
  assert.match(trade, /W\.quote\(c, u, body\)/);
  assert.doesNotMatch(trade, /A\.prepare|A\.execute|withdraw/);
});

test("tgbot: hidden update is off by default and the flag validates", async () => {
  assert.equal(DEFAULTS.features.tgbot, "off");
  const s = new SettingsStore({ query: async () => { throw new Error("db touched"); } } as any);
  await assert.rejects(s.set("features", { ...DEFAULTS.features, tgbot: "yes" as any }), /off \| admin \| on/);
  await assert.rejects(s.set("features", { ...DEFAULTS.features, tgbot: "admin" }), /db touched/);
});

void PublicKey;
