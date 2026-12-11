// Mainnet fork fixtures for the direct pump.fun curve / PumpSwap routes.
//
// Picks a live SOL-paired bonding curve and a live SOL-quoted PumpSwap pool from recent
// mainnet trades and dumps every account the v3 curve / v2 pool trades touch, plus the
// pump and PumpSwap program binaries, into tests/fork/fixtures/ (git-ignored: third-party
// binaries and fast-moving state). tests/wallet/tests/fork.rs loads them into Mollusk.
//
//   node tests/fork/dump.ts <mainnet-rpc-url>
import { Connection, PublicKey } from "@solana/web3.js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const rpc = process.argv[2] ?? process.env.MAINNET_RPC;
if (!rpc) throw new Error("usage: node tests/fork/dump.ts <mainnet-rpc-url>");
const c = new Connection(rpc, "confirmed");
const out = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
mkdirSync(out, { recursive: true });

const PUMP = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
const AMM = new PublicKey("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
const LOADER_V3 = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const WSOL = "So11111111111111111111111111111111111111112";

type Acc = { lamports: number; owner: string; executable: boolean; data: string };

/** Line format read by tests/wallet/tests/fork.rs (no JSON/base64 deps there):
 *  `meta <name> <value>` and `acc <pubkey> <owner> <lamports> <executable 0|1> <hex data>`. */
function save(name: string, meta: Record<string, string>, accs: Record<string, Acc | null>) {
  const lines = Object.entries(meta).map(([k, v]) => `meta ${k} ${v}`);
  for (const [k, a] of Object.entries(accs)) {
    if (a) lines.push(`acc ${k} ${a.owner} ${a.lamports} ${a.executable ? 1 : 0} ${Buffer.from(a.data, "base64").toString("hex")}`);
  }
  writeFileSync(join(out, `${name}.txt`), lines.join("\n") + "\n");
}
async function accounts(keys: string[]): Promise<Record<string, Acc | null>> {
  const r: Record<string, Acc | null> = {};
  for (let i = 0; i < keys.length; i += 100) {
    const part = keys.slice(i, i + 100);
    const infos = await c.getMultipleAccountsInfo(part.map((k) => new PublicKey(k)));
    part.forEach((k, j) => {
      const a = infos[j];
      r[k] = a ? { lamports: a.lamports, owner: a.owner.toBase58(), executable: a.executable, data: Buffer.from(a.data).toString("base64") } : null;
    });
  }
  return r;
}

async function dumpProgram(id: PublicKey, name: string) {
  const pd = PublicKey.findProgramAddressSync([id.toBuffer()], LOADER_V3)[0];
  const a = await c.getAccountInfo(pd);
  if (!a) throw new Error(`no programdata for ${id}`);
  const elf = a.data.subarray(45); // UpgradeableLoaderState::ProgramData header
  writeFileSync(join(out, `${name}.so`), elf);
  console.log(`${name}.so ${elf.length} bytes (slot ${a.data.readBigUInt64LE(4)})`);
}

/** Recent top-level instructions of `prog` with exactly `n` accounts. */
async function recent(prog: PublicKey, n: number, pages = 6) {
  const found: string[][] = [];
  let before: string | undefined;
  for (let p = 0; p < pages && found.length < 40; p++) {
    const sigs = await c.getSignaturesForAddress(prog, { limit: 100, before });
    if (!sigs.length) break;
    before = sigs[sigs.length - 1].signature;
    const ok = sigs.filter((s) => !s.err).slice(0, 40);
    const txs = await c.getParsedTransactions(ok.map((s) => s.signature), { maxSupportedTransactionVersion: 1 } as never);
    for (const tx of txs) {
      // top-level and CPI (bots / aggregators) trades
      for (const ix of [...(tx?.transaction.message.instructions ?? []), ...(tx?.meta?.innerInstructions ?? []).flatMap((x) => x.instructions)]) {
        if (ix.programId.equals(prog) && "accounts" in ix && ix.accounts.length === n) found.push(ix.accounts.map((k) => k.toBase58()));
      }
    }
  }
  return found;
}

async function curve() {
  for (const a of await recent(PUMP, 17)) {
    if (a[2] !== WSOL) continue; // quote_mint: SOL-paired only
    const bc = await c.getAccountInfo(new PublicKey(a[5]));
    if (!bc || bc.data.length < 206) continue;
    const complete = bc.data[48] === 1;
    const cashback = bc.data[82] === 1;
    if (complete || cashback) continue;
    const vt = bc.data.readBigUInt64LE(8), vq = bc.data.readBigUInt64LE(16);
    const keys = [a[0], a[1], a[2], a[5], a[6], a[12], a[13], a[15]];
    const accs = await accounts(keys);
    const meta = {
      global: a[0], mint: a[1], baseTokenProgram: a[3], curve: a[5], curveBaseAta: a[6], curveQuoteAta: a[7], feeConfig: a[12],
      buyback: a[13], eventAuthority: a[15], virtualTokenReserves: vt.toString(), virtualSolReserves: vq.toString(),
    };
    save("curve", meta, accs);
    console.log("curve", meta);
    return;
  }
  throw new Error("no live SOL-paired curve found in recent trades");
}

async function pool() {
  for (const a of await recent(AMM, 17)) {
    if (a[4] !== WSOL) continue; // quote_mint
    const p = await c.getAccountInfo(new PublicKey(a[0]));
    if (!p || p.data.length < 261) continue;
    if (p.data[244] === 1) continue; // cashback pool: v2 trades unsupported
    const keys = [a[0], a[2], a[3], a[4], a[7], a[8], a[13], a[14], a[15]];
    const accs = await accounts(keys);
    const meta = {
      pool: a[0], globalConfig: a[2], mint: a[3], baseTokenProgram: a[9], poolBase: a[7], poolQuote: a[8], feeConfig: a[13], buyback: a[14],
      eventAuthority: a[15], virtualQuoteReserves: p.data.readBigInt64LE(245).toString(),
    };
    save("pool", meta, accs);
    console.log("pool", meta);
    return;
  }
  throw new Error("no live SOL-quoted PumpSwap v2 trade found");
}

/** Enshrinc Launch: what pump.fun `create_v2` (non-mayhem) and the fee-sharing program read. */
async function launch() {
  const MAYHEM = new PublicKey("MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e");
  const p = (seeds: (Buffer | Uint8Array)[], prog: PublicKey) => PublicKey.findProgramAddressSync(seeds, prog)[0].toBase58();
  const meta = {
    global: p([Buffer.from("global")], PUMP),
    mintAuthority: p([Buffer.from("mint-authority")], PUMP),
    eventAuthority: p([Buffer.from("__event_authority")], PUMP),
    globalParams: p([Buffer.from("global-params")], MAYHEM),
    solVault: p([Buffer.from("sol-vault")], MAYHEM),
    mayhem: MAYHEM.toBase58(),
    feesGlobal: p([Buffer.from("global")], FEES),
    feesEventAuthority: p([Buffer.from("__event_authority")], FEES),
    ammEventAuthority: p([Buffer.from("__event_authority")], AMM),
    feeConfig: p([Buffer.from("fee_config"), PUMP.toBuffer()], FEES),
  };
  const accs = await accounts(Object.values(meta));
  save("launch", meta, accs);
  console.log("launch", meta);
}

const FEES = new PublicKey("pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ");
await dumpProgram(PUMP, "pump");
await dumpProgram(AMM, "pump_amm");
await dumpProgram(FEES, "pump_fees");
await launch();
await curve();
await pool();
// Everything a validator fork needs besides the two programs (scripts/pump-fork.sh --clone's
// these): the accounts above plus all 8 buyback fee recipients of each venue (the relayer
// picks one at random), minus the wSOL mint that every validator already has.
const clone = new Set<string>();
for (const f of ["curve", "pool", "launch"]) {
  for (const l of readFileSync(join(out, `${f}.txt`), "utf8").split("\n")) if (l.startsWith("acc ")) clone.add(l.split(" ")[1]);
}
const gl = (await c.getAccountInfo(PublicKey.findProgramAddressSync([Buffer.from("global")], PUMP)[0]))!.data;
const gc = (await c.getAccountInfo(PublicKey.findProgramAddressSync([Buffer.from("global_config")], AMM)[0]))!.data;
const ATA = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"), TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
for (let i = 0; i < 8; i++) {
  clone.add(new PublicKey(gl.subarray(741 + 32 * i, 773 + 32 * i)).toBase58());
  const w = new PublicKey(gc.subarray(643 + 32 * i, 675 + 32 * i));
  clone.add(PublicKey.findProgramAddressSync([w.toBuffer(), TOKEN.toBuffer(), new PublicKey(WSOL).toBuffer()], ATA)[0].toBase58());
}
clone.delete(WSOL);
clone.delete("MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e"); // cloned as a program by scripts/pump-fork.sh
writeFileSync(join(out, "clone.txt"), [...clone].join("\n") + "\n");
writeFileSync(join(out, "slot.txt"), `${await c.getSlot()}\n`);
