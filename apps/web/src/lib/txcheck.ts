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

function base(msg: VersionedMessage, o: { relayer: string; signer: string; programs: PublicKey[] }) {
  const keys = msg.staticAccountKeys;
  const h = msg.header;
  if (!keys[0]?.equals(new PublicKey(o.relayer))) fail("the network fee must be paid by the Enshrinc relayer");
  const i = keys.findIndex((k) => k.equals(new PublicKey(o.signer)));
  if (i < 0 || i >= h.numRequiredSignatures) fail("our key is not a signer of this transaction");
  // signer + read-only: it cannot be debited by anything in this transaction
  if (i < h.numRequiredSignatures - h.numReadonlySignedAccounts) fail("our key would be writable (could pay or lose funds)");
  for (const ix of msg.compiledInstructions) {
    const pid = keys[ix.programIdIndex];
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

/** pump / PumpSwap `init_user_volume_accumulator` discriminator. */
const INIT_UVA = [94, 6, 202, 115, 255, 96, 232, 183];

/** Session key signs one swap with the amounts it was quoted. */
export function checkSwap(b64: string, o: { relayer: string; sessionKey: string; programId: string; side: "buy" | "sell"; amount: bigint; minOut: bigint; maxFeeBps: number }) {
  const { msg, bytes } = decode(b64);
  const keys = base(msg, { relayer: o.relayer, signer: o.sessionKey, programs: [new PublicKey(o.programId), ComputeBudgetProgram.programId, ATA_PROGRAM, PUMP_FUN, PUMP_SWAP] });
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
  return bytes;
}
