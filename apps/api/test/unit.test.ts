import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { minOutFor, substituteWsol } from "../src/router.ts";
import { tierForUsd, DEFAULTS, SettingsStore, featureVisible } from "../src/settings.ts";
import { cleanText, cleanUrl, toTokenInfo } from "../src/market.ts";
import { classify } from "../src/indexer.ts";
import { memoryKV } from "../src/kv.ts";
import { Relay } from "../src/chain.ts";
import { tokenChart } from "../src/chart.ts";
import { Enshrinc, ata, actionMessage, actionFromJson, ACTION, IX, WSOL_MINT, u64, cat, venueIdealOut, ROUTE, SIDE } from "../../../packages/enshrinc-sdk/src/index.ts";
import { routerChain, NoAllowedRoute } from "../src/pump.ts";

const PID = "HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT";
const pk = () => Keypair.generate().publicKey;

test("minOutFor always passes the program's slippage check and is the tightest value", () => {
  for (const q of [1n, 7n, 999n, 10_001n, 123_456_789n, 18_446_744_073_709n]) for (const s of [1, 50, 99, 100, 300, 2500, 5000]) {
    const m = minOutFor(q, s);
    assert.ok(m * 10_000n >= q * BigInt(10_000 - s), `q=${q} s=${s}`);
    assert.ok((m - 1n) * 10_000n < q * BigInt(10_000 - s), `tight q=${q} s=${s}`);
    assert.ok(m <= q);
  }
});

test("Jupiter route: the vault's wSOL ATA becomes the temp wSOL PDA, everything else untouched", () => {
  const vault = pk(), wsolPda = pk(), other = pk();
  const wsolAta = ata(vault, WSOL_MINT).toBase58();
  const out = substituteWsol([
    { pubkey: vault.toBase58(), isSigner: true, isWritable: false },
    { pubkey: wsolAta, isSigner: false, isWritable: false },
    { pubkey: other.toBase58(), isSigner: false, isWritable: true },
  ], vault, wsolPda);
  assert.ok(out[0].pubkey.equals(vault));
  assert.ok(out[1].pubkey.equals(wsolPda) && out[1].isWritable);
  assert.ok(out[2].pubkey.equals(other) && out[2].isWritable);
});

test("tiers: highest threshold reached; beta flags", () => {
  const t = DEFAULTS.tiers;
  assert.equal(tierForUsd(t, 0).id, "free");
  assert.equal(tierForUsd(t, 199.99).id, "free");
  assert.equal(tierForUsd(t, 200).id, "holder");
  assert.equal(tierForUsd(t, 1e9).id, "pro");
  assert.equal(featureVisible("off", true), false);
  assert.equal(featureVisible("admin", false), false);
  assert.equal(featureVisible("admin", true), true);
  assert.equal(featureVisible("on", false), true);
});

test("settings validation: fee above the program cap and bad CA are refused before touching the DB", async () => {
  const s = new SettingsStore({ query: async () => { throw new Error("db touched"); } } as any);
  await assert.rejects(s.set("tiers", [{ ...DEFAULTS.tiers[0], feeBps: 101 }]), /feeBps/);
  await assert.rejects(s.set("token", { ca: "<script>", symbol: "X" }), /base58/);
  await assert.rejects(s.set("token", { ca: "So11111111111111111111111111111111111111112" }as any), /db touched/); // valid -> reaches DB
});

test("token metadata is cleaned: no markup, no control chars, https links only", () => {
  assert.equal(cleanText("<img src=x onerror=alert(1)>Pepe‮\u0000", 64), "img src=x onerror=alert(1)Pepe");
  assert.equal(cleanUrl("javascript:alert(1)"), null);
  assert.equal(cleanUrl("http://x.com/a.png"), null);
  assert.equal(cleanUrl("https://user:pw@x.com/"), null);
  assert.equal(cleanUrl("https://x.com/a.png"), "https://x.com/a.png");
  const t = toTokenInfo({ id: "M", name: "A".repeat(500), symbol: "<b>X</b>", decimals: 6, icon: "data:image/svg+xml,<svg/>", launchpad: "pump.fun", usdPrice: NaN });
  assert.equal(t.name.length, 64);
  assert.equal(t.symbol, "bX/b");
  assert.equal(t.icon, null);
  assert.equal(t.priceUsd, null);
  assert.equal(t.stage, "bonding_curve");
  assert.equal(toTokenInfo({ id: "M", launchpad: "pump.fun", graduatedPool: "P" }).stage, "graduated");
});

test("SDK: action message = program_id | vault | action | nonce | params", () => {
  const P = new Enshrinc(new PublicKey(PID));
  const vault = pk(), to = pk();
  const a = actionFromJson({ kind: "withdraw_sol", to: to.toBase58(), amount: "5" });
  const m = actionMessage(P, vault, 7n, a);
  assert.deepEqual(m, cat(P.programId.toBytes(), vault.toBytes(), Uint8Array.from([ACTION.WITHDRAW_SOL]), u64(7n), to.toBytes(), u64(5n)));
  assert.throws(() => actionFromJson({ kind: "withdraw_sol", to: to.toBase58(), amount: "0" }), /> 0/);
  assert.throws(() => actionFromJson({ kind: "drain" }), /unknown/);
});

test("memory KV: counters, TTL, set-if-absent", async () => {
  const kv = memoryKV();
  assert.equal(await kv.incrBy("a", 2, 10), 2);
  assert.equal(await kv.incrBy("a", 3, 10), 5);
  assert.equal(await kv.setNx("l", "1", 10), true);
  assert.equal(await kv.setNx("l", "1", 10), false);
});

// ---- indexer classification on synthetic parsed transactions ----
function ptx(o: { keys: string[]; pre: number[]; post: number[]; ixs?: any[]; preTok?: any[]; postTok?: any[]; err?: any; logs?: string[] }): any {
  return {
    slot: 1, blockTime: 1, transaction: { message: { accountKeys: o.keys.map((k) => ({ pubkey: new PublicKey(k) })), instructions: o.ixs ?? [] } },
    meta: { err: o.err ?? null, preBalances: o.pre, postBalances: o.post, preTokenBalances: o.preTok ?? [], postTokenBalances: o.postTok ?? [], logMessages: o.logs ?? [] },
  };
}
const tb = (accountIndex: number, mint: string, owner: string, amount: string) => ({ accountIndex, mint, owner, uiTokenAmount: { amount, decimals: 6 } });

test("indexer: SOL and SPL deposits from any wallet", () => {
  const vault = pk().toBase58(), from = pk().toBase58(), tok = pk().toBase58(), mint = pk().toBase58();
  const sol = classify(ptx({ keys: [from, vault, SystemProgram.programId.toBase58()], pre: [10e9, 1e6, 1], post: [9e9, 1e9 + 1e6, 1] }), vault, PID);
  assert.deepEqual(sol.map((e) => [e.kind, e.solAmount, e.counterparty]), [["deposit", "1000000000", from]]);
  const spl = classify(ptx({ keys: [from, tok], pre: [1e9, 2e6], post: [1e9 - 5000, 2e6], preTok: [tb(1, mint, vault, "10")], postTok: [tb(1, mint, vault, "110")] }), vault, PID);
  assert.deepEqual(spl.map((e) => [e.kind, e.mint, e.amount]), [["deposit", mint, "100"]]);
});

test("indexer: withdraw, swap (buy) and a rejected swap", () => {
  const vault = pk().toBase58(), relayer = pk().toBase58(), to = pk().toBase58();
  const w = classify(ptx({
    keys: [relayer, vault, to, PID], pre: [1e9, 2e9, 0, 1], post: [1e9, 1.5e9, 0.5e9, 1],
    ixs: [{ programId: new PublicKey(PID), accounts: [vault, pk().toBase58(), relayer, to].map((x) => new PublicKey(x)), data: bs58.encode(cat(Uint8Array.from([IX.WITHDRAW_SOL]), u64(500_000_000n))) }],
  }), vault, PID);
  assert.deepEqual(w.map((e) => [e.kind, e.solAmount, e.counterparty]), [["withdraw", "500000000", to]]);

  const sk = pk().toBase58(), vtok = pk().toBase58(), mint = pk().toBase58(), treasury = pk().toBase58();
  const acc = [sk, relayer, pk().toBase58(), vault, pk().toBase58(), pk().toBase58(), WSOL_MINT.toBase58(), vtok, mint, treasury];
  const keys = [relayer, sk, vault, vtok, treasury, PID];
  const swapIx = { programId: new PublicKey(PID), accounts: acc.map((x) => new PublicKey(x)), data: bs58.encode(Uint8Array.from([IX.SESSION_SWAP, 0, 1, 100, 0])) };
  const ok = classify(ptx({ keys, pre: [1e9, 0, 1e9, 2e6, 0, 1], post: [1e9 - 10_000, 0, 1e9 - 101_000_000, 2e6, 1_000_000, 1], ixs: [swapIx], preTok: [], postTok: [tb(3, mint, vault, "777")] }), vault, PID);
  assert.deepEqual(ok.map((e) => [e.kind, e.side, e.solAmount, e.fee, e.amount, e.sessionKey]), [["swap", "buy", "100000000", "1000000", "777", sk]]);

  const bad = classify(ptx({ keys, pre: [1, 0, 1, 1, 0, 1], post: [1, 0, 1, 1, 0, 1], ixs: [swapIx], err: { InstructionError: [0, { Custom: 24 }] } }), vault, PID);
  assert.equal(bad[0].kind, "rejected");
  assert.match(bad[0].error!, /per-trade limit/);
  // other vaults' txs are ignored
  assert.deepEqual(classify(ptx({ keys, pre: [1, 0, 1, 1, 0, 1], post: [1, 0, 1, 1, 0, 1], ixs: [swapIx] }), pk().toBase58(), PID), []);
});

