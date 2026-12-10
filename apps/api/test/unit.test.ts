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
import { Enshrinc, ata, actionMessage, actionFromJson, ACTION, IX, WSOL_MINT, u64, cat } from "../../../packages/enshrinc-sdk/src/index.ts";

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
