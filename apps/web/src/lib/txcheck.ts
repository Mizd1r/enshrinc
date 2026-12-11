// What a key is allowed to sign. The server hands us transactions to co-sign; before any key
// signs we decode the message and check it does only what the user asked for. A compromised
// server can then at most fail a request, never get a different transaction signed.
import { VersionedMessage, PublicKey, ComputeBudgetProgram } from "@solana/web3.js";
import { ATA_PROGRAM, IX, PUMP_FUN, PUMP_SWAP, sha } from "../../../../packages/enshrinc-sdk/src/index.ts";

export class TxCheckError extends Error {
  constructor(m: string) { super(`Refused to sign: ${m}`); }
}
const fail = (m: string): never => { throw new TxCheckError(m); };
const u64At = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset).getBigUint64(o, true);
const u16At = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset).getUint16(o, true);

export function decode(b64: string) {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return { bytes, msg: VersionedMessage.deserialize(bytes) };
}

/** Jito tip accounts (same list as the API's chain.ts). A swap may carry one tip, paid by the relayer. */
const JITO_TIPS = new Set([
  "96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5", "HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe", "Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY",
  "ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49", "DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh", "ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt",
  "DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL", "3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT",
]);
const SYSTEM = new PublicKey("11111111111111111111111111111111");
const MAX_TIP = 10_000_000n;

function base(msg: VersionedMessage, o: { relayer: string; signer: string; programs: PublicKey[]; jitoTip?: boolean }) {
  const keys = msg.staticAccountKeys;
  const h = msg.header;
  if (!keys[0]?.equals(new PublicKey(o.relayer))) fail("the network fee must be paid by the Enshrinc relayer");
  const i = keys.findIndex((k) => k.equals(new PublicKey(o.signer)));
  if (i < 0 || i >= h.numRequiredSignatures) fail("our key is not a signer of this transaction");
  // signer + read-only: it cannot be debited by anything in this transaction
  if (i < h.numRequiredSignatures - h.numReadonlySignedAccounts) fail("our key would be writable (could pay or lose funds)");
  let tips = 0;
  for (const ix of msg.compiledInstructions) {
    const pid = keys[ix.programIdIndex];
    if (o.jitoTip && pid.equals(SYSTEM)) {
      // only: relayer → Jito tip account, System transfer, small amount, once
      const [from, to] = ix.accountKeyIndexes;
      const ok = ix.data.length === 12 && ix.data[0] === 2 && ix.data[1] === 0 && ix.data[2] === 0 && ix.data[3] === 0 && ix.accountKeyIndexes.length === 2
        && from === 0 && to !== undefined && to < keys.length && JITO_TIPS.has(keys[to].toBase58()) && u64At(ix.data, 4) <= MAX_TIP && ++tips === 1;
      if (!ok) fail("unexpected System program instruction");
      continue;
    }
    if (!o.programs.some((p) => p.equals(pid))) fail(`unexpected program ${pid.toBase58()}`);
  }
  return keys;
}
const ours = (msg: VersionedMessage, programId: string) => {
  const pid = new PublicKey(programId);
  return msg.compiledInstructions.filter((ix) => msg.staticAccountKeys[ix.programIdIndex].equals(pid)).map((ix) => ix.data);
};

/** Privy wallet co-signs the reservation of one signature slot for exactly our message. */
export function checkLeafReservation(b64: string, o: { relayer: string; guardian: string; programId: string; message: Uint8Array; leaf: bigint }) {
  const { msg, bytes } = decode(b64);
  base(msg, { relayer: o.relayer, signer: o.guardian, programs: [new PublicKey(o.programId), ComputeBudgetProgram.programId, ATA_PROGRAM] });
  const opens = ours(msg, o.programId).filter((d) => d[0] === IX.OPEN_SIG_BUFFER);
  const others = ours(msg, o.programId).filter((d) => d[0] !== IX.OPEN_SIG_BUFFER && d[0] !== IX.CLOSE_SIG_BUFFER);
  if (opens.length !== 1 || others.length) fail("expected a single signature-slot reservation");
  const d = opens[0];
  const h = sha(o.message);
  if (!d.slice(1, 33).every((b, i) => b === h[i])) fail("the slot is reserved for a different action");
  if (d[37] !== 1 || u64At(d, 38) !== o.leaf) fail("unexpected signature slot");
  return bytes;
}

