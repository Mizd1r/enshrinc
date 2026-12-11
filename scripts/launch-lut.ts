// Enshrinc Launch: create (and freeze) the address lookup table with the static accounts of a
// launch transaction, so create_v2 + first buy fit in one 1232-byte transaction.
//   node scripts/launch-lut.ts <rpc> <payer.json> <program-id> <treasury>   -> prints LAUNCH_LUT
// Costs ~0.002 SOL rent (stays locked in the frozen table) + fees.
import { readFileSync } from "node:fs";
import { AddressLookupTableProgram, Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { lutAddresses } from "../apps/api/src/launch.ts";

export async function createLaunchLut(conn: Connection, payer: Keypair, programId: PublicKey, treasury: PublicKey, freeze = true) {
  const addrs = await lutAddresses({ conn, programId, treasury });
  const slot = (await conn.getSlot("finalized")) - 20; // a few slots back: some RPC nodes simulate behind the tip
  const [create, lut] = AddressLookupTableProgram.createLookupTable({ authority: payer.publicKey, payer: payer.publicKey, recentSlot: slot });
  const ext = AddressLookupTableProgram.extendLookupTable({ lookupTable: lut, authority: payer.publicKey, payer: payer.publicKey, addresses: addrs });
  await sendAndConfirmTransaction(conn, new Transaction().add(create, ext), [payer], { commitment: "confirmed" });
  // the freeze may be simulated by a node that has not seen the table yet: wait until it is visible
  for (let i = 0; i < 30 && !(await conn.getAccountInfo(lut, "confirmed")); i++) await new Promise((r) => setTimeout(r, 1000));
  if (freeze) await sendAndConfirmTransaction(conn, new Transaction().add(AddressLookupTableProgram.freezeLookupTable({ lookupTable: lut, authority: payer.publicKey })), [payer], { commitment: "confirmed" });
  // a table is usable one slot after its last extension
  const s0 = await conn.getSlot("confirmed");
  while ((await conn.getSlot("confirmed")) <= s0 + 1) await new Promise((r) => setTimeout(r, 400));
  return { lut, n: addrs.length };
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const [rpc, payerPath, pid, treasury] = process.argv.slice(2);
  if (!treasury) throw new Error("usage: node scripts/launch-lut.ts <rpc> <payer.json> <program-id> <treasury>");
  const conn = new Connection(rpc, "confirmed");
  const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(payerPath, "utf8"))));
  const r = await createLaunchLut(conn, payer, new PublicKey(pid), new PublicKey(treasury));
  console.log(`LAUNCH_LUT=${r.lut.toBase58()}  (${r.n} addresses, frozen)`);
}