test("relay co-sign: only the exact parked bytes with valid outside signatures get the relayer's signature", async () => {
  const relayer = Keypair.generate(), guardian = Keypair.generate(), mallory = Keypair.generate();
  const r = new Relay({ relayer } as any, {} as any, memoryKV());
  const msg = new TransactionMessage({ payerKey: relayer.publicKey, recentBlockhash: bs58.encode(new Uint8Array(32).fill(1)), instructions: [
    SystemProgram.transfer({ fromPubkey: guardian.publicKey, toPubkey: relayer.publicKey, lamports: 0 }),
  ] }).compileToV0Message();
  const p = { id: "x", kind: "t", userId: 1, vault: null, message: Buffer.from(msg.serialize()).toString("base64"), signers: [guardian.publicKey.toBase58()], createdAt: 0, estimateLamports: 0, meta: {} };
  const good = new VersionedTransaction(msg); good.sign([guardian]);
  const gSig = bs58.encode(good.signatures[1]);
  const tx = r.cosign(p, { signatures: { [guardian.publicKey.toBase58()]: gSig } });
  assert.equal(tx.signatures.length, 2);
  assert.doesNotThrow(() => r.cosign(p, { signedTx: Buffer.from(good.serialize()).toString("base64") }));
  // signature by someone else
  assert.throws(() => r.cosign(p, { signatures: { [guardian.publicKey.toBase58()]: bs58.encode(new Uint8Array(64)) } }), /invalid signature/);
  // a different message signed by the guardian
  const other = new TransactionMessage({ payerKey: relayer.publicKey, recentBlockhash: bs58.encode(new Uint8Array(32).fill(2)), instructions: [
    SystemProgram.transfer({ fromPubkey: guardian.publicKey, toPubkey: mallory.publicKey, lamports: 1 }),
  ] }).compileToV0Message();
  const ot = new VersionedTransaction(other); ot.sign([guardian]);
  assert.throws(() => r.cosign(p, { signedTx: Buffer.from(ot.serialize()).toString("base64") }), /does not match/);
  assert.throws(() => r.cosign(p, { signatures: { [guardian.publicKey.toBase58()]: bs58.encode(ot.signatures[1]) } }), /invalid signature/);
  assert.throws(() => r.cosign(p, {}), /required/);
});

test("chart: deepest pool, numeric candles only, oldest first, cached", async () => {
  const mint = Keypair.generate().publicKey.toBase58(), deep = Keypair.generate().publicKey.toBase58(), thin = Keypair.generate().publicKey.toBase58();
  const calls: string[] = [];
  const f = (async (url: string) => {
    calls.push(url);
    if (url.includes("/pools?")) return new Response(JSON.stringify({ data: [{ attributes: { address: thin, reserve_in_usd: "10" } }, { attributes: { address: deep, reserve_in_usd: "5000" } }, { attributes: { address: "<script>", reserve_in_usd: "9e9" } }] }));
    return new Response(JSON.stringify({ data: { attributes: { ohlcv_list: [[200, 2, 3, 1, 2.5, 10], [100, 1, 2, 0.5, 1.5, 5], [300, "x", 1, 1, 1, 1], [400, 1, 1, 1]] } } }));
  }) as unknown as typeof fetch;
  const kv = memoryKV();
  const r = await tokenChart(kv, mint, "24h", f);
  assert.equal(r.pool, deep);
  assert.deepEqual(r.candles.map((c) => c[0]), [100, 200]);
  assert.ok(calls[1].includes(`/pools/${deep}/ohlcv/minute?aggregate=15`) && calls[1].includes(`token=${mint}`));
  await tokenChart(kv, mint, "24h", f);
  assert.equal(calls.length, 2, "second call served from cache");
});

// ---------------- admin ----------------
import { hashPassword, verifyPassword, isArgon2Hash, AdminAuth, LIMITS } from "../src/adminauth.ts";
import { evaluate } from "../src/monitor.ts";
import { validate } from "../src/settings.ts";
import { masked } from "../src/admin.ts";

test("admin password: Argon2id PHC hash, verify, no plaintext, tamper fails", async () => {
  const h = await hashPassword("a very long admin password");
  assert.ok(isArgon2Hash(h) && h.startsWith("$argon2id$v=19$m=19456,t=2,p=1$") && !h.includes("password"));
  assert.equal(await verifyPassword("a very long admin password", h), true);
  assert.equal(await verifyPassword("a very long admin passworD", h), false);
  assert.equal(await verifyPassword("x", null), false);
  assert.equal(await verifyPassword("a very long admin password", h.slice(0, -5) + (h.at(-5) === "A" ? "B" : "A") + h.slice(-4)), false);
  assert.equal(await verifyPassword("x", h.replace("m=19456", "m=9999999")), false); // refuses absurd params (DoS)
  assert.notEqual(await hashPassword("same"), await hashPassword("same")); // salted
});

test("admin lockout: per IP after 5 failures, global after 30, right password refused while locked", async () => {
  const fakeDb = { query: async () => ({ rows: [] }) } as any;
  const a = new AdminAuth(fakeDb, memoryKV(), await hashPassword("right password 123", { m: 256, t: 1, p: 1 }));
  for (let i = 0; i < LIMITS.ipFailures - 1; i++) assert.equal((await a.login("bad", "1.1.1.1")).ok, false);
  const r = await a.login("bad", "1.1.1.1");
  assert.ok(!r.ok && r.lockedNow === "ip");
  const blocked = await a.login("right password 123", "1.1.1.1");
  assert.ok(!blocked.ok && blocked.reason === "locked");
  const good = await a.login("right password 123", "2.2.2.2");
  assert.ok(good.ok);
  assert.ok(await a.session(good.ok ? good.token : ""));
  assert.equal(await a.isPreview(good.ok ? good.session.preview : ""), true);
  assert.equal(await a.session("forged"), null);
  // spread over many IPs: global lock
  let at = -1;
  for (let i = 0; i < LIMITS.globalFailures && at < 0; i++) if (((await a.login("bad", `9.9.${i}.1`)) as any).lockedNow === "global") at = i;
  assert.equal(at, LIMITS.globalFailures - LIMITS.ipFailures - 1); // the 5 from 1.1.1.1 count too
  assert.equal((await a.login("right password 123", "3.3.3.3")).ok, false);
  await a.logout(good.ok ? good.token : "");
  assert.equal(await a.isPreview(good.ok ? good.session.preview : ""), false);
});

test("alerts: evaluate fires on low relayer, RPC down, error spikes, budget, key mismatch", () => {
  const base = { rpcOk: true, relayerBalance: 5e8, lowBalance: 2e8, errors10m: 0, errorsLimit: 20, txFail10m: 0, txFailLimit: 5, spentToday: 0, budget: 1e9, relayerMatches: true, dbOk: true };
  assert.deepEqual(evaluate(base), []);
  const keys = (o: object) => evaluate({ ...base, ...o }).map((x) => x.key);
  assert.deepEqual(keys({ relayerBalance: 1e8 }), ["relayer_low"]);
  assert.equal(evaluate({ ...base, relayerBalance: 1e7 })[0].level, "critical");
  assert.deepEqual(keys({ rpcOk: false }), ["rpc_down"]);
  assert.deepEqual(keys({ errors10m: 20 }), ["errors"]);
  assert.deepEqual(keys({ txFail10m: 5 }), ["tx_failures"]);
  assert.deepEqual(keys({ spentToday: 8e8 }), ["budget"]);
  assert.deepEqual(keys({ relayerMatches: false }), ["relayer_mismatch"]);
  assert.deepEqual(keys({ relayerMatches: null, relayerBalance: null }), []);
  assert.deepEqual(keys({ treasuryBalance: 0 }), ["treasury_unfunded"]);
  assert.deepEqual(keys({ treasuryBalance: 890_880 }), []);
  assert.deepEqual(keys({ treasuryBalance: null }), []);
});

test("settings validation: every admin-writable key", () => {
  const ok = (k: any, v: any) => assert.doesNotThrow(() => validate(k, v), `${k} ${JSON.stringify(v)}`);
  const no = (k: any, v: any, re: RegExp) => assert.throws(() => validate(k, v), re);
  for (const k of Object.keys(DEFAULTS)) ok(k, (DEFAULTS as any)[k]);
  no("features", { lend: "yes" }, /off \| admin \| on/);
  no("features", { other: "on" }, /not a setting/);
  no("relayer", { ...DEFAULTS.relayer, perIpPerMinute: 2 }, />= 10/);
  no("relayer", { ...DEFAULTS.relayer, dailyBudgetLamports: -1 }, /whole number/);
  no("routes", { jupiter: "true" }, /true\/false/);
  no("tiers", [{ ...DEFAULTS.tiers[1] }], /\$0/);
  no("tiers", [DEFAULTS.tiers[0], DEFAULTS.tiers[0]], /duplicate/);
  no("alerts", { ...DEFAULTS.alerts, webhookUrl: "http://x.y/z" }, /https/);
  no("alerts", { ...DEFAULTS.alerts, telegramBotToken: "nope" }, /token/);
  ok("alerts", { ...DEFAULTS.alerts, telegramBotToken: "123456789:" + "A".repeat(35), telegramChatId: "-1001234567890" });
  no("launch", { buybackPct: 51 }, /0\.\.50/);
  no("nope" as any, {}, /unknown/);
  assert.equal(masked({ ...DEFAULTS, alerts: { ...DEFAULTS.alerts, telegramBotToken: "secret" } }).alerts.telegramBotToken, "********");
});

test("direct routes: venueIdealOut mirrors the program and sits just under pump's real fill", () => {
  // real pump.fun v3 buy on a cloned mainnet curve (tests/wallet/tests/fork.rs): 0.05 SOL in
  const out = venueIdealOut(SIDE.BUY, 64_592_935_627n, 498_351_719_675_409n, 50_000_000n);
  const pumpGave = 380_709_743_643n;
  assert.ok(out <= pumpGave && pumpGave - out < pumpGave / 100_000n, `${out} vs ${pumpGave}`);
  // same integer formula as state.rs (fees on top for buys, off the output for sells, 2 lamports slack)
  const x = (50_000_000n * 10_000n) / 10_125n - 2n;
  assert.equal(out, (498_351_719_675_409n * x) / (64_592_935_627n + x));
  const sell = venueIdealOut(SIDE.SELL, 30_000_000_000n, 1_073_000_000_000_000n, 1_000_000_000_000n);
  const gross = (30_000_000_000n * 1_000_000_000_000n) / (1_073_000_000_000_000n + 1_000_000_000_000n);
  assert.equal(sell, (gross * 9_875n) / 10_000n - 2n);
  assert.equal(venueIdealOut(SIDE.BUY, 0n, 0n, 1n), 0n);
});

