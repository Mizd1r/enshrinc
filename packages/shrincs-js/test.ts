// node packages/shrincs-js/test.ts  — BIP vectors through the WASM build + timings.
import { readFileSync } from "node:fs";
import { loadShrincs, SHAPE_BALANCED, DOMAIN } from "./shrincs.ts";

const root = new URL("../../", import.meta.url);
const wasm = readFileSync(new URL("target/wasm32-unknown-unknown/release/shrincs_wasm.wasm", root));
const shr = await loadShrincs(wasm);
const hex = (s: string) => Uint8Array.from(Buffer.from(s, "hex"));
const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const rows = (f: string) => readFileSync(new URL(`vectors/${f}`, root), "utf8").trim().split(/\r?\n/).slice(1).map((l) => l.split(","));
let fails = 0;
const check = (ok: boolean, what: string) => { if (!ok) { fails++; console.log("FAIL", what); } };

for (const [seed, st, sk, pk] of rows("keygen.csv")) {
  const t = performance.now();
  const k = shr.keygen(hex(seed), hex(st)[0], hex(st)[1]);
  check(toHex(k.sk) === sk && toHex(k.pk) === pk, `keygen ${st}`);
  console.log(`wasm keygen ${st}: ok ${(performance.now() - t).toFixed(0)} ms`);
}
for (const [i, [sk, pk, msg, ctx, rand, ctr, sig]] of rows("signatures_valid.csv").entries()) {
  check(shr.verify(hex(msg), hex(sig), hex(ctx), hex(pk)) !== false, `verify vector ${i + 1}`);
  const t = performance.now();
  const ours = shr.sign(hex(msg), hex(ctx), hex(sk), ctr === "" ? null : Number(ctr), rand ? hex(rand) : undefined);
  check(toHex(ours) === sig, `sign vector ${i + 1}`);
  const bad = hex(sig); bad[100] ^= 1;
  check(shr.verify(hex(msg), bad, hex(ctx), hex(pk)) === false, `tampered vector ${i + 1}`);
  console.log(`wasm vector ${i + 1}: ctr=${ctr || "stateless"} ${hex(sig).length} B, verify+sign ok, tamper rejected (${(performance.now() - t).toFixed(0)} ms sign)`);
}

// 24 words -> key, recommended wallet structures
const words = shr.mnemonicNew();
check(words.split(" ").length === 24, "24 words");
const seed = shr.seedFromMnemonic(words);
check(toHex(seed) === toHex(shr.seedFromMnemonic(" " + words + " ")), "seed deterministic");
let threw = false; try { shr.seedFromMnemonic(words.replace(/^\w+/, "zoo")); } catch { threw = true; }
check(threw, "bad checksum rejected");
for (const depth of [10, 12]) {
  let t = performance.now();
  const k = shr.keygen(seed, SHAPE_BALANCED, depth);
  const kg = performance.now() - t; t = performance.now();
  const cache = shr.cacheBuild(k.sk);
  const cb = performance.now() - t; t = performance.now();
  const msg = new TextEncoder().encode("withdraw 1 SOL");
  const s = shr.sign(msg, DOMAIN, k.sk, 5, undefined, cache);
  const sc = performance.now() - t; t = performance.now();
  const s2 = shr.sign(msg, DOMAIN, k.sk, 5);
  const snc = performance.now() - t;
  check(toHex(s) === toHex(s2) && shr.verify(msg, s, DOMAIN, k.pk) === "stateful", `BXMSS-${depth} sign`);
  console.log(`wasm BXMSS-${depth}: keygen ${kg.toFixed(0)} ms, cache ${cb.toFixed(0)} ms, sign cached ${sc.toFixed(1)} ms / uncached ${snc.toFixed(0)} ms, sig ${s.length} B`);
  shr.cacheFree(cache);
}
const k = shr.keygen(seed, SHAPE_BALANCED, 10);
let t = performance.now();
const sl = shr.sign(new TextEncoder().encode("m"), DOMAIN, k.sk, null);
console.log(`wasm stateless sign: ${(performance.now() - t).toFixed(0)} ms, ${sl.length} B`);
console.log(fails ? `${fails} FAILURES` : "ALL WASM CHECKS PASSED");
process.exit(fails ? 1 : 0);