/** Privy wallet revokes one session key. */
export function checkGuardianRevoke(b64: string, o: { relayer: string; guardian: string; programId: string }) {
  const { msg, bytes } = decode(b64);
  base(msg, { relayer: o.relayer, signer: o.guardian, programs: [new PublicKey(o.programId), ComputeBudgetProgram.programId] });
  const d = ours(msg, o.programId);
  if (d.length !== 1 || d[0][0] !== IX.REVOKE_SESSION_GUARDIAN) fail("expected a single session-key revoke");
  return bytes;
}

/** Stealth on/off: the guardian signs exactly one `stealth_set` for this vault, with the asked state. */
export function checkStealthSet(b64: string, o: { relayer: string; guardian: string; programId: string; vault: string; on: boolean }) {
  const { msg, bytes } = decode(b64);
  const keys = base(msg, { relayer: o.relayer, signer: o.guardian, programs: [new PublicKey(o.programId), ComputeBudgetProgram.programId] });
  const ix = msg.compiledInstructions.filter((i) => keys[i.programIdIndex].toBase58() === o.programId);
  if (ix.length !== 1 || ix[0].data[0] !== IX.STEALTH_SET || ix[0].data.length !== 2 || ix[0].data[1] !== (o.on ? 1 : 0)) fail("expected a single Stealth switch");
  if (keys[ix[0].accountKeyIndexes[1]].toBase58() !== o.vault) fail("this switches another wallet");
  return bytes;
}

/** pump / PumpSwap `init_user_volume_accumulator` discriminator. */
const INIT_UVA = [94, 6, 202, 115, 255, 96, 232, 183];

/** Session key signs one swap with the amounts it was quoted. */
export function checkSwap(b64: string, o: { relayer: string; sessionKey: string; programId: string; side: "buy" | "sell"; amount: bigint; minOut: bigint; maxFeeBps: number; mandate?: string }) {
  const { msg, bytes } = decode(b64);
  const keys = base(msg, { relayer: o.relayer, signer: o.sessionKey, programs: [new PublicKey(o.programId), ComputeBudgetProgram.programId, ATA_PROGRAM, PUMP_FUN, PUMP_SWAP], jitoTip: true });
  // direct pump routes: the relayer may first create its volume accumulator (rent from the relayer);
  // nothing else from the pump programs at top level
  for (const ix of msg.compiledInstructions) {
    const pid = keys[ix.programIdIndex];
    if ((pid.equals(PUMP_FUN) || pid.equals(PUMP_SWAP)) && !(ix.data.length === 8 && INIT_UVA.every((b, i) => ix.data[i] === b))) fail(`unexpected ${pid.equals(PUMP_FUN) ? "pump.fun" : "PumpSwap"} instruction`);
  }
  const d = ours(msg, o.programId);
  if (d.length !== 1 || d[0][0] !== IX.SESSION_SWAP) fail("expected a single session swap");
  const x = d[0];
  if (x[1] !== (o.side === "buy" ? 0 : 1)) fail("wrong side");
  if (u16At(x, 3) > o.maxFeeBps) fail("platform fee is higher than your tier's");
  if (u64At(x, 5) !== o.amount) fail("amount differs from what you entered");
  if (u64At(x, 13) !== o.minOut) fail("minimum output differs from the quote");
  if (o.mandate) {
    // Lend your bag: the trading account (3) and its session (4) must be exactly this mandate
    const ix = msg.compiledInstructions.find((i) => keys[i.programIdIndex].equals(new PublicKey(o.programId)))!;
    const at = (n: number) => keys[ix.accountKeyIndexes[n]]?.toBase58();
    if (at(3) !== o.mandate || at(4) !== o.mandate) fail("this trade is not for your mandate");
  }
  return bytes;
}

/** Owner's Privy wallet (guardian) closes a mandate: one mandate_close, nothing else. */
export function checkMandateClose(b64: string, o: { relayer: string; guardian: string; programId: string; mandate: string; vault: string }) {
  const { msg, bytes } = decode(b64);
  const keys = base(msg, { relayer: o.relayer, signer: o.guardian, programs: [new PublicKey(o.programId), ComputeBudgetProgram.programId] });
  const ix = msg.compiledInstructions.filter((i) => keys[i.programIdIndex].equals(new PublicKey(o.programId)));
  if (ix.length !== 1 || ix[0].data[0] !== IX.MANDATE_CLOSE) fail("expected a single mandate close");
  const a = ix[0].accountKeyIndexes.map((n) => keys[n]?.toBase58());
  if (a[1] !== o.vault || a[2] !== o.mandate) fail("this closes a different mandate");
  return bytes;
}