test("route chain: direct first when allowed, Jupiter fallback, clear error for direct-only keys", async () => {
  const jup = { build: async () => ({ route: ROUTE.JUPITER }) as any };
  const none = { build: async () => null, findVenue: async () => null } as any;
  const curve = { build: async (r: any) => (r.routes & ROUTE.PUMP_FUN ? ({ route: ROUTE.PUMP_FUN }) as any : null), findVenue: async () => null } as any;
  const req = (routes: number) => ({ routes } as any);
  assert.equal((await routerChain(curve, jup).build(req(ROUTE.ALL))).route, ROUTE.PUMP_FUN);
  assert.equal((await routerChain(curve, jup).build(req(ROUTE.JUPITER))).route, ROUTE.JUPITER);
  assert.equal((await routerChain(none, jup).build(req(ROUTE.ALL))).route, ROUTE.JUPITER);
  await assert.rejects(routerChain(none, jup).build(req(ROUTE.PUMP_FUN | ROUTE.PUMP_SWAP)), NoAllowedRoute);
});

// ---------------- CMP-1102: indexer pagination, Helius webhook, Jito ----------------
import { newSignatures } from "../src/indexer.ts";
import { HeliusWebhook } from "../src/helius.ts";
import { sendJito, compileProtected, isJitoTip, JITO_MIN_TIP, txSize } from "../src/chain.ts";

test("indexer: getSignaturesForAddress pages past one page down to the cursor", async () => {
  const all = Array.from({ length: 2345 }, (_, i) => ({ signature: `s${2345 - i}` })); // newest first
  const calls: any[] = [];
  const conn = { getSignaturesForAddress: async (_a: PublicKey, o: any) => {
    calls.push(o);
    let i = o.before ? all.findIndex((x) => x.signature === o.before) + 1 : 0;
    const stop = o.until ? all.findIndex((x) => x.signature === o.until) : all.length;
    return all.slice(i, Math.min(i + o.limit, stop)) as any;
  } };
  const r = await newSignatures(conn, pk(), "s100", 1000);
  assert.equal(r.sigs.length, 2245);
  assert.ok(r.complete);
  assert.equal(r.sigs[0].signature, "s2345");
  assert.equal(r.sigs.at(-1)!.signature, "s101");
  assert.equal(calls.length, 3);
  const capped = await newSignatures(conn, pk(), undefined, 1000, 2);
  assert.equal(capped.sigs.length, 2000);
  assert.equal(capped.complete, false);
  assert.equal((await newSignatures(conn, pk(), "s2345", 1000)).sigs.length, 0);
});

function fakeHelius(initial: any[] = []) {
  const hooks = structuredClone(initial);
  const log: string[] = [];
  const f = (async (url: string, init: any) => {
    const u = new URL(url);
    const m = init.method;
    log.push(`${m} ${u.pathname}`);
    assert.equal(u.searchParams.get("api-key"), "K");
    const body = init.body ? JSON.parse(init.body) : null;
    const id = u.pathname.split("/")[3];
    const res = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (m === "GET" && !id) return res(hooks);
    if (m === "GET") return res(hooks.find((h) => h.webhookID === id));
    if (m === "POST") { if (!body.accountAddresses.length) return new Response("empty", { status: 400 }); const h = { ...body, webhookID: `w${hooks.length + 1}` }; hooks.push(h); return res(h); }
    if (m === "PUT") { const h = hooks.find((x) => x.webhookID === id); Object.assign(h, body); return res(h); }
    return new Response("?", { status: 405 });
  }) as any;
  return { hooks, log, f };
}
const fakeDb = (addrs: string[]) => ({ query: async (sql: string) => (/UNION/.test(sql) ? { rows: addrs.map((address) => ({ address })) } : { rows: [] }) }) as any;

test("helius webhook: created with every vault + token account, then new ones added in one batch", async () => {
  const h = fakeHelius([{ webhookID: "other", webhookURL: "https://elsewhere/x", accountAddresses: ["Z"], webhookType: "enhanced", transactionTypes: ["ANY"] }]);
  const w = new HeliusWebhook(fakeDb(["V1", "T1"]), { apiKey: "K", secret: "S", url: "https://api.enshrinc.com/v1/hooks/helius", fetchImpl: h.f, flushDelayMs: 5 });
  const r = await w.sync();
  assert.equal(r.id, "w2");
  const mine = h.hooks.find((x) => x.webhookID === "w2");
  assert.deepEqual(mine.accountAddresses.sort(), ["T1", "V1"]);
  assert.equal(mine.authHeader, "S");
  assert.equal(mine.webhookType, "enhanced");
  assert.deepEqual(mine.transactionTypes, ["ANY"]);
  assert.deepEqual(h.hooks[0].accountAddresses, ["Z"]); // someone else's webhook untouched
  // nothing new -> no write on the next sync
  h.log.length = 0;
  assert.equal((await w.sync()).changed, false);
  assert.ok(!h.log.some((l) => l.startsWith("PUT")));
  // two new addresses + one known -> one PUT with the union
  h.log.length = 0;
  w.watch(["V2"]); w.watch(["T2", "V1"]);
  await new Promise((res) => setTimeout(res, 40));
  assert.deepEqual(h.log.filter((l) => l.startsWith("PUT")), ["PUT /v0/webhooks/w2"]);
  assert.deepEqual(mine.accountAddresses.sort(), ["T1", "T2", "V1", "V2"]);
});

test("helius webhook: an existing one is merged (never shrunk) and its secret fixed; off without key or secret", async () => {
  const h = fakeHelius([{ webhookID: "w1", webhookURL: "https://api.enshrinc.com/v1/hooks/helius", accountAddresses: ["OLD"], webhookType: "enhanced", transactionTypes: ["ANY"], authHeader: "stale" }]);
  const w = new HeliusWebhook(fakeDb(["V1"]), { apiKey: "K", secret: "S", url: "https://api.enshrinc.com/v1/hooks/helius", fetchImpl: h.f });
  const r = await w.sync();
  assert.ok(r.changed);
  assert.deepEqual(h.hooks[0].accountAddresses.sort(), ["OLD", "V1"]);
  assert.equal(h.hooks[0].authHeader, "S");
  assert.equal(new HeliusWebhook(fakeDb([]), { apiKey: "", secret: "S", url: "u" }).enabled, false);
  assert.equal(new HeliusWebhook(fakeDb([]), { apiKey: "K", secret: "", url: "u" }).enabled, false);
  // empty database: no webhook yet (Helius refuses an empty list)
  const h2 = fakeHelius();
  assert.equal((await new HeliusWebhook(fakeDb([]), { apiKey: "K", secret: "S", url: "u", fetchImpl: h2.f }).sync()).id, "");
});

test("jito: bundle-only send, next block engine on 429 / error, throws when all fail", async () => {
  const seen: string[] = [];
  const f = (async (url: string, init: any) => {
    seen.push(url);
    const body = JSON.parse(init.body);
    assert.equal(body.method, "sendTransaction");
    assert.equal(body.params[1].encoding, "base64");
    if (url.startsWith("https://a/")) return new Response(JSON.stringify({ error: { message: "rate limited" } }), { status: 429 });
    if (url.startsWith("https://b/")) throw new Error("timeout");
    return new Response(JSON.stringify({ result: "SIG" }), { status: 200 });
  }) as any;
  assert.equal(await sendJito(new Uint8Array([1, 2]), ["https://a", "https://b", "https://c"], f), "SIG");
  assert.deepEqual(seen, ["https://a/api/v1/transactions?bundleOnly=true", "https://b/api/v1/transactions?bundleOnly=true", "https://c/api/v1/transactions?bundleOnly=true"]);
  await assert.rejects(sendJito(new Uint8Array([1]), ["https://a", "https://b"], f), /timeout/);
});

test("jito: tip goes last from the relayer to a tip account; dropped when the tx would not fit", async () => {
  const relayer = Keypair.generate();
  const chain = { relayer, conn: { getLatestBlockhash: async () => ({ blockhash: bs58.encode(new Uint8Array(32).fill(7)), lastValidBlockHeight: 1 }) } } as any;
  const ix = SystemProgram.transfer({ fromPubkey: relayer.publicKey, toPubkey: pk(), lamports: 1 });
  const a = await compileProtected(chain, [ix], { cu: 10_000, priority: 1 }, 50_000);
  assert.ok(a.jito);
  assert.equal(a.tip, 50_000);
  const last = a.m.compiledInstructions.at(-1)!;
  assert.ok(isJitoTip(a.m.staticAccountKeys[last.accountKeyIndexes[1]]));
  assert.ok(a.m.staticAccountKeys[last.accountKeyIndexes[0]].equals(relayer.publicKey));
  assert.equal(Buffer.from(last.data).readBigUInt64LE(4), 50_000n);
  assert.equal((await compileProtected(chain, [ix], { cu: 10_000, priority: 1 }, 10)).tip, JITO_MIN_TIP);
  const off = await compileProtected(chain, [ix], { cu: 10_000, priority: 1 }, 0);
  assert.ok(!off.jito && off.tip === 0 && off.m.compiledInstructions.length === 3);
  // the largest instruction list that still fits without a tip: sent plain, never oversized
  let n = 1;
  for (; ; n++) {
    const ixs = Array.from({ length: n + 1 }, () => SystemProgram.transfer({ fromPubkey: relayer.publicKey, toPubkey: pk(), lamports: 1 }));
    if (txSize((await compileProtected(chain, ixs, { cu: 10_000, priority: 1 }, 0)).m) > 1232) break;
  }
  const edge = Array.from({ length: n }, () => SystemProgram.transfer({ fromPubkey: relayer.publicKey, toPubkey: pk(), lamports: 1 }));
  const r = await compileProtected(chain, edge, { cu: 10_000, priority: 1 }, 50_000);
  assert.ok(txSize(r.m) <= 1232);
  assert.ok(!r.jito && r.tip === 0, "no room for the tip -> plain send");
  assert.equal(txSize((await compileProtected(chain, [...edge, ...edge], { cu: 10_000, priority: 1 }, 0)).m), Infinity);
});

