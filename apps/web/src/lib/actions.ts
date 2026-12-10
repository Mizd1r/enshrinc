// Owner actions signed with SHRINCS (withdraw, create/update/revoke session key). The browser
// builds the signed bytes itself from the action the user entered and the vault nonce; the
// server's copy of the message is only compared, never signed.
import { PublicKey } from "@solana/web3.js";
import { Enshrinc, actionMessage, actionFromJson } from "../../../../packages/enshrinc-sdk/src/index.ts";
import { api, type ActionJson, type Config } from "./api.ts";
import { signer } from "./signer.ts";
import { store } from "./store.ts";
import { checkLeafReservation } from "./txcheck.ts";
import { b64, hex } from "./keystore.ts";
import { readVault } from "./rpc.ts";

export type Step = "prepare" | "sign" | "guardian" | "send" | "done";
export const STEP_TEXT: Record<Step, string> = {
  prepare: "Reading your wallet's nonce",
  sign: "Signing with SHRINCS in your browser",
  guardian: "Approve the signature slot in your Privy wallet",
  send: "Uploading the signature and executing on Solana",
  done: "Done",
};

export interface GuardianWallet { address: string; signTransaction(bytes: Uint8Array): Promise<Uint8Array> }

export async function runOwnerAction(o: {
  cfg: Config; vault: string; action: ActionJson; guardian: GuardianWallet; onStep?: (s: Step) => void;
}): Promise<string> {
  const step = o.onStep ?? (() => {});
  const P = new Enshrinc(new PublicKey(o.cfg.programId));
  const vault = new PublicKey(o.vault);
  step("prepare");
  // never sign two different messages with the same stateful slot: ask for a slot above any this
  // device signed, and check the chain (not the server) that it is still free
  const chain = await readVault(o.cfg, o.vault).catch(() => null);
  let min = (await store.maxLeaf(o.vault)) + 1n;
  if (chain && chain.nextLeaf > min) min = chain.nextLeaf;
  let prep = await api.prepare(o.vault, o.action, undefined, min);
  if (prep.leaf !== null && BigInt(prep.leaf) < min) prep = await api.prepare(o.vault, o.action, "stateless");
  const nonce = BigInt(prep.nonce);
  const msg = actionMessage(P, vault, nonce, actionFromJson(o.action));
  if (hex(msg) !== prep.message) throw new Error("The server described a different action than the one you entered. Nothing was signed.");
  const leaf = prep.leaf === null ? null : BigInt(prep.leaf);

  step("sign");
  if (leaf !== null) await store.markLeaf(o.vault, leaf); // before signing: a crash must not allow a second use
  const sig = await signer.sign(msg, leaf);

  step("send");
  const ex = await api.execute(prep.id, b64(sig));
  if (ex.status === "done") { step("done"); return ex.signature!; }
  const t = ex.tx!;
  if (t.signers.length !== 1 || t.signers[0] !== o.guardian.address) throw new Error("This wallet's guardian is a different Privy wallet. Log in with the account that created it.");
  const bytes = checkLeafReservation(t.message, { relayer: o.cfg.relayer, guardian: o.guardian.address, programId: o.cfg.programId, message: msg, leaf: leaf! });
  step("guardian");
  const signed = await o.guardian.signTransaction(unsignedTx(bytes));
  step("send");
  const r = await api.submit(t.id, { signedTx: b64(signed) });
  step("done");
  return r.signature;
}

/** Wire format of an unsigned v0 transaction: compact-u16 count + zeroed signatures + message. */
export function unsignedTx(message: Uint8Array): Uint8Array {
  const n = message[0] & 0x80 ? message[1] : message[0]; // header.numRequiredSignatures (v0 prefix aware)
  const out = new Uint8Array(1 + 64 * n + message.length);
  out[0] = n; out.set(message, 1 + 64 * n);
  return out;
}
