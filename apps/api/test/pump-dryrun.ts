// Mainnet dry run of the direct pump.fun / PumpSwap route builder (read-only, sends nothing).
// Finds a live SOL-paired curve and a canonical PumpSwap pool from recent trades (or takes
// mints as arguments), builds buy + sell routes for a hypothetical vault, checks the accounts
// against pump's own on-chain config and compares the quote with Jupiter's.
// node apps/api/test/pump-dryrun.ts <mainnet-rpc> [mint ...]
import { Connection, Keypair, PublicKey, TransactionMessage, ComputeBudgetProgram } from "@solana/web3.js";
import { pumpRouter, pumpPdas } from "../src/pump.ts";
import { Enshrinc, ata, createAtaIdempotent, WSOL_MINT, PUMP_FUN, PUMP_SWAP, ROUTE } from "../../../packages/enshrinc-sdk/src/index.ts";

const conn = new Connection(process.argv[2], "confirmed");
const P = new Enshrinc(new PublicKey("HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT"));
const relayer = Keypair.generate().publicKey, sk = Keypair.generate().publicKey;
const router = pumpRouter(conn, relayer);
const vault = P.vaultPda(new Uint8Array(48).fill(9), Keypair.generate().publicKey);
const [wsol] = P.wsolPda(vault);
let bad = 0;
const check = (label: string, cond: boolean, extra = "") => { console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? `: ${extra}` : ""}`); if (!cond) bad++; };

/** Mints of recent 17-account trades on `prog` (v3 curve / v2 pool). */
async function recentMints(prog: PublicKey, mintIdx: number, n = 3) {
  const out = new Set<string>();
  const sigs = (await conn.getSignaturesForAddress(prog, { limit: 60 })).filter((s) => !s.err).slice(0, 30);
  const txs = await conn.getParsedTransactions(sigs.map((s) => s.signature), { maxSupportedTransactionVersion: 1 } as never);
  for (const tx of txs) {
    // pump is mostly reached through bots / aggregators: look at inner instructions too
    const all = [...(tx?.transaction.message.instructions ?? []), ...(tx?.meta?.innerInstructions ?? []).flatMap((x) => x.instructions)];
    for (const ix of all) if (ix.programId.equals(prog) && "accounts" in ix && ix.accounts.length === 17) out.add(ix.accounts[mintIdx].toBase58());
  }
  return [...out].slice(0, n);
}

async function jupQuote(inM: PublicKey, outM: PublicKey, amount: bigint) {
  const r = await fetch(`https://lite-api.jup.ag/swap/v1/quote?inputMint=${inM}&outputMint=${outM}&amount=${amount}&slippageBps=100`);
  const j: any = await r.json().catch(() => ({}));
  return j.outAmount ? BigInt(j.outAmount) : null;
}

const mints = process.argv.length > 3 ? process.argv.slice(3) : [...(await recentMints(PUMP_FUN, 1)), ...(await recentMints(PUMP_SWAP, 3))];
const g = (await conn.getAccountInfo(pumpPdas.global))!.data, gc = (await conn.getAccountInfo(pumpPdas.ammGlobalConfig))!.data;
const buybacks = new Set<string>();
for (let i = 0; i < 8; i++) {
  buybacks.add(new PublicKey(g.subarray(741 + 32 * i, 773 + 32 * i)).toBase58());
  buybacks.add(ata(new PublicKey(gc.subarray(643 + 32 * i, 675 + 32 * i)), WSOL_MINT).toBase58());
}
for (const m of mints) {
  const mint = new PublicKey(m);
  const info = await conn.getAccountInfo(mint);
  if (!info) { console.log(`skip ${m}: no mint`); continue; }
  const tp = info.owner, vtok = ata(vault, mint, tp);
  const v = await router.findVenue(mint);
  if (!v) { console.log(`skip ${m.slice(0, 8)}: not on a supported venue (cashback / token-paired / migrated without canonical pool)`); continue; }
  for (const side of ["buy", "sell"] as const) {
    const amountIn = side === "buy" ? 50_000_000n : venueOutTokens(v);
    const r = await router.build({ vault, wsolPda: wsol, vaultToken: vtok, mint, tokenProgram: tp, side, amountIn, slippageBps: 100, routes: ROUTE.ALL }, v);
    if (!r) { check(`${m.slice(0, 8)} ${side}: route built`, false); continue; }
    const ix = P.sessionSwap({ sessionKey: sk, relayer, treasury: Keypair.generate().publicKey, vault, vaultToken: vtok, mint, side: side === "buy" ? 0 : 1, route: r.route, feeBps: 100, amountIn, minOut: 1n, quoteOut: r.quoteOut, routeKeys: r.routeKeys, routeData: r.routeData });
    const msg = new TransactionMessage({ payerKey: relayer, recentBlockhash: "11111111111111111111111111111111", instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: r.cu }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20000 }), createAtaIdempotent(relayer, vault, mint, tp), ...(r.pre ?? []), ix,
    ] }).compileToV0Message();
    const size = msg.serialize().length + 1 + 64 * msg.header.numRequiredSignatures;
    const bb = r.routeKeys[r.route === ROUTE.PUMP_FUN ? 13 : 14].pubkey.toBase58();
    const exist = await conn.getMultipleAccountsInfo(r.routeKeys.map((k) => k.pubkey));
    // accounts that must already exist on mainnet (everything except the vault side and lazily created ones)
    const mustExist = r.route === ROUTE.PUMP_FUN ? [0, 1, 2, 3, 4, 5, 6, 12, 13, 14, 16] : [0, 2, 3, 4, 7, 8, 9, 10, 11, 13, 14, 16];
    const missing = mustExist.filter((i) => !exist[i]);
    const [inM, outM] = side === "buy" ? [WSOL_MINT, mint] : [mint, WSOL_MINT];
    const jq = await jupQuote(inM, outM, amountIn);
    const vsJup = jq ? ((Number(r.quoteOut) / Number(jq) - 1) * 10_000).toFixed(1) + " bps vs Jupiter" : "no Jupiter quote";
    check(`${m.slice(0, 8)} ${r.labels[0]} ${side}: ${size} B legacy-less v0, buyback ${buybacks.has(bb) ? "listed" : "UNKNOWN"}, ${r.pre?.length ?? 0} pre-ix, quote ${r.quoteOut} (${vsJup}), impact ${r.priceImpactPct.toFixed(2)}%`,
      size <= 1232 && buybacks.has(bb) && missing.length === 0, missing.length ? `missing accounts ${missing.join(",")}` : "");
  }
}
function venueOutTokens(v: { tokRes: bigint }) {
  return v.tokRes / 100_000n; // sell 0.001% of the token reserve
}
console.log(bad ? `PUMP DRYRUN: ${bad} FAILED` : "PUMP DRYRUN: all ok");
process.exit(bad ? 1 : 0);