test("settings: jitoTipLamports 0 or 1000..0.01 SOL", async () => {
  const st = new SettingsStore({ query: async () => ({ rows: [] }) } as any);
  await assert.rejects(st.set("relayer", { ...DEFAULTS.relayer, jitoTipLamports: 500 }), /jitoTipLamports/);
  await assert.rejects(st.set("relayer", { ...DEFAULTS.relayer, jitoTipLamports: 20_000_000 }), /jitoTipLamports/);
  await st.set("relayer", { ...DEFAULTS.relayer, jitoTipLamports: 0 });
  await st.set("relayer", { ...DEFAULTS.relayer, jitoTipLamports: 50_000 });
});

// ---------------- Lend your bag ----------------
import { mandateDue, MANDATE, MAX_SHARE_BPS, encodeRules, MODE, decodeMandate, DISC } from "../../../packages/enshrinc-sdk/src/index.ts";

test("lend: trader's share only above the high-water mark, capped at 50%", () => {
  assert.equal(mandateDue(1_000n, 1_000n, 2000), 0n);
  assert.equal(mandateDue(900n, 1_000n, 2000), 0n);
  assert.equal(mandateDue(1_500n, 1_000n, 2000), 100n);
  assert.equal(mandateDue(1_500n, 1_000n, 9000), 250n, "share above MAX_SHARE_BPS is treated as 50%");
  assert.equal(MAX_SHARE_BPS, 5000);
});

test("lend: mandate layout matches the program (state.rs mandate::*)", () => {
  // the Rust side: session::LEN = 415, then payout 32, share u16, closed u8, n_pos u8, pad 4, hwm, deposit, paid, created_at, 8 x 32 positions
  assert.deepEqual([MANDATE.PAYOUT, MANDATE.SHARE_BPS, MANDATE.CLOSED, MANDATE.N_POS, MANDATE.HWM, MANDATE.DEPOSIT, MANDATE.PAID, MANDATE.CREATED_AT, MANDATE.POS, MANDATE.LEN],
    [415, 447, 449, 450, 455, 463, 471, 479, 487, 743]);
  const d = new Uint8Array(MANDATE.LEN);
  d[0] = DISC.MANDATE;
  d.set(encodeRules({ mode: MODE.ANY, routes: 1, maxSlippageBps: 100, perTradeLamports: 1n, dailyLamports: 2n, expiresAt: 3n, mints: [] }), 2);
  const m1 = pk(), payout = pk();
  d.set(payout.toBytes(), MANDATE.PAYOUT);
  new DataView(d.buffer).setUint16(MANDATE.SHARE_BPS, 2000, true);
  d[MANDATE.N_POS] = 1;
  d.set(m1.toBytes(), MANDATE.POS);
  new DataView(d.buffer).setBigUint64(MANDATE.HWM, 77n, true);
  const m = decodeMandate(d);
  assert.equal(m.shareBps, 2000);
  assert.ok(m.payout.equals(payout) && m.positions.length === 1 && m.positions[0].equals(m1));
  assert.equal(m.hwm, 77n);
  assert.equal(m.rules.dailyLamports, 2n);
});

test("lend: create_mandate signs key, payout, amount, share and rules", () => {
  const P = new Enshrinc(new PublicKey(PID));
  const vault = pk(), key = pk(), payout = pk();
  const rules = { mode: "any", routes: 1, maxSlippageBps: 100, perTradeLamports: "1", dailyLamports: "2", expiresAt: 3, mints: [] };
  const a = actionFromJson({ kind: "create_mandate", key: key.toBase58(), payout: payout.toBase58(), amount: "5", shareBps: 2000, rules });
  const m = actionMessage(P, vault, 9n, a);
  assert.equal(m[64], ACTION.CREATE_MANDATE);
  assert.deepEqual(m.slice(73, 105), key.toBytes());
  assert.deepEqual(m.slice(105, 137), payout.toBytes());
  assert.throws(() => actionFromJson({ kind: "create_mandate", key: key.toBase58(), payout: payout.toBase58(), amount: "5", shareBps: 5001, rules }));
  const ix = P.mandateCreate(pk(), vault, key, payout, 5n, 2000, a.kind === "create_mandate" ? a.rules : (null as any));
  assert.equal(ix.data[0], IX.MANDATE_CREATE);
  assert.deepEqual(Uint8Array.from(ix.data.subarray(1)), m.slice(73));
});

