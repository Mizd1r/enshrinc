// Live end-to-end on a real validator (localnet; devnet/mainnet minus the mock swap):
// 24 words -> SHRINCS key (WASM) -> create vault -> deposit -> withdraw SOL (stateful and
// stateless) -> replay fails -> session key (SHRINCS) -> swap buy/sell through the router at
// the Jupiter address (mock on localnet) -> pause: swap blocked, withdraw works -> guardian
// revokes the key -> swap with revoked key fails. Prints CU / tx size / fee per step.
//
// node scripts/e2e.ts <rpc-url> <deployer-keypair.json> <program-id> [--mock-router]
import { readFileSync, writeFileSync } from "node:fs";
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, ComputeBudgetProgram,
  LAMPORTS_PER_SOL, sendAndConfirmTransaction,
} from "@solana/web3.js";
import { loadShrincs } from "../packages/shrincs-js/shrincs.ts";
import {
  Enshrinc, ACTION, SIDE, ROUTE, MODE, DOMAIN, SHAPE_BALANCED, DEFAULT_DEPTH, TOKEN_PROGRAM, WSOL_MINT, JUPITER_V6,
  CFG_FIELD, decodeVault, decodeSession, explainError, sha, cat, u64,
} from "../packages/enshrinc-sdk/src/index.ts";

const [rpc, deployerPath, pid, flag] = process.argv.slice(2);
const mockRouter = flag === "--mock-router";
const conn = new Connection(rpc, "confirmed");
const P = new Enshrinc(new PublicKey(pid));
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(deployerPath, "utf8"))));
const relayer = Keypair.generate();
const treasury = Keypair.generate();
const guardian = Keypair.generate(); // stands in for the Privy wallet
const shr = await loadShrincs(readFileSync(new URL("../target/wasm32-unknown-unknown/release/shrincs_wasm.wasm", import.meta.url)));
const report: Record<string, unknown>[] = [];
let failures = 0;

async function send(label: string, ixs: TransactionInstruction[], signers: Keypair[], opts: { cu?: number; expectFail?: boolean; payer?: Keypair } = {}) {
  const payer = opts.payer ?? relayer;
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: opts.cu ?? 200_000 }), ...ixs);
  try {
    const sig = await sendAndConfirmTransaction(conn, tx, [payer, ...signers.filter((s) => !s.publicKey.equals(payer.publicKey))], { commitment: "confirmed" });
    const meta = (await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }))!.meta!;
    const size = tx.serialize().length;
    const mark = opts.expectFail ? "BAD " : "ok  ";
    if (opts.expectFail) failures++;
    console.log(`${mark} ${label}: ${meta.computeUnitsConsumed} CU, ${size} B, fee ${meta.fee}`);
    report.push({ label, ok: !opts.expectFail, cu: meta.computeUnitsConsumed, tx_bytes: size, fee: meta.fee, sig });
    return sig;
  } catch (e) {
    const why = explainError(e);
    if (opts.expectFail) console.log(`ok   ${label}: rejected (${why})`);
    else { failures++; console.log(`FAIL ${label}: ${why}`); }
    report.push({ label, ok: !!opts.expectFail, rejected: why });
    return null;
  }
}
const fund = async (to: PublicKey, sol: number) =>
  send(`fund ${to.toBase58().slice(0, 4)}`, [SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: to, lamports: Math.round(sol * LAMPORTS_PER_SOL) })], [], { payer: deployer });

// ---- setup: config (init only works from the deployer key)
await fund(relayer.publicKey, 2);
await fund(guardian.publicKey, 0.01);
await fund(treasury.publicKey, 0.001);
const cfgInfo = await conn.getAccountInfo(P.configPda());
if (!cfgInfo) await send("init_config", [P.initConfig(deployer.publicKey, deployer.publicKey, treasury.publicKey, relayer.publicKey)], [deployer], { payer: deployer });
else {
  await send("set relayer", [P.setConfig(deployer.publicKey, CFG_FIELD.RELAYER, relayer.publicKey)], [deployer], { payer: deployer });
  await send("set treasury", [P.setConfig(deployer.publicKey, CFG_FIELD.TREASURY, treasury.publicKey)], [deployer], { payer: deployer });
}

// ---- user: 24 words -> key (never leaves the browser in the app)
const words = shr.mnemonicNew();
let t = performance.now();
const { sk, pk } = shr.keygen(shr.seedFromMnemonic(words), SHAPE_BALANCED, DEFAULT_DEPTH);
const cache = shr.cacheBuild(sk);
console.log(`SHRINCS BXMSS-${DEFAULT_DEPTH} key from 24 words: ${(performance.now() - t).toFixed(0)} ms`);
const vault = P.vaultPda(pk, guardian.publicKey);
console.log(`vault ${vault.toBase58()}`);
await send("create_vault", [P.createVault(relayer.publicKey, pk, guardian.publicKey)], []);
await send("deposit 0.5 SOL (from any wallet)", [SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: vault, lamports: LAMPORTS_PER_SOL / 2 })], [], { payer: deployer });

