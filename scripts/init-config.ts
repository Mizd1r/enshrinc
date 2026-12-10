// One-time Config init after a fresh program deploy.
// node scripts/init-config.ts <rpc> <deployer-keypair.json> <admin> <treasury> <relayer> [--send]
// Without --send it only prints what would be written (and the current Config, if any).
import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { Enshrinc } from "../packages/enshrinc-sdk/src/index.ts";

const [rpc, deployerPath, admin, treasury, relayer] = process.argv.slice(2);
if (!relayer) { console.error("usage: node scripts/init-config.ts <rpc> <deployer.json> <admin> <treasury> <relayer> [--send]"); process.exit(2); }
const send = process.argv.includes("--send");
const conn = new Connection(rpc, "confirmed");
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(deployerPath, "utf8"))));
const P = new Enshrinc(new PublicKey(process.env.ENSHRINC_PROGRAM_ID ?? "HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT"));
const cfg = P.configPda();

function show(d: Buffer) {
  const k = (o: number) => new PublicKey(d.subarray(o, o + 32)).toBase58();
  console.log({ paused: d[2] === 1, admin: k(8), treasury: k(40), relayer: k(72) });
}

console.log("program", P.programId.toBase58(), "config", cfg.toBase58(), "deployer", deployer.publicKey.toBase58());
const cur = await conn.getAccountInfo(cfg);
if (cur) { console.log("Config already exists:"); show(cur.data); process.exit(0); }
console.log("will write", { admin, treasury, relayer });
if (!send) process.exit(0);
const ix = P.initConfig(deployer.publicKey, new PublicKey(admin), new PublicKey(treasury), new PublicKey(relayer));
const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [deployer], { commitment: "confirmed" });
console.log("init_config", sig);
show((await conn.getAccountInfo(cfg, "confirmed") ?? (await new Promise(r => setTimeout(r, 3000)), await conn.getAccountInfo(cfg)))!.data);
