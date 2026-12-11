// Owner actions signed with SHRINCS (withdraw, create/update/revoke session key). The browser
// builds the signed bytes itself from the action the user entered and the vault nonce; the
// server's copy of the message is only compared, never signed.
import { Connection, PublicKey } from "@solana/web3.js";
import { Enshrinc, actionMessage, actionFromJson, SHAPE_BALANCED, TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from "../../../../packages/enshrinc-sdk/src/index.ts";
import { api, ApiError, type ActionJson, type Config } from "./api.ts";
import { signer } from "./signer.ts";
import { store } from "./store.ts";
import { checkLeafReservation } from "./txcheck.ts";
import { b64, hex } from "./keystore.ts";
import { readVault, rpcUrl } from "./rpc.ts";
import { buildSelfPaid, sendInOrder } from "./selfpay.ts";

export type Step = "prepare" | "sign" | "guardian" | "pay" | "send" | "done";
export const STEP_TEXT: Record<Step, string> = {
  prepare: "Reading your wallet's nonce",
  sign: "Signing with SHRINCS in your browser",
  guardian: "Approve the signature slot in your Privy wallet",
  pay: "Approve the transactions in your Privy wallet (it pays the network fee)",
  send: "Uploading the signature and executing on Solana",
  done: "Done",
};

export interface GuardianWallet {
  address: string;
  signTransaction(bytes: Uint8Array): Promise<Uint8Array>;
  /** one wallet prompt for several transactions, when the wallet supports it */
  signAllTransactions?(txs: Uint8Array[]): Promise<Uint8Array[]>;
}

/** What was already signed, so the self-paid retry can reuse it instead of burning another slot. */
interface Signed { nonce: bigint; leaf: bigint | null; message: Uint8Array; sig: Uint8Array }

/**
 * The relayer cannot carry this action (daily budget used up, out of SOL, API unreachable).
 * Nothing moved; the UI offers runOwnerActionSelfPaid.
 */
export class RelayerUnavailable extends Error {
  prior: Signed | null;
  constructor(message: string, prior: Signed | null) { super(message); this.name = "RelayerUnavailable"; this.prior = prior; }
}
function relayerDown(e: unknown) {
  if (!(e instanceof ApiError)) return false;
  if (e.code === "relayer_unavailable" || e.details.selfPay === true || e.code === "network") return true;
  if (e.code === "limit" && e.details.scope === "relayer_budget") return true;
  // the relayer wallet itself could not pay the fee
  if ((e.code === "tx_rejected" || e.code === "tx_failed") && /insufficient (funds|lamports)|no record of a prior credit/i.test(e.message)) return true;
  return e.status >= 500 && e.code !== "paused";
}
const DOWN_TEXT = "Enshrinc's relayer cannot pay for this right now. Nothing was sent and your funds are safe.";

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
  let prep;
  try {
    prep = await api.prepare(o.vault, o.action, undefined, min);
    if (prep.leaf !== null && BigInt(prep.leaf) < min) prep = await api.prepare(o.vault, o.action, "stateless");
  } catch (e) { if (relayerDown(e)) throw new RelayerUnavailable(DOWN_TEXT, null); throw e; }
  const nonce = BigInt(prep.nonce);
  const msg = actionMessage(P, vault, nonce, actionFromJson(o.action));
  if (hex(msg) !== prep.message) throw new Error("The server described a different action than the one you entered. Nothing was signed.");
  const leaf = prep.leaf === null ? null : BigInt(prep.leaf);

  step("sign");
  if (leaf !== null) await store.markLeaf(o.vault, leaf); // before signing: a crash must not allow a second use
  const sig = await signer.sign(msg, leaf);

  const mine: Signed = { nonce, leaf, message: msg, sig };
  const down = (e: unknown) => relayerDown(e) ? new RelayerUnavailable(e instanceof ApiError && e.code === "relayer_unavailable" ? e.message : DOWN_TEXT, mine) : e;

  step("send");
  const ex = await api.execute(prep.id, b64(sig)).catch((e) => { throw down(e); });
  if (ex.status === "done") { step("done"); return ex.signature!; }
  const t = ex.tx!;
  if (t.signers.length !== 1 || t.signers[0] !== o.guardian.address) throw new Error("This wallet's guardian is a different Privy wallet. Log in with the account that created it.");
  const bytes = checkLeafReservation(t.message, { relayer: o.cfg.relayer, guardian: o.guardian.address, programId: o.cfg.programId, message: msg, leaf: leaf! });
  step("guardian");
  const signed = await o.guardian.signTransaction(unsignedTx(bytes));
  step("send");
  const r = await api.submit(t.id, { signedTx: b64(signed) }).catch((e) => { throw down(e); });
  step("done");
  return r.signature;
}

