// End-to-end on a real cluster (localnet / devnet): 24 words -> SHRINCS key (WASM) ->
// create_vault -> deposit -> withdraw SOL with a stateful and a stateless signature
// (buffer upload in chunks) -> replay and tamper attempts fail. Prints CU from tx meta.
//
// node scripts/e2e.ts <rpc-url> <payer-keypair.json> [program-id]
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction,
  ComputeBudgetProgram, LAMPORTS_PER_SOL, sendAndConfirmTransaction,
} from "@solana/web3.js";
import { loadShrincs, SHAPE_BALANCED, DOMAIN } from "../packages/shrincs-js/shrincs.ts";

const [rpc, payerPath, pid] = process.argv.slice(2);
const PROGRAM_ID = new PublicKey(pid ?? "4LfFcKa64LYV1LkRz4AAedANypQfXz1qCgRn8TFJbPDD");
const conn = new Connection(rpc, "confirmed");
const relayer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(payerPath, "utf8"))));
const guardian = Keypair.generate(); // stands in for the Privy wallet
const shr = await loadShrincs(readFileSync(new URL("../target/wasm32-unknown-unknown/release/shrincs_wasm.wasm", import.meta.url)));
const DEPTH = 12;
const CHUNK = 900;

const sha = (...p: Uint8Array[]) => { const h = createHash("sha256"); p.forEach((x) => h.update(x)); return new Uint8Array(h.digest()); };
const disc = (n: string) => sha(new TextEncoder().encode(`global:${n}`)).slice(0, 8);
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n: bigint | number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const cat = (...p: Uint8Array[]) => Buffer.concat(p.map((x) => Buffer.from(x)));
const report: Record<string, unknown>[] = [];

async function send(label: string, ixs: TransactionInstruction[], signers: Keypair[], cu = 200_000) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ...ixs);
  try {
    const sig = await sendAndConfirmTransaction(conn, tx, [relayer, ...signers], { commitment: "confirmed" });
    const meta = (await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }))!.meta!;
    const size = tx.serialize().length;
    console.log(`ok   ${label}: ${meta.computeUnitsConsumed} CU, tx ${size} B, fee ${meta.fee} lamports, ${sig}`);
    report.push({ label, ok: true, cu: meta.computeUnitsConsumed, tx_bytes: size, fee: meta.fee, sig });
    return sig;
  } catch (e: any) {
    const logs: string[] = e?.logs ?? e?.transactionLogs ?? [];
    const err = logs.find((l) => l.includes("Error Code")) ?? String(e?.message ?? e).split("\n")[0];
    console.log(`fail ${label}: ${err}`);
    report.push({ label, ok: false, err });
    return null;
  }
}

// ---- key from 24 words (in the browser this never leaves the page)
const words = shr.mnemonicNew();
const t0 = performance.now();
const { sk, pk } = shr.keygen(shr.seedFromMnemonic(words), SHAPE_BALANCED, DEPTH);
const cache = shr.cacheBuild(sk);
console.log(`SHRINCS key (BXMSS-${DEPTH}) from 24 words in ${(performance.now() - t0).toFixed(0)} ms (words not printed)`);

const id = sha(new TextEncoder().encode("enshrinc:vault:v1"), pk, guardian.publicKey.toBytes(), Uint8Array.from([SHAPE_BALANCED, DEPTH]));
const [vault] = PublicKey.findProgramAddressSync([Buffer.from("vault"), id], PROGRAM_ID);
const [sigbuf] = PublicKey.findProgramAddressSync([Buffer.from("sigbuf"), vault.toBuffer(), relayer.publicKey.toBuffer()], PROGRAM_ID);
console.log(`vault ${vault.toBase58()}`);

const ix = (name: string, keys: [PublicKey, boolean, boolean][], data: Uint8Array) =>
  new TransactionInstruction({ programId: PROGRAM_ID, keys: keys.map(([pubkey, isSigner, isWritable]) => ({ pubkey, isSigner, isWritable })), data: cat(disc(name), data) });

await send("create_vault", [ix("create_vault", [[relayer.publicKey, true, true], [guardian.publicKey, false, false], [vault, false, true], [SystemProgram.programId, false, false]],
  cat(id, pk, Uint8Array.from([SHAPE_BALANCED, DEPTH])))], []);
await send("deposit 0.5 SOL", [SystemProgram.transfer({ fromPubkey: relayer.publicKey, toPubkey: vault, lamports: 0.5 * LAMPORTS_PER_SOL })], []);

