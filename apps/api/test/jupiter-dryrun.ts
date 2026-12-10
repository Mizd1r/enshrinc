// Mainnet dry run of the Jupiter route builder: builds the full session_swap transaction for a
// hypothetical vault (buy + sell, a few tokens) and checks size/accounts. Sends nothing.
// node apps/api/test/jupiter-dryrun.ts <mainnet-rpc>
import { Connection, Keypair, PublicKey, TransactionMessage, ComputeBudgetProgram } from "@solana/web3.js";
import { jupiterRouter } from "../src/router.ts";
import { Enshrinc, ata, createAtaIdempotent, WSOL_MINT, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ROUTE } from "../../../packages/enshrinc-sdk/src/index.ts";

const conn = new Connection(process.argv[2], "confirmed");
const P = new Enshrinc(new PublicKey("HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT"));
const router = jupiterRouter("https://lite-api.jup.ag", "", conn);
const vault = P.vaultPda(new Uint8Array(48).fill(7), Keypair.generate().publicKey);
const [wsol] = P.wsolPda(vault);
const relayer = Keypair.generate().publicKey, sk = Keypair.generate().publicKey;
let bad = 0;
const mints = process.argv.slice(3).length ? process.argv.slice(3) : [
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", // BONK
  "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn", // PUMP (token-2022)
];
for (const m of mints) {
  const mint = new PublicKey(m);
  const tp = (await conn.getAccountInfo(mint))!.owner;
  const vtok = ata(vault, mint, tp);
  for (const side of ["buy", "sell"] as const) {
    try {
      const amountIn = side === "buy" ? 50_000_000n : 1_000_000n;
      const r = await router.build({ vault, wsolPda: wsol, vaultToken: vtok, mint, tokenProgram: tp, side, amountIn, slippageBps: 100, routes: ROUTE.JUPITER });
      const ix = P.sessionSwap({ sessionKey: sk, relayer, treasury: Keypair.generate().publicKey, vault, vaultToken: vtok, mint, side: side === "buy" ? 0 : 1, route: r.route, feeBps: 100, amountIn, minOut: 1n, quoteOut: r.quoteOut, routeKeys: r.routeKeys, routeData: r.routeData });
      const msg = new TransactionMessage({ payerKey: relayer, recentBlockhash: "11111111111111111111111111111111", instructions: [
        ComputeBudgetProgram.setComputeUnitLimit({ units: r.cu }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20000 }), createAtaIdempotent(relayer, vault, mint, tp), ix,
      ] }).compileToV0Message(r.luts);
      const size = msg.serialize().length + 1 + 64 * msg.header.numRequiredSignatures;
      const wsolAta = ata(vault, WSOL_MINT).toBase58();
      const leaks = r.routeKeys.filter((k) => k.pubkey.toBase58() === wsolAta).length;
      const accs = 13 + r.routeKeys.length;
      const okk = size <= 1232 && leaks === 0 && accs <= 77;
      if (!okk) bad++;
      console.log(`${okk ? "ok  " : "FAIL"} ${m.slice(0, 6)} ${side}: ${size} B, ${accs} accounts, ${r.luts.length} LUTs, route ${r.labels.join(">")}, out ${r.quoteOut}${leaks ? " wSOL ATA leaked" : ""}`);
    } catch (e) { bad++; console.log(`FAIL ${m.slice(0, 6)} ${side}: ${(e as Error).message}`); }
  }
}
console.log(bad ? `JUPITER DRYRUN: ${bad} FAILURES` : "JUPITER DRYRUN: ALL OK");