// ---------- Enshrinc Launch ----------
const rdStr = (d: Uint8Array, o: number): [string, number] => {
  const n = new DataView(d.buffer, d.byteOffset).getUint32(o, true);
  if (n > 200 || o + 4 + n > d.length) fail("malformed coin data");
  return [new TextDecoder().decode(d.slice(o + 4, o + 4 + n)), o + 4 + n];
};
/** At most this much of the vault pays pump's creation rent (unspent comes back on chain). */
const MAX_CREATE_BUDGET = 50_000_000n;

/**
 * Session key + fresh mint keypair sign the launch: pump create_v2 with OUR vault as creator,
 * the rules the dev picked, then (optionally) one buy with the quoted amounts.
 */
export function checkLaunch(b64: string, o: {
  relayer: string; sessionKey: string; mint: string; programId: string; vault: string; name: string; symbol: string; uri: string;
  sellBps: number; noWithdraw: boolean; buyLamports: bigint; minOut: bigint; maxFeeBps: number;
}) {
  const { msg, bytes } = decode(b64);
  const keys = base(msg, { relayer: o.relayer, signer: o.sessionKey, programs: [new PublicKey(o.programId), ComputeBudgetProgram.programId, ATA_PROGRAM, PUMP_FUN], jitoTip: true });
  if (!keys.slice(0, msg.header.numRequiredSignatures).some((k) => k.equals(new PublicKey(o.mint)))) fail("the new coin's key is not a signer");
  for (const ix of msg.compiledInstructions) {
    if (keys[ix.programIdIndex].equals(PUMP_FUN) && !(ix.data.length === 8 && INIT_UVA.every((b, i) => ix.data[i] === b))) fail("unexpected pump.fun instruction");
  }
  const d = ours(msg, o.programId);
  const creates = d.filter((x) => x[0] === IX.LAUNCH_CREATE), swaps = d.filter((x) => x[0] === IX.SESSION_SWAP);
  if (creates.length !== 1 || swaps.length !== (o.buyLamports > 0n ? 1 : 0) || d.length !== creates.length + swaps.length) fail("expected one launch (+ one buy)");
  const c = creates[0];
  if (u64At(c, 2) > MAX_CREATE_BUDGET) fail("creation budget too high");
  if (u16At(c, 10) !== o.sellBps || c[12] !== (o.noWithdraw ? 1 : 0)) fail("the rules differ from what you chose");
  const cd = c.slice(13);
  if (![214, 144, 76, 236, 95, 139, 49, 180].every((b, i) => cd[i] === b)) fail("not a pump.fun create");
  let p = 8, name: string, symbol: string, uri: string;
  [name, p] = rdStr(cd, p); [symbol, p] = rdStr(cd, p); [uri, p] = rdStr(cd, p);
  if (name !== o.name || symbol !== o.symbol || uri !== o.uri) fail("coin name / ticker / metadata differ");
  if (!new PublicKey(cd.slice(p, p + 32)).equals(new PublicKey(o.vault))) fail("the creator would not be your wallet");
  if (cd[p + 32] !== 0) fail("mayhem mode");
  if (o.buyLamports > 0n) {
    const x = swaps[0];
    if (x[1] !== 0 || u16At(x, 3) > o.maxFeeBps || u64At(x, 5) !== o.buyLamports || u64At(x, 13) !== o.minOut) fail("the first buy differs from the quote");
  }
  return bytes;
}

/** Privy wallet tightens one launch's rules. */
export function checkLaunchTighten(b64: string, o: { relayer: string; guardian: string; programId: string; sellBps: number; noWithdraw: boolean }) {
  const { msg, bytes } = decode(b64);
  base(msg, { relayer: o.relayer, signer: o.guardian, programs: [new PublicKey(o.programId), ComputeBudgetProgram.programId] });
  const d = ours(msg, o.programId);
  if (d.length !== 1 || d[0][0] !== IX.LAUNCH_TIGHTEN || u16At(d[0], 1) !== o.sellBps || d[0][3] !== (o.noWithdraw ? 1 : 0)) fail("expected a single rules update");
  return bytes;
}