const state = async () => decodeVault((await conn.getAccountInfo(vault))!.data);

/** Reserve (stateful) -> sign -> upload -> action. Stateful: 2 tx (open, write+action). */
async function shrincsAction(label: string, action: number, params: Uint8Array, final: TransactionInstruction, mode: "stateful" | "stateless", extraSigners: Keypair[] = [], reuse?: Uint8Array) {
  const st = await state();
  const leaf = mode === "stateful" ? st.nextLeaf : null;
  const msg = P.message(vault, action, st.nonce, params);
  const t0 = performance.now();
  const sig = reuse ?? shr.sign(msg, DOMAIN, sk, leaf, undefined, cache);
  const signMs = performance.now() - t0;
  await send(`${label}: open${leaf !== null ? ` (burn leaf ${leaf})` : ""}`, [P.openSigBuffer(relayer.publicKey, vault, sha(msg), sig.length, leaf, guardian.publicKey)], leaf !== null ? [guardian] : []);
  const writes = P.writeSigBuffer(relayer.publicKey, vault, sig);
  for (const w of writes.slice(0, -1)) await send(`${label}: upload chunk`, [w], []);
  const r = await send(`${label}: ${sig.length} B sig (signed in ${signMs.toFixed(0)} ms)`, [writes[writes.length - 1], final], extraSigners, { cu: mode === "stateful" ? 120_000 : 600_000 });
  return { sig, ok: r !== null };
}

// ---- withdrawals
const dest = Keypair.generate().publicKey;
await fund(dest, 0.001);
const w1 = 50_000_000n;
await shrincsAction("withdraw 0.05 SOL stateful", ACTION.WITHDRAW_SOL, Enshrinc.params.withdrawSol(dest, w1), P.withdrawSol(relayer.publicKey, vault, dest, w1), "stateful");
const w2 = 10_000_000n;
const { sig: used } = await shrincsAction("withdraw 0.01 SOL stateless", ACTION.WITHDRAW_SOL, Enshrinc.params.withdrawSol(dest, w2), P.withdrawSol(relayer.publicKey, vault, dest, w2), "stateless");
// replay the last signature (old nonce): must fail
{
  const st = await state();
  const oldMsg = P.message(vault, ACTION.WITHDRAW_SOL, st.nonce - 1n, Enshrinc.params.withdrawSol(dest, w2));
  await send("replay: open", [P.openSigBuffer(relayer.publicKey, vault, sha(oldMsg), used.length, null)], []);
  for (const w of P.writeSigBuffer(relayer.publicKey, vault, used)) await send("replay: upload", [w], []);
  await send("replay old signature", [P.withdrawSol(relayer.publicKey, vault, dest, w2)], [], { expectFail: true, cu: 600_000 });
  await send("replay: close buffer", [P.closeSigBuffer(relayer.publicKey, vault)], []);
}
console.log(`dest balance ${(await conn.getBalance(dest)) / LAMPORTS_PER_SOL} SOL (0.061 expected)`);