async function vaultState() {
  const d = (await conn.getAccountInfo(vault))!.data;
  const o = 8 + 32 + 48 + 32 + 4;
  return { nonce: d.readBigUInt64LE(o), nextLeaf: d.readBigUInt64LE(o + 8) };
}
const recipient = Keypair.generate().publicKey;

async function withdraw(label: string, amount: number, mode: "stateful" | "stateless", tamper = false, reuse?: Uint8Array) {
  const st = await vaultState(); // the chain, not local storage, is the source of truth
  const msg = cat(PROGRAM_ID.toBytes(), vault.toBytes(), Uint8Array.from([1]), u64(st.nonce), recipient.toBytes(), u64(amount));
  const leaf = mode === "stateful" ? st.nextLeaf : null;
  // 1. reserve leaf (burned on-chain before any signature exists)
  const sigLen = mode === "stateful" ? 725 : 5777;
  const open = ix("open_sig_buffer", [[relayer.publicKey, true, true], [vault, false, true], [sigbuf, false, true],
    leaf === null ? [PROGRAM_ID, false, false] : [guardian.publicKey, true, false], [SystemProgram.programId, false, false]],
    cat(sha(msg), u32(sigLen), leaf === null ? Uint8Array.from([0]) : cat(Uint8Array.from([1]), u64(leaf))));
  await send(`${label}: open_sig_buffer${leaf !== null ? ` (reserve leaf ${leaf})` : ""}`, [open], leaf === null ? [] : [guardian]);
  // 2. sign in "browser" only after the reservation landed
  const t = performance.now();
  const sig = reuse ?? shr.sign(msg, DOMAIN, sk, leaf, undefined, cache);
  const signMs = performance.now() - t;
  if (tamper) sig[sig.length - 5] ^= 1;
  // 3. upload chunks
  for (let off = 0; off < sig.length; off += CHUNK) {
    const ch = sig.slice(off, off + CHUNK);
    await send(`${label}: write chunk @${off} (${ch.length} B)`, [ix("write_sig_buffer", [[relayer.publicKey, true, false], [sigbuf, false, true]], cat(u32(off), u32(ch.length), ch))], []);
  }
  // 4. withdraw (verifies SHRINCS on-chain)
  const res = await send(`${label}: withdraw_sol ${amount} (sign ${signMs.toFixed(1)} ms in WASM, ${sig.length} B sig)`,
    [ix("withdraw_sol", [[vault, false, true], [sigbuf, false, true], [relayer.publicKey, false, true], [recipient, false, true]], u64(amount))], [], 600_000);
  if (!res) await send(`${label}: close_sig_buffer (cleanup)`, [ix("close_sig_buffer", [[relayer.publicKey, true, true], [sigbuf, false, true]], new Uint8Array())], []);
  return { res, sig };
}

const a = await withdraw("stateful #1", 0.01 * LAMPORTS_PER_SOL, "stateful");
await withdraw("stateful #2", 0.02 * LAMPORTS_PER_SOL, "stateful");
await withdraw("stateless", 0.03 * LAMPORTS_PER_SOL, "stateless");
await withdraw("ATTACK replay of stateful #1 signature", 0.01 * LAMPORTS_PER_SOL, "stateless", false, a.sig);
await withdraw("ATTACK tampered signature", 0.04 * LAMPORTS_PER_SOL, "stateful", true);

const bal = await conn.getBalance(recipient);
const st = await vaultState();
console.log(`recipient balance ${bal / LAMPORTS_PER_SOL} SOL (expected 0.06), vault nonce ${st.nonce}, next leaf ${st.nextLeaf}`);
const okAll = bal === 0.06 * LAMPORTS_PER_SOL && report.filter((r) => String(r.label).startsWith("ATTACK") && String(r.label).includes("withdraw_sol") && r.ok).length === 0;
writeFileSync(new URL(`../docs/e2e-${new URL(rpc).hostname.replace(/\W/g, "_")}.json`, import.meta.url),
  JSON.stringify({ rpc, program: PROGRAM_ID.toBase58(), vault: vault.toBase58(), structure: `BXMSS-${DEPTH}`, recipient_sol: bal / LAMPORTS_PER_SOL, steps: report }, null, 2));
console.log(okAll ? "E2E PASSED" : "E2E FAILED");
process.exit(okAll ? 0 : 1);