/**
 * The same owner action with the Privy wallet (the vault guardian) as fee payer and signature
 * buffer authority. Built from chain data in this tab and sent straight to the RPC: works with the
 * Enshrinc API down. Reuses the SHRINCS signature from the relayer attempt when its slot is still free.
 */
export async function runOwnerActionSelfPaid(o: {
  cfg: Config; vault: string; action: ActionJson; guardian: GuardianWallet; prior?: Signed | null; onStep?: (s: Step) => void;
}): Promise<string> {
  const step = o.onStep ?? (() => {});
  const P = new Enshrinc(new PublicKey(o.cfg.programId));
  const vault = new PublicKey(o.vault);
  const conn = new Connection(rpcUrl(o.cfg), "confirmed");
  const payer = new PublicKey(o.guardian.address);
  step("prepare");
  const chain = await readVault(o.cfg, o.vault);
  if (!chain) throw new Error("Cannot read your wallet from Solana right now. Try again in a minute.");
  if (!chain.guardian.equals(payer)) throw new Error("This wallet's guardian is a different Privy wallet. Log in with the account that created it.");
  const a = actionFromJson(o.action);
  if (a.kind === "withdraw_spl") {
    const mi = await conn.getAccountInfo(a.mint);
    if (!mi || !(mi.owner.equals(TOKEN_PROGRAM) || mi.owner.equals(TOKEN_2022_PROGRAM))) throw new Error("Unknown token mint");
    a.tokenProgram = mi.owner;
  }
  const msg = actionMessage(P, vault, chain.nonce, a);
  let s: Signed;
  const p = o.prior;
  if (p && p.nonce === chain.nonce && hex(p.message) === hex(msg) && (p.leaf === null || p.leaf >= chain.nextLeaf)) s = p;
  else {
    let min = (await store.maxLeaf(o.vault)) + 1n;
    if (chain.nextLeaf > min) min = chain.nextLeaf;
    const budget = chain.shape === SHAPE_BALANCED ? 2n ** BigInt(chain.depth) : 0n;
    const leaf = min < budget ? min : null;
    step("sign");
    if (leaf !== null) await store.markLeaf(o.vault, leaf);
    s = { nonce: chain.nonce, leaf, message: msg, sig: await signer.sign(msg, leaf) };
  }
  const plan = await buildSelfPaid(conn, P, { payer, vault, action: a, message: s.message, sig: s.sig, leaf: s.leaf });
  const bal = await conn.getBalance(payer, "confirmed");
  if (bal < plan.needLamports) {
    const sol = (l: number) => (l / 1e9).toFixed(4);
    throw new Error(`Your Privy wallet ${o.guardian.address} has ${sol(bal)} SOL; this needs about ${sol(plan.needLamports)} SOL (${sol(plan.needLamports - plan.costLamports)} of it comes back when the action runs). Send a little SOL to it and try again.`);
  }
  step("pay");
  const raw = plan.txs.map((t) => t.serialize());
  const signedTxs = o.guardian.signAllTransactions ? await o.guardian.signAllTransactions(raw) : await seq(raw, (t) => o.guardian.signTransaction(t));
  step("send");
  const sig = await sendInOrder(conn, signedTxs);
  step("done");
  return sig;
}
async function seq<T, R>(xs: T[], f: (x: T) => Promise<R>) { const out: R[] = []; for (const x of xs) out.push(await f(x)); return out; }

/** Wire format of an unsigned v0 transaction: compact-u16 count + zeroed signatures + message. */
export function unsignedTx(message: Uint8Array): Uint8Array {
  const n = message[0] & 0x80 ? message[1] : message[0]; // header.numRequiredSignatures (v0 prefix aware)
  const out = new Uint8Array(1 + 64 * n + message.length);
  out[0] = n; out.set(message, 1 + 64 * n);
  return out;
}