// ---- session key + swaps (mock router at the Jupiter address on localnet)
if (mockRouter) {
  const sessionKey = Keypair.generate(); // lives in the browser; 0 SOL
  const rules = { mode: MODE.ANY, routes: ROUTE.JUPITER, maxSlippageBps: 300, perTradeLamports: 100_000_000n, dailyLamports: 150_000_000n, expiresAt: BigInt(Math.floor(Date.now() / 1000) + 86400), mints: [] };
  await shrincsAction("create session key", ACTION.CREATE_SESSION, Enshrinc.params.createSession(sessionKey.publicKey, rules), P.createSession(relayer.publicKey, vault, sessionKey.publicKey, rules), "stateful");

  // token + pool owned by the mock router's PDA
  const mint = Keypair.generate();
  const poolAuth = PublicKey.findProgramAddressSync([Buffer.from("pool")], JUPITER_V6);
  const tok = (kp: Keypair, mintPk: PublicKey, owner: PublicKey, extraLamports = 0) => [
    SystemProgram.createAccount({ fromPubkey: relayer.publicKey, newAccountPubkey: kp.publicKey, lamports: 2_039_280 + extraLamports, space: 165, programId: TOKEN_PROGRAM }),
    new TransactionInstruction({ programId: TOKEN_PROGRAM, keys: [{ pubkey: kp.publicKey, isSigner: false, isWritable: true }, { pubkey: mintPk, isSigner: false, isWritable: false }], data: Buffer.from(cat(Uint8Array.from([18]), owner.toBytes())) }),
  ];
  const [poolTok, poolWsol, vaultTok] = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  await send("setup: mint", [
    SystemProgram.createAccount({ fromPubkey: relayer.publicKey, newAccountPubkey: mint.publicKey, lamports: 1_461_600, space: 82, programId: TOKEN_PROGRAM }),
    new TransactionInstruction({ programId: TOKEN_PROGRAM, keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }], data: Buffer.from(cat(Uint8Array.from([20, 6]), relayer.publicKey.toBytes(), Uint8Array.from([0]))) }),
  ], [mint]);
  await send("setup: pool + vault token accounts", [...tok(poolTok, mint.publicKey, poolAuth[0]), ...tok(poolWsol, WSOL_MINT, poolAuth[0], LAMPORTS_PER_SOL), ...tok(vaultTok, mint.publicKey, vault)], [poolTok, poolWsol, vaultTok]);
  await send("setup: fill pool", [new TransactionInstruction({ programId: TOKEN_PROGRAM, keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }, { pubkey: poolTok.publicKey, isSigner: false, isWritable: true }, { pubkey: relayer.publicKey, isSigner: true, isWritable: false }], data: Buffer.from(cat(Uint8Array.from([7]), u64(1n << 40n))) })], []);

  const [wsol] = P.wsolPda(vault);
  const routeKeys = [TOKEN_PROGRAM, vault, wsol, vaultTok.publicKey, poolWsol.publicKey, poolTok.publicKey, poolAuth[0]].map((pubkey, i) => ({ pubkey, isSigner: false, isWritable: i !== 0 && i !== 6 }));
  const op = (from: number, to: number, auth: number, amount: bigint, bump: number | null) => cat(Uint8Array.from([1, from, to, auth]), u64(amount), Uint8Array.from([bump === null ? 0 : 1, bump ?? 0]));
  const swap = (side: number, amountIn: bigint, minOut: bigint, data: Uint8Array) => P.sessionSwap({
    sessionKey: sessionKey.publicKey, relayer: relayer.publicKey, treasury: treasury.publicKey, vault, vaultToken: vaultTok.publicKey, mint: mint.publicKey,
    side, route: ROUTE.JUPITER, feeBps: 100, amountIn, minOut, quoteOut: minOut, routeKeys, routeData: data,
  });
  const tr0 = await conn.getBalance(treasury.publicKey);
  await send("swap BUY 0.1 SOL (session key signs, relayer pays)", [swap(SIDE.BUY, 100_000_000n, 1_000_000n, cat(op(2, 4, 1, 100_000_000n, null), op(5, 3, 6, 1_000_000n, poolAuth[1])))], [sessionKey]);
  await send("swap BUY over per-trade limit", [swap(SIDE.BUY, 100_000_001n, 1n, op(2, 4, 1, 1n, null))], [sessionKey], { expectFail: true });
  await send("swap SELL 400k tokens", [swap(SIDE.SELL, 400_000n, 30_000_000n, cat(op(3, 5, 1, 400_000n, null), op(4, 2, 6, 30_000_000n, poolAuth[1])))], [sessionKey]);
  console.log(`treasury fees: ${(await conn.getBalance(treasury.publicKey)) - tr0} lamports (1% of 0.1 + 1% of 0.03 SOL = 1,300,000 expected)`);
  const ss = decodeSession((await conn.getAccountInfo(P.sessionPda(vault, sessionKey.publicKey)))!.data);
  console.log(`session: spent today ${ss.spentToday}, trades ${ss.trades}`);

  // pause: swaps stop, SHRINCS withdraw continues
  await send("admin: pause", [P.setConfig(deployer.publicKey, CFG_FIELD.PAUSED, true)], [deployer], { payer: deployer });
  await send("swap while paused", [swap(SIDE.BUY, 1_000_000n, 1n, cat(op(2, 4, 1, 1_000_000n, null), op(5, 3, 6, 1n, poolAuth[1])))], [sessionKey], { expectFail: true });
  await shrincsAction("withdraw while paused", ACTION.WITHDRAW_SOL, Enshrinc.params.withdrawSol(dest, 1_000_000n), P.withdrawSol(relayer.publicKey, vault, dest, 1_000_000n), "stateful");
  await send("admin: unpause", [P.setConfig(deployer.publicKey, CFG_FIELD.PAUSED, false)], [deployer], { payer: deployer });

  // guardian (Privy) revokes; the key is dead
  await send("guardian revokes the session key", [P.revokeSessionGuardian(guardian.publicKey, vault, sessionKey.publicKey, relayer.publicKey)], [guardian]);
  await send("swap with revoked key", [swap(SIDE.BUY, 1_000_000n, 1n, cat(op(2, 4, 1, 1_000_000n, null), op(5, 3, 6, 1n, poolAuth[1])))], [sessionKey], { expectFail: true });
}

const st = await state();
console.log(`vault: nonce ${st.nonce}, next leaf ${st.nextLeaf}, balance ${(await conn.getBalance(vault)) / LAMPORTS_PER_SOL} SOL`);
writeFileSync(new URL(`../docs/e2e-${new URL(rpc).hostname.replace(/\W/g, "_")}.json`, import.meta.url), JSON.stringify({ rpc: new URL(rpc).host, program: pid, vault: vault.toBase58(), steps: report }, null, 1));
console.log(failures === 0 ? "E2E: ALL OK" : `E2E: ${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