test("withPumpPrices: keeps Jupiter prices, prices unpriced pump coins from curve reserves, caches misses", async () => {
  const { withPumpPrices, pumpPdas, DISC, CURVE } = await import("../src/pump.ts");
  const { memoryKV } = await import("../src/kv.ts");
  const { PublicKey, Keypair } = await import("@solana/web3.js");
  const SOL = "So11111111111111111111111111111111111111112";
  const priced = Keypair.generate().publicKey.toBase58(), fresh = Keypair.generate().publicKey, none = Keypair.generate().publicKey.toBase58();
  const curve = Buffer.alloc(CURVE.LEN); Buffer.from(DISC.CURVE).copy(curve, 0);
  curve.writeBigUInt64LE(30_000_000_000n, CURVE.VQ); curve.writeBigUInt64LE(1_000_000_000_000_000n, CURVE.VT); // 30 SOL / 1e9 tokens
  const mintData = Buffer.alloc(82); mintData[44] = 6;
  let rpc = 0;
  const conn: any = {
    async getMultipleAccountsInfo(keys: any[]) { rpc++; return keys.map((k) => k.equals(pumpPdas.curve(fresh)) ? { owner: new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"), data: curve } : null); },
    async getAccountInfo(k: any) { rpc++; return k.equals(fresh) ? { data: mintData } : null; },
  };
  const inner = { prices: async (m: string[]) => new Map(m.filter((x) => x === SOL || x === priced).map((x) => [x, x === SOL ? 100 : 2])) };
  const m = withPumpPrices(inner, conn, memoryKV());
  const p = await m.prices([priced, fresh.toBase58(), none]);
  assert.equal(p.get(priced), 2);
  assert.ok(Math.abs(p.get(fresh.toBase58())! - 30 / 1e9 * 100) < 1e-15);
  assert.equal(p.has(none), false);
  assert.equal(p.has(SOL), false);
  const before = rpc;
  await m.prices([fresh.toBase58(), none]);
  assert.equal(rpc, before, "cached");
});

test("tokenMetadata reads name / symbol / uri from a Token-2022 mint's metadata extension", async () => {
  const { tokenMetadata } = await import("../src/launch.ts");
  const s = (v: string) => { const b = Buffer.from(v); const n = Buffer.alloc(4); n.writeUInt32LE(b.length); return Buffer.concat([n, b]); };
  const tlv = (type: number, data: Buffer) => { const h = Buffer.alloc(4); h.writeUInt16LE(type); h.writeUInt16LE(data.length, 2); return Buffer.concat([h, data]); };
  const md = Buffer.concat([Buffer.alloc(64), s("Coin"), s("CN"), s("https://api.enshrinc.com/l/0123456789abcdef0123.json"), Buffer.alloc(4)]);
  const mint = Buffer.concat([Buffer.alloc(165), Buffer.from([1]), tlv(18, Buffer.alloc(64)), tlv(19, md)]);
  assert.deepEqual(tokenMetadata(mint), { name: "Coin", symbol: "CN", uri: "https://api.enshrinc.com/l/0123456789abcdef0123.json" });
  assert.equal(tokenMetadata(Buffer.alloc(82)), null);
});

// ---------------- Stealth ----------------
import { STEALTH, VAULT, decodeStealth, isStealthOn } from "../../../packages/enshrinc-sdk/src/index.ts";
import * as Stealth from "../src/stealth.ts";

test("stealth: SDK builders match the program's account order and data (processor.rs stealth_*)", () => {
  const P = new Enshrinc(new PublicKey(PID));
  const vault = pk(), relayer = pk(), g = pk(), to = pk(), mint = pk();
  const sub = P.stealthPda(vault, 3);
  assert.ok(sub.equals(PublicKey.findProgramAddressSync([Buffer.from("stealth"), vault.toBytes(), Uint8Array.from([3])], new PublicKey(PID))[0]));
  const set = P.stealthSet(g, vault, true);
  assert.deepEqual([...set.data], [IX.STEALTH_SET, 1]);
  assert.deepEqual(set.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), [[g.toBase58(), true, false], [vault.toBase58(), false, true]]);
  const f = P.stealthFund(relayer, vault, 3, 123n);
  assert.deepEqual([...f.data], [IX.STEALTH_FUND, 3, ...u64(123n)]);
  assert.deepEqual(f.keys.map((k) => k.pubkey.toBase58()), [relayer, P.configPda(), vault, sub, SystemProgram.programId].map((x) => x.toBase58()));
  assert.ok(f.keys[0].isSigner && !f.keys[1].isWritable && f.keys[2].isWritable && f.keys[3].isWritable);
  const cs = P.stealthCollectSol(relayer, vault, sub, true);
  assert.deepEqual([...cs.data], [IX.STEALTH_COLLECT, 1]);
  assert.equal(cs.keys.length, 4);
  const ct = P.stealthCollectToken(relayer, vault, sub, mint);
  assert.deepEqual(ct.keys.slice(4).map((k) => k.pubkey.toBase58()), [ata(sub, mint), mint, ata(vault, mint), new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")].map((x) => x.toBase58()));
  const ws = P.stealthWithdrawSol(relayer, vault, sub, to, 5n);
  assert.deepEqual([...ws.data], [IX.STEALTH_WITHDRAW, ...u64(5n)]);
  assert.deepEqual(ws.keys.map((k) => k.pubkey.toBase58()), [vault, P.sigbufPda(vault, relayer), relayer, sub, to].map((x) => x.toBase58()));
  const wt = P.stealthWithdrawSpl(relayer, vault, sub, mint, to, 5n);
  assert.equal(wt.keys.length, 8);
  // signed params: sub-wallet, recipient, amount (sol); sub-wallet, mint, destination, amount (spl)
  assert.deepEqual([...Enshrinc.params.stealthWithdrawSol(sub, to, 5n)], [...sub.toBytes(), ...to.toBytes(), ...u64(5n)]);
  assert.equal(Enshrinc.params.stealthWithdrawSpl(sub, mint, to, 5n).length, 104);
  assert.deepEqual([ACTION.STEALTH_WITHDRAW_SOL, ACTION.STEALTH_WITHDRAW_SPL], [7, 8]);
  // layouts
  const d = new Uint8Array(STEALTH.LEN); d[0] = 8; d[STEALTH.INDEX] = 3; d.set(vault.toBytes(), STEALTH.VAULT);
  assert.deepEqual(decodeStealth(d), { index: 3, vault });
  const v = new Uint8Array(VAULT.LEN); v[0] = 2;
  assert.equal(isStealthOn(v), false);
  v[VAULT.STEALTH] = 1;
  assert.equal(isStealthOn(v), true);
});

test("stealth: indexer: withdrawal from a sub-wallet is the vault's, a sub-wallet's swap is found via the sub-wallet, funding is internal", () => {
  const vault = pk().toBase58(), sub = pk().toBase58(), relayer = pk().toBase58(), to = pk().toBase58();
  const w = classify(ptx({
    keys: [relayer, vault, sub, to, PID], pre: [1e9, 2e9, 1e9, 0, 1], post: [1e9, 2e9, 0.6e9, 0.4e9, 1],
    ixs: [{ programId: new PublicKey(PID), accounts: [vault, pk().toBase58(), relayer, sub, to].map((x) => new PublicKey(x)), data: bs58.encode(cat(Uint8Array.from([IX.STEALTH_WITHDRAW]), u64(400_000_000n))) }],
  }), vault, PID);
  assert.deepEqual(w.map((e) => [e.kind, e.solAmount, e.counterparty]), [["withdraw", "400000000", to]]);
  // the same tx from the sub-wallet's side: nothing (no duplicate)
  assert.deepEqual(classify(ptx({ keys: [relayer, vault, sub, to, PID], pre: [1, 1, 1, 0, 1], post: [1, 1, 1, 0, 1],
    ixs: [{ programId: new PublicKey(PID), accounts: [vault, pk().toBase58(), relayer, sub, to].map((x) => new PublicKey(x)), data: bs58.encode(cat(Uint8Array.from([IX.STEALTH_WITHDRAW]), u64(1n))) }] }), sub, PID), []);
  // a swap from the sub-wallet (account 3 = the sub-wallet)
  const sk = pk().toBase58(), stok = pk().toBase58(), mint = pk().toBase58(), treasury = pk().toBase58();
  const acc = [sk, relayer, pk().toBase58(), sub, pk().toBase58(), pk().toBase58(), WSOL_MINT.toBase58(), stok, mint, treasury];
  const keys = [relayer, sk, sub, stok, treasury, PID];
  const swapIx = { programId: new PublicKey(PID), accounts: acc.map((x) => new PublicKey(x)), data: bs58.encode(Uint8Array.from([IX.SESSION_SWAP, 0, 1, 100, 0])) };
  const ok = classify(ptx({ keys, pre: [1e9, 0, 1e9, 2e6, 0, 1], post: [1e9 - 10_000, 0, 1e9 - 101_000_000, 2e6, 1_000_000, 1], ixs: [swapIx], preTok: [], postTok: [tb(3, mint, sub, "777")] }), sub, PID);
  assert.deepEqual(ok.map((e) => [e.kind, e.side, e.solAmount, e.amount, e.sessionKey]), [["swap", "buy", "100000000", "777", sk]]);
  // funding a sub-wallet: no deposit, no event
  const fundIx = { programId: new PublicKey(PID), accounts: [relayer, pk().toBase58(), vault, sub, SystemProgram.programId.toBase58()].map((x) => new PublicKey(x)), data: bs58.encode(cat(Uint8Array.from([IX.STEALTH_FUND, 0]), u64(1e9))) };
  const fk = [relayer, vault, sub, PID];
  assert.deepEqual(classify(ptx({ keys: fk, pre: [1e9, 3e9, 0, 1], post: [1e9, 2e9, 1e9, 1], ixs: [fundIx] }), vault, PID), []);
  assert.deepEqual(classify(ptx({ keys: fk, pre: [1e9, 3e9, 0, 1], post: [1e9, 2e9, 1e9, 1], ixs: [fundIx] }), sub, PID), []);
});

/** Fake chain + DB for the sub-wallet picker: `subs` = [lamports above rent, {mint: amount}] per index. */
function stealthCtx(vaultFree: number, subs: [number, Record<string, number>][]) {
  const RENT = 1_000_000, VRENT = 2_000_000;
  const P = new Enshrinc(new PublicKey(PID));
  const vault = pk();
  const addrs = subs.map((_, i) => P.stealthPda(vault, i).toBase58());
  const funded: { idx: number; amount: bigint }[] = [];
  const rows = () => addrs.map((address, idx) => ({ address, idx, last_trade_at: null }));
  const c: any = {
    chain: {
      program: P, relayer: Keypair.generate(),
      conn: {
        getMinimumBalanceForRentExemption: async (len: number) => (len === STEALTH.LEN ? RENT : VRENT),
        getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map((k) => ({ lamports: RENT + subs[addrs.indexOf(k.toBase58())][0] })),
        getAccountInfo: async () => ({ lamports: VRENT + vaultFree, data: new Uint8Array(VAULT.LEN) }),
        getParsedTokenAccountsByOwner: async (o: PublicKey, f: { programId: PublicKey }) => {
          const i = addrs.indexOf(o.toBase58());
          if (f.programId.toBase58() !== "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") return { value: [] };
          return { value: Object.entries(subs[i][1]).map(([mint, amount]) => ({ pubkey: pk(), account: { data: { parsed: { info: { mint, tokenAmount: { amount: String(amount), decimals: 6 } } } } } })) };
        },
      },
    },
    db: { query: async (sql: string) => (/FROM stealth_subs/.test(sql) ? { rows: rows() } : { rows: [], rowCount: 1 }) },
    relay: { sendOwn: async (ixs: any[]) => { const d = ixs[0].data; funded.push({ idx: d[1], amount: Buffer.from(d).readBigUInt64LE(2) }); return "sig"; } },
    settings: { get: async () => ({ relayer: { priorityMicroLamports: 1, dailyBudgetLamports: 1e9 } }) },
    watch: () => {}, poke: () => {},
  };
  return { c, vault: vault.toBase58(), addrs, funded };
}

test("stealth: buys go from a sub-wallet that can pay, funded on demand; sells from where the tokens are", async () => {
  const m = pk().toBase58();
  // two sub-wallets can pay 1 SOL: one of them, never the vault
  let x = stealthCtx(5e9, [[0.5e9, {}], [2e9, {}], [3e9, {}]]);
  const got = await Stealth.pick(x.c, x.vault, "buy", m, 1_000_000_000n, 1);
  assert.ok([x.addrs[1], x.addrs[2]].includes(got!));
  assert.equal(x.funded.length, 0);
  // nobody can pay: a fresh slot is funded with the amount plus a random extra, from the vault
  x = stealthCtx(5e9, [[0.1e9, {}]]);
  const sub = await Stealth.pick(x.c, x.vault, "buy", m, 1_000_000_000n, 1);
  assert.equal(x.funded.length, 1);
  assert.notEqual(x.funded[0].idx, 0, "an unused slot");
  assert.ok(x.funded[0].amount >= 1_000_000_000n && x.funded[0].amount <= 1_000_000_000n + 4_000_000_000n * 3n / 10n);
  assert.equal(sub, new Enshrinc(new PublicKey(PID)).stealthPda(new PublicKey(x.vault), x.funded[0].idx).toBase58());
  // SOL spread so no one address holds it: a clear error, nothing moved
  x = stealthCtx(0.2e9, [[0.5e9, {}], [0.5e9, {}]]);
  await assert.rejects(Stealth.pick(x.c, x.vault, "buy", m, 1_000_000_000n, 1), /spread over several Stealth addresses/);
  await assert.rejects(Stealth.pick(x.c, x.vault, "buy", m, 5_000_000_000n, 1), /Not enough SOL/);
  assert.equal(x.funded.length, 0);
  // sells: the sub-wallet holding enough; tokens bought before Stealth sell from the vault (null)
  x = stealthCtx(1e9, [[1e6, { [m]: 50 }], [1e6, { [m]: 500 }]]);
  assert.equal(await Stealth.pick(x.c, x.vault, "sell", m, 400n, 1), x.addrs[1]);
  assert.equal(await Stealth.pick(x.c, x.vault, "sell", pk().toBase58(), 400n, 1), null);
  await assert.rejects(Stealth.pick(x.c, x.vault, "sell", m, 520n, 1), /spread over several Stealth addresses/);
});

test("stealth: hidden update is off by default", () => {
  assert.equal(DEFAULTS.features.stealth, "off");
  assert.equal(featureVisible("off", true), false);
  assert.equal(featureVisible("admin", false), false);
  assert.equal(featureVisible("admin", true), true);
});

// ---------------- Limit / TP / SL orders ----------------
import * as Orders from "../src/orders.ts";
import { ApiError, ruleViolation, bad as badReq } from "../src/errors.ts";

const order = (p: Partial<Orders.Order>): Orders.Order => ({
  id: Math.random().toString(36).slice(2), userId: 1, vault: "V", sessionKey: "K", mint: "M", kind: "take_profit", amount: null, sellBps: 10_000,
  triggerPrice: 2, trailBps: null, peakPrice: null, refPrice: 1, slippageBps: 300, groupId: null, status: "active", attempts: 0, nextTryAt: null,
  error: null, signature: null, fillPrice: null, inAmount: null, outAmount: null, expiresAt: Date.now() + 86_400_000, createdAt: Date.now(), ...p,
});

function memStore(list: Orders.Order[]) {
  const store: Orders.OrderStore = {
    async active(now) { return list.filter((o) => o.status === "active" && (o.nextTryAt === null || o.nextTryAt <= now)).map((o) => ({ ...o })); },
    async claim(id) { const o = list.find((x) => x.id === id); if (!o || o.status !== "active") return false; o.status = "executing"; return true; },
    async update(id, p) { Object.assign(list.find((x) => x.id === id)!, p); },
    async cancelGroup(g, except) { for (const o of list) if (o.groupId === g && o.id !== except && o.status === "active") o.status = "cancelled"; },
    async failKey(v, k, why) { for (const o of list) if (o.vault === v && o.sessionKey === k && o.status === "active") { o.status = "failed"; o.error = why; } },
    async expire(now) { for (const o of list) if (o.status === "active" && o.expiresAt <= now) o.status = "expired"; },
  };
  return store;
}
function worker(list: Orders.Order[], prices: Record<string, number>, fill: (o: Orders.Order) => Promise<Orders.FillResult> = async () => ({ signature: "SIG", inAmount: "1", outAmount: "2" }), enabled = true) {
  const fills: string[] = [];
  const logs: string[] = [];
  const d: Orders.WorkerDeps = {
    store: memStore(list), prices: async (m) => new Map(m.filter((x) => x in prices).map((x) => [x, prices[x]])),
    fill: async (o) => { fills.push(o.id); return fill(o); }, enabled: async () => enabled, log: async (_s, e) => { logs.push(String(e)); },
  };
  return { d, fills, logs };
}

test("orders: trigger conditions for each type", () => {
  assert.equal(Orders.triggered({ kind: "limit_buy", triggerPrice: 1, trailBps: null, peakPrice: null }, 1.01), false);
  assert.equal(Orders.triggered({ kind: "limit_buy", triggerPrice: 1, trailBps: null, peakPrice: null }, 1), true);
  assert.equal(Orders.triggered({ kind: "take_profit", triggerPrice: 2, trailBps: null, peakPrice: null }, 1.99), false);
  assert.equal(Orders.triggered({ kind: "take_profit", triggerPrice: 2, trailBps: null, peakPrice: null }, 2.5), true);
  assert.equal(Orders.triggered({ kind: "stop_loss", triggerPrice: 0.5, trailBps: null, peakPrice: null }, 0.51), false);
  assert.equal(Orders.triggered({ kind: "stop_loss", triggerPrice: 0.5, trailBps: null, peakPrice: null }, 0.4), true);
  // trailing 10%: peak 2 -> fires at <= 1.8
  assert.equal(Orders.triggered({ kind: "trailing_stop", triggerPrice: null, trailBps: 1000, peakPrice: 2 }, 1.81), false);
  assert.equal(Orders.triggered({ kind: "trailing_stop", triggerPrice: null, trailBps: 1000, peakPrice: 2 }, 1.8), true);
  // garbage prices never fire
  for (const p of [0, -1, NaN, Infinity]) assert.equal(Orders.triggered({ kind: "stop_loss", triggerPrice: 0.5, trailBps: null, peakPrice: null }, p), false);
  assert.equal(Orders.nextPeak({ kind: "trailing_stop", peakPrice: 2 }, 3), 3);
  assert.equal(Orders.nextPeak({ kind: "trailing_stop", peakPrice: 2 }, 1), 2);
  assert.equal(Orders.nextPeak({ kind: "take_profit", peakPrice: null }, 3), null);
});

test("orders: trigger from an exact price or a % from the current price", () => {
  assert.equal(Orders.resolveTrigger("take_profit", { triggerPrice: 3 }, 1), 3);
  assert.ok(Math.abs(Orders.resolveTrigger("take_profit", { triggerPct: 50 }, 2)! - 3) < 1e-12);
  assert.ok(Math.abs(Orders.resolveTrigger("stop_loss", { triggerPct: 20 }, 2)! - 1.6) < 1e-12);
  assert.ok(Math.abs(Orders.resolveTrigger("limit_buy", { triggerPct: 10 }, 1)! - 0.9) < 1e-12);
  assert.equal(Orders.resolveTrigger("trailing_stop", {}, 1), null);
  assert.throws(() => Orders.resolveTrigger("stop_loss", { triggerPct: 100 }, 1), /100%/);
  assert.throws(() => Orders.resolveTrigger("stop_loss", { triggerPrice: 0 }, 1), /> 0/);
  assert.throws(() => Orders.resolveTrigger("stop_loss", {}, 1), /trigger price/);
  assert.throws(() => Orders.resolveTrigger("take_profit", { triggerPct: 10 }, null), /No price/);
});

test("orders: trusted key is sealed to its vault and pubkey; wrong master / vault / tamper refuse to open", () => {
  const m = Orders.masterKey("11".repeat(32))!;
  const kp = Keypair.generate();
  const { seed, pub } = Orders.parseSecret(bs58.encode(kp.secretKey));
  assert.equal(pub, kp.publicKey.toBase58());
  const s = Orders.sealSeed(m, "V1", pub, seed);
  assert.deepEqual(Orders.openSeed(m, "V1", pub, s), seed);
  assert.throws(() => Orders.openSeed(Orders.masterKey("22".repeat(32))!, "V1", pub, s));
  assert.throws(() => Orders.openSeed(m, "V2", pub, s));
  const ct = Buffer.from(s.ct, "base64"); ct[0] ^= 1;
  assert.throws(() => Orders.openSeed(m, "V1", pub, { iv: s.iv, ct: ct.toString("base64") }));
  // corrupted export (pubkey half doesn't match the seed) and junk
  const bad64 = Uint8Array.from(kp.secretKey); bad64[40] ^= 1;
  assert.throws(() => Orders.parseSecret(bs58.encode(bad64)), /corrupted/);
  assert.throws(() => Orders.parseSecret("0OIl"), /base58/);
  assert.throws(() => Orders.masterKey("abc"), /64 hex/);
  assert.equal(Orders.masterKey(""), null);
});

test("orders worker: fills what fired at that price, leaves the rest, records the fill", async () => {
  const tp = order({ kind: "take_profit", triggerPrice: 2 });
  const sl = order({ kind: "stop_loss", triggerPrice: 0.5, mint: "N" });
  const lb = order({ kind: "limit_buy", triggerPrice: 1.5, amount: 1000n, sellBps: null });
  const unpriced = order({ kind: "stop_loss", triggerPrice: 9, mint: "X" });
  const list = [tp, sl, lb, unpriced];
  const w = worker(list, { M: 2.1, N: 0.6 });
  const filled = await Orders.tick(w.d);
  assert.deepEqual(filled, [tp.id]);
  assert.equal(tp.status, "filled");
  assert.equal(tp.signature, "SIG");
  assert.equal(tp.fillPrice, 2.1);
  for (const o of [sl, lb, unpriced]) assert.equal(o.status, "active");
});

test("orders worker: off / paused does nothing; expired orders expire unfilled", async () => {
  const o = order({ kind: "take_profit", triggerPrice: 1 });
  let w = worker([o], { M: 5 }, undefined, false);
  assert.deepEqual(await Orders.tick(w.d), []);
  assert.equal(o.status, "active");
  const old = order({ kind: "take_profit", triggerPrice: 1, expiresAt: Date.now() - 1 });
  w = worker([old], { M: 5 });
  assert.deepEqual(await Orders.tick(w.d), []);
  assert.equal(old.status, "expired");
  assert.equal(w.fills.length, 0);
});

test("orders worker: trailing stop follows the peak up, fires on the pullback", async () => {
  const o = order({ kind: "trailing_stop", triggerPrice: null, trailBps: 1000, peakPrice: 1 });
  const prices: Record<string, number> = { M: 1.5 };
  const w = worker([o], prices);
  await Orders.tick(w.d);
  assert.equal(o.peakPrice, 1.5);
  assert.equal(o.status, "active");
  prices.M = 1.36; // > 1.35 = 1.5 * 0.9
  await Orders.tick(w.d);
  assert.equal(o.status, "active");
  prices.M = 1.34;
  await Orders.tick(w.d);
  assert.equal(o.status, "filled");
  assert.equal(o.peakPrice, 1.5, "a fall never lowers the peak");
});

test("orders worker: TP + SL pair — the first to fill cancels the other", async () => {
  const tp = order({ kind: "take_profit", triggerPrice: 2, groupId: "G" });
  const sl = order({ kind: "stop_loss", triggerPrice: 3, groupId: "G" }); // both fire at 2.5: only one may sell
  const w = worker([tp, sl], { M: 2.5 });
  await Orders.tick(w.d);
  assert.equal(w.fills.length, 1);
  assert.deepEqual([tp.status, sl.status].sort(), ["cancelled", "filled"]);
});

test("orders worker: key-rule errors fail the order with the reason; transient errors retry, then fail", async () => {
  const a = order({ kind: "take_profit", triggerPrice: 1 });
  let w = worker([a], { M: 2 }, async () => { throw ruleViolation("token_not_allowed", "This token is not in the key's allowed list"); });
  await Orders.tick(w.d);
  assert.equal(a.status, "failed");
  assert.match(a.error!, /allowed list/);

  const b = order({ kind: "take_profit", triggerPrice: 1 });
  let n = 0;
  w = worker([b], { M: 2 }, async () => { n++; throw new ApiError(502, "no_route", "No route for this trade"); });
  let t = Date.now();
  w.d.now = () => (t += 10 * 60_000); // each pass is past the previous backoff
  for (let i = 0; i < 5; i++) await Orders.tick(w.d);
  assert.equal(n, Orders.MAX_ATTEMPTS);
  assert.equal(b.status, "failed");
  assert.equal(b.attempts, Orders.MAX_ATTEMPTS);

  // a revoked / expired key fails every order that uses it, not just the one that fired
  const c1 = order({ kind: "take_profit", triggerPrice: 1 });
  const c2 = order({ kind: "stop_loss", triggerPrice: 0.1 });
  const other = order({ kind: "stop_loss", triggerPrice: 0.1, sessionKey: "K2" });
  w = worker([c1, c2, other], { M: 2 }, async () => { throw ruleViolation("expired", "This session key has expired"); });
  await Orders.tick(w.d);
  assert.equal(c1.status, "failed");
  assert.equal(c2.status, "failed");
  assert.equal(other.status, "active");

  // trading paused at fill time: back to active, no attempt counted
  const p = order({ kind: "take_profit", triggerPrice: 1 });
  w = worker([p], { M: 2 }, async () => { throw new ApiError(503, "paused", "Trading is paused"); });
  await Orders.tick(w.d);
  assert.equal(p.status, "active");
  assert.equal(p.attempts, 0);
});

test("orders: which errors are final", () => {
  assert.equal(Orders.isPermanent(ruleViolation("daily_limit", "x")), true);
  assert.equal(Orders.isPermanent(ruleViolation("price_impact", "x")), false);
  assert.equal(Orders.isPermanent(badReq("Not enough SOL in the wallet")), true);
  assert.equal(Orders.isPermanent(new ApiError(502, "no_route", "x")), false);
  assert.equal(Orders.isPermanent(new ApiError(422, "tx_failed", "x")), false);
  assert.equal(Orders.isPermanent(new Error("rpc down")), false);
});

test("orders: hidden update is off by default and the flag validates", async () => {
  assert.equal(DEFAULTS.features.orders, "off");
  const s = new SettingsStore({ query: async () => { throw new Error("db touched"); } } as any);
  await assert.rejects(s.set("features", { ...DEFAULTS.features, orders: "yes" as any }), /off \| admin \| on/);
  await assert.rejects(s.set("features", { ...DEFAULTS.features, orders: "admin" }), /db touched/);
});

import { SESSION as SESS } from "../../../packages/enshrinc-sdk/src/index.ts";
function ordersCtx(o: { mints?: PublicKey[]; perTrade?: bigint; maxSlip?: number; expiresAt?: number; trusted?: boolean; price?: number | null; active?: number } = {}) {
  const sess = new Uint8Array(SESS.LEN);
  sess[0] = DISC.SESSION;
  sess.set(encodeRules({ mode: o.mints ? MODE.ALLOWLIST : MODE.ANY, routes: 7, maxSlippageBps: o.maxSlip ?? 500, perTradeLamports: o.perTrade ?? 1_000_000_000n, dailyLamports: 5_000_000_000n, expiresAt: BigInt(o.expiresAt ?? Math.floor(Date.now() / 1000) + 86400), mints: o.mints ?? [] } as any), SESS.RULES);
  const inserted: any[][] = [];
  const c: any = {
    chain: { program: new Enshrinc(new PublicKey(PID)), conn: { getAccountInfo: async () => ({ data: sess, lamports: 1 }) } },
    settings: { get: async () => ({ ...DEFAULTS, features: { ...DEFAULTS.features, orders: "admin" } }) },
    market: { prices: async (m: string[]) => new Map(o.price === null ? [] : m.map((x) => [x, o.price ?? 2])) },
    db: {
      query: async (sql: string, a: any[] = []) => {
        if (/FROM vaults WHERE address/.test(sql)) return { rows: [{ address: a[0], user_id: 1 }] };
        if (/FROM order_keys WHERE pubkey/.test(sql)) return { rows: o.trusted === false ? [] : [{ "?column?": 1 }] };
        if (/count\(\*\)/.test(sql)) return { rows: [{ n: o.active ?? 0 }] };
        if (/^\s*INSERT INTO orders/.test(sql)) { inserted.push(a); return { rows: [], rowCount: 1 }; }
        if (/INSERT INTO order_keys/.test(sql)) { inserted.push(a); return { rows: [], rowCount: 1 }; }
        if (/SELECT \* FROM orders WHERE id/.test(sql)) {
          const x = inserted.at(-1)!;
          return { rows: [{ id: x[0], user_id: x[1], vault: x[2], session_key: x[3], mint: x[4], kind: x[5], amount: x[6], sell_bps: x[7], trigger_price: x[8], trail_bps: x[9], peak_price: x[10], ref_price: x[11], slippage_bps: x[12], group_id: x[13], status: "active", attempts: 0, next_try_at: null, error: null, signature: null, fill_price: null, in_amount: null, out_amount: null, expires_at: x[14], created_at: new Date() }] };
        }
        return { rows: [], rowCount: 0 };
      },
    },
  };
  return { c, inserted };
}
const U = { id: 1, did: "d", wallet: null, wallets: [], betaTier: null };
const base = () => ({ vault: pk().toBase58(), sessionKey: pk().toBase58(), mint: pk().toBase58(), slippageBps: 300 });

test("orders API: create checks the key's rules up front with readable reasons", async () => {
  let x = ordersCtx({ trusted: false });
  await assert.rejects(Orders.create(x.c, U, { ...base(), kind: "take_profit", triggerPct: 50 }), (e: any) => e.code === "key_missing");
  x = ordersCtx({ mints: [pk()] });
  await assert.rejects(Orders.create(x.c, U, { ...base(), kind: "take_profit", triggerPct: 50 }), (e: any) => e.details.rule === "token_not_allowed");
  x = ordersCtx({ perTrade: 100n });
  await assert.rejects(Orders.create(x.c, U, { ...base(), kind: "limit_buy", amount: "101", triggerPrice: 1 }), (e: any) => e.details.rule === "per_trade_limit");
  x = ordersCtx({ maxSlip: 100 });
  await assert.rejects(Orders.create(x.c, U, { ...base(), kind: "stop_loss", triggerPct: 10 }), (e: any) => e.details.rule === "slippage");
  x = ordersCtx({ expiresAt: Math.floor(Date.now() / 1000) - 1 });
  await assert.rejects(Orders.create(x.c, U, { ...base(), kind: "stop_loss", triggerPct: 10 }), (e: any) => e.details.rule === "expired");
  x = ordersCtx({ price: null });
  await assert.rejects(Orders.create(x.c, U, { ...base(), kind: "trailing_stop", trailBps: 1000 }), (e: any) => e.code === "no_price");
  x = ordersCtx({ active: Orders.MAX_ACTIVE_PER_USER });
  await assert.rejects(Orders.create(x.c, U, { ...base(), kind: "stop_loss", triggerPct: 10 }), (e: any) => e.code === "limit");
  x = ordersCtx();
  await assert.rejects(Orders.create(x.c, U, { ...base(), kind: "trailing_stop", trailBps: 10 }), /0.5%/);
  await assert.rejects(Orders.create(x.c, U, { ...base(), kind: "limit_buy", triggerPrice: 1 }), /> 0/);
  await assert.rejects(Orders.create(x.c, U, { ...base(), mint: WSOL_MINT.toBase58(), kind: "stop_loss", triggerPct: 1 }), /other than SOL/);
});

test("orders API: create stores the resolved trigger, sells the whole holding by default, never outlives the key", async () => {
  const keyExp = Math.floor(Date.now() / 1000) + 3600;
  const x = ordersCtx({ price: 2, expiresAt: keyExp });
  const v = await Orders.create(x.c, U, { ...base(), kind: "stop_loss", triggerPct: 25 });
  assert.equal(v.status, "active");
  assert.equal(v.triggerPrice, 1.5);
  assert.equal(v.sellBps, 10_000);
  assert.equal(v.amount, null);
  assert.ok(new Date(v.expiresAt).getTime() <= keyExp * 1000, "capped by the key's expiry");
  const t = await Orders.create(x.c, U, { ...base(), kind: "trailing_stop", trailBps: 1000 });
  assert.equal(t.peakPrice, 2);
  assert.ok(Math.abs(t.stopPrice! - 1.8) < 1e-12);
  const b = await Orders.create(x.c, U, { ...base(), kind: "limit_buy", amount: "5000", triggerPrice: 1.1 });
  assert.equal(b.side, "buy");
  assert.equal(b.amount, "5000");
});

test("orders API: trusting a key seals it (no plaintext reaches the DB); refused without a master key", async () => {
  const kp = Keypair.generate();
  const x = ordersCtx();
  const prev = process.env.ORDERS_MASTER_KEY;
  try {
    delete process.env.ORDERS_MASTER_KEY;
    await assert.rejects(Orders.trustKey(x.c, U, { vault: pk().toBase58(), secret: bs58.encode(kp.secretKey) }), (e: any) => e.code === "not_configured");
    process.env.ORDERS_MASTER_KEY = "ab".repeat(32);
    const vault = pk().toBase58();
    const r = await Orders.trustKey(x.c, U, { vault, secret: bs58.encode(kp.secretKey) });
    assert.equal(r.key, kp.publicKey.toBase58());
    const row = x.inserted.at(-1)!;
    const seedHex = Buffer.from(kp.secretKey.slice(0, 32)).toString("hex");
    assert.ok(!JSON.stringify(row).includes(seedHex) && !JSON.stringify(row).includes(bs58.encode(kp.secretKey.slice(0, 32))));
    assert.deepEqual(Buffer.from(Orders.openSeed(Orders.masterKey(process.env.ORDERS_MASTER_KEY)!, vault, r.key, { iv: row[3], ct: row[4] })), Buffer.from(kp.secretKey.slice(0, 32)));
  } finally { if (prev === undefined) delete process.env.ORDERS_MASTER_KEY; else process.env.ORDERS_MASTER_KEY = prev; }
});

// ---------------- Quantum Exposure Scanner ----------------
import * as Scan from "../src/scan.ts";

const WALLET = "HSuSvbmU1YwhAi425n625s4dtKdvKCEgaNaoNKGspsVN"; // on curve
const T0 = 1_797_000_000;
/** Fake RPC: `sigs` signatures newest first (blockTime descending), `signers` = which of the newest are signed by the address. */
function scanRpc(o: { sigs?: number; signedOf?: [number, number]; owner?: string; executable?: boolean; lamports?: number; das?: "fail" | number; gtfa?: "fail"; firstTime?: number } = {}) {
  const calls: string[] = [];
  const total = o.sigs ?? 0;
  const rpc: Scan.Rpc = async (method, params: any) => {
    calls.push(method);
    if (method === "getAccountInfo") return { value: o.lamports === undefined && !o.owner ? null : { lamports: o.lamports ?? 0, owner: o.owner ?? "11111111111111111111111111111111", executable: !!o.executable } };
    if (method === "searchAssets") {
      if (o.das === "fail") throw new Error("no DAS");
      return { nativeBalance: { lamports: o.lamports ?? 0, total_price: ((o.lamports ?? 0) / 1e9) * 100 }, items: [{ token_info: { price_info: { total_price: o.das ?? 0 } } }, { token_info: {} }] };
    }
    if (method === "getSignaturesForAddress") {
      const before = params[1].before ? Number(params[1].before) : 0;
      const n = Math.max(0, Math.min(1000, total - before));
      return Array.from({ length: n }, (_, i) => ({ signature: String(before + i + 1), blockTime: T0 - (before + i) * 60 }));
    }
    if (method === "getTransactionsForAddress") {
      if (o.gtfa === "fail") throw new Error("method not found");
      if (params[1].sortOrder === "asc") return { data: [{ blockTime: o.firstTime ?? T0 - 999 * 86_400 }] };
      const [signed, of] = o.signedOf ?? [0, Math.min(total, 50)];
      return { data: Array.from({ length: of }, (_, i) => ({ transaction: { message: { header: { numRequiredSignatures: 2 }, accountKeys: i < signed ? [pk().toBase58(), WALLET] : [pk().toBase58(), pk().toBase58(), WALLET] } } })) };
    }
    throw new Error(`unexpected ${method}`);
  };
  return { rpc, calls };
}
const deps = (rpc: Scan.Rpc, kv = memoryKV()) => ({ kv, rpc, programId: PID, solPrice: async () => 100, now: () => T0 });

test("scanner: small wallet — exact history, signed count from the sample, value from DAS", async () => {
  const { rpc } = scanRpc({ sigs: 30, signedOf: [12, 30], lamports: 2e9, das: 50 });
  const f = await Scan.collect(rpc, WALLET, { programId: PID, solPrice: async () => 100 });
  assert.equal(f.kind, "wallet");
  assert.equal(f.txCount, 30);
  assert.equal(f.txCountCapped, false);
  assert.equal(f.firstSeen, T0 - 29 * 60);
  assert.equal(f.usd, 250); // 2 SOL × $100 + $50 tokens
  const r = Scan.score(f, T0 + 10 * 86_400);
  assert.equal(r.signed, 12);
  assert.equal(r.signedExact, true);
  assert.equal(r.daysPublic, 10);
  assert.equal(r.factors.find((x) => x.id === "key")!.points, 40);
  assert.equal(r.score, r.factors.reduce((a, x) => a + x.points, 0));
});

test("scanner: big wallet — count capped at 5,000, first tx from Helius, signatures extrapolated", async () => {
  const { rpc, calls } = scanRpc({ sigs: 12_345, signedOf: [25, 50], firstTime: T0 - 800 * 86_400 });
  const r = Scan.score(await Scan.collect(rpc, WALLET, { programId: PID, solPrice: async () => 100 }), T0);
  assert.equal(r.txCount, 5000);
  assert.equal(r.txCountCapped, true);
  assert.equal(calls.filter((m) => m === "getSignaturesForAddress").length, Scan.SCAN.sigPages);
  assert.equal(r.daysPublic, 800);
  assert.equal(r.signed, 2500);
  assert.equal(r.signedExact, false);
  assert.equal(r.factors.find((x) => x.id === "age")!.points, 15);
});

test("scanner: without Helius extras it still answers (SOL × price, no signature sample)", async () => {
  const { rpc } = scanRpc({ sigs: 1500, lamports: 3e9, das: "fail", gtfa: "fail" });
  const r = Scan.score(await Scan.collect(rpc, WALLET, { programId: PID, solPrice: async () => 10 }), T0);
  assert.equal(r.usd, 30);
  assert.equal(r.txCount, 1500);
  assert.equal(r.sampled, 0);
  assert.equal(r.signed, 0);
  assert.equal(r.firstSeen, T0 - 1499 * 60);
});

test("scanner: PDAs and Enshrinc vaults have no private key — score 0; programs detected", async () => {
  const vault = PublicKey.findProgramAddressSync([Buffer.from("vault"), pk().toBuffer()], new PublicKey(PID))[0].toBase58();
  let f = await Scan.collect(scanRpc({ sigs: 3, owner: PID, lamports: 1e9 }).rpc, vault, { programId: PID, solPrice: async () => 100 });
  assert.equal(f.kind, "enshrinc_vault");
  let r = Scan.score(f, T0);
  assert.equal(r.score, 0);
  assert.equal(r.level, "none");
  assert.match(Scan.headline(r), /SHRINCS/);
  f = await Scan.collect(scanRpc({ sigs: 3, owner: pk().toBase58(), lamports: 1 }).rpc, vault, { programId: PID, solPrice: async () => 100 });
  assert.equal(f.kind, "pda");
  f = await Scan.collect(scanRpc({ sigs: 3, owner: pk().toBase58(), executable: true, lamports: 1 }).rpc, PID, { programId: PID, solPrice: async () => 100 });
  assert.equal(f.kind, "program");
  // an on-curve program id (deployed from a keypair) is still run by its code: no wallet exposure
  f = await Scan.collect(scanRpc({ sigs: 3, owner: pk().toBase58(), executable: true, lamports: 1 }).rpc, WALLET, { programId: PID, solPrice: async () => 100 });
  assert.equal(f.kind, "program");
  r = Scan.score(f, T0);
  assert.equal(r.score, 0);
  assert.match(Scan.headline(r), /upgrade authority/);
});

test("scanner: score bounds and levels", () => {
  const f = (o: Partial<Scan.Facts>): Scan.Facts => ({ address: WALLET, kind: "wallet", onCurve: true, usd: 0, sol: 0, firstSeen: null, txCount: 0, txCountCapped: false, sampled: 0, signedInSample: 0, ...o });
  const unused = Scan.score(f({}), T0);
  assert.equal(unused.score, 20);
  assert.equal(unused.level, "low");
  assert.equal(Scan.headline(unused), "This public key has not been used on-chain yet");
  const whale = Scan.score(f({ usd: 1e9, firstSeen: T0 - 5000 * 86_400, txCount: 5000, txCountCapped: true, sampled: 50, signedInSample: 50 }), T0);
  assert.equal(whale.score, 100);
  assert.equal(whale.level, "very_high");
  for (const usd of [0, 1, 100, 1e4, 1e6, null]) {
    const r = Scan.score(f({ usd, txCount: 10, sampled: 10, signedInSample: 10, firstSeen: T0 - 100 * 86_400 }), T0);
    assert.ok(r.score >= 40 && r.score <= 100 && Number.isInteger(r.score), `usd=${usd}`);
  }
  assert.ok(Scan.score(f({ usd: 1e6, txCount: 1 }), T0).score > Scan.score(f({ usd: 1e3, txCount: 1 }), T0).score);
});

test("scanner: reports are cached, concurrent scans share one RPC run, bad addresses refused", async () => {
  const { rpc, calls } = scanRpc({ sigs: 5, lamports: 1e9 });
  const d = deps(rpc);
  const [a, b] = await Promise.all([Scan.scan(d, WALLET), Scan.scan(d, WALLET)]);
  assert.deepEqual(a, b);
  const n = calls.length;
  await Scan.scan(d, WALLET);
  assert.equal(calls.length, n, "second scan served from cache");
  await assert.rejects(Scan.scan(d, "not-an-address"), (e: any) => e.status === 400);
});

test("scanner: daily fresh-scan budget protects the RPC; RPC failure is a readable 502", async () => {
  const kv = memoryKV();
  await kv.incrBy(`scan:budget:${new Date().toISOString().slice(0, 10)}`, Scan.SCAN.dailyFreshScans, 3600);
  await assert.rejects(Scan.scan(deps(scanRpc({ sigs: 1 }).rpc, kv), WALLET), (e: any) => e.status === 429);
  const broken: Scan.Rpc = async () => { throw new Error("ECONNRESET"); };
  await assert.rejects(Scan.scan(deps(broken), pk().toBase58()), (e: any) => e.status === 502 && !/ECONNRESET/.test(e.message));
});

test("scanner: share card is a 1200×630 PNG; text is escaped; no dated predictions", async () => {
  const r = Scan.score({ address: WALLET, kind: "wallet", onCurve: true, usd: 48_213, sol: 1, firstSeen: T0 - 512 * 86_400, txCount: 40, txCountCapped: false, sampled: 40, signedInSample: 31 }, T0);
  const svg = Scan.cardSvg(r);
  assert.match(svg, /\$48\.2K/);
  assert.match(svg, /512 days/);
  assert.doesNotMatch(svg, /20[2-9]\d/); // no years on the card
  const png = await Scan.cardPng(r);
  assert.deepEqual([...png.subarray(1, 4)].map((x) => String.fromCharCode(x)).join(""), "PNG");
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
  assert.equal(Scan.usdText(null), "n/a");
  assert.equal(Scan.usdText(0.4), "<$1");
  assert.equal(Scan.usdText(2_500_000), "$2.50M");
});

test("scanner: link-preview page carries the report's OG card; plain shell while hidden", async () => {
  const { mkdtemp, writeFile } = await import("node:fs/promises");
  const dir = await mkdtemp((await import("node:os")).tmpdir() + "/scan-");
  const index = `${dir}/index.html`;
  await writeFile(index, `<html><head><title>Enshrinc</title><meta property="og:title" content="old"></head><body></body></html>`);
  const c: any = { env: { webIndexPath: index, appUrl: "https://app.enshrinc.com", publicApiUrl: "https://api.enshrinc.com" } };
  const r = Scan.score({ address: WALLET, kind: "wallet", onCurve: true, usd: 10, sol: 0.1, firstSeen: T0 - 86_400, txCount: 2, txCountCapped: false, sampled: 2, signedInSample: 1 }, T0);
  const html = await Scan.scanPageHtml(c, WALLET, true, r);
  assert.match(html, new RegExp(`og:image" content="https://api.enshrinc.com/v1/scan/${WALLET}/card.png\\?v=${T0}"`));
  assert.match(html, /twitter:card" content="summary_large_image"/);
  assert.match(html, /<title>Quantum exposure \d+\/100/);
  assert.doesNotMatch(html, /content="old"/);
  assert.equal(await Scan.scanPageHtml(c, WALLET, false, r), await (await import("node:fs/promises")).readFile(index, "utf8"));
  assert.match(await Scan.scanPageHtml(c, null, true, null), /twitter:card" content="summary"/);
});

test("scanner: hidden update is off by default and the flag validates", async () => {
  assert.equal(DEFAULTS.features.scanner, "off");
  const s = new SettingsStore({ query: async () => { throw new Error("db touched"); } } as any);
  await assert.rejects(s.set("features", { ...DEFAULTS.features, scanner: "public" as any }), /off \| admin \| on/);
  await assert.rejects(s.set("features", { ...DEFAULTS.features, scanner: "admin" }), /db touched/);
});
