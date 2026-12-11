// Owner action paid by the user's Privy wallet instead of the relayer. Used when the relayer
// cannot pay (daily budget used up, out of SOL, API down): the program accepts any signer as the
// signature-buffer authority, so the guardian wallet opens the buffer, uploads the signature and
// runs the action itself. Everything here is built in the browser from chain data and goes
// straight to the RPC: no Enshrinc server is involved, nothing to trust.
//
// Cost for the user: 5000 lamports per transaction (2 for a stateful signature, up to 9 for a
// stateless one) plus the buffer rent, which comes back to the same wallet when the action runs.
// A withdrawal to a recipient without a token account also pays that account's rent (~0.002 SOL).
import {
  ComputeBudgetProgram, Connection, PublicKey, TransactionMessage, VersionedTransaction, type TransactionInstruction,
} from "@solana/web3.js";
import bs58 from "bs58";
import {
  Enshrinc, actionInstruction, isLaunchVault, ata, createAtaIdempotent, sha, SESSION, SIGBUF, type OwnerAction,
} from "../../../../packages/enshrinc-sdk/src/index.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const ATA_RENT = 2_039_280;

export interface SelfPaidPlan {
  txs: VersionedTransaction[];
  /** lamports the wallet must hold before starting (fees + rent; buffer rent is returned at the end) */
  needLamports: number;
  /** lamports gone for good (fees + new accounts) */
  costLamports: number;
}

/** Build every transaction of the action with `payer` (the vault guardian) as fee payer and buffer authority. */
export async function buildSelfPaid(conn: Connection, P: Enshrinc, o: {
  payer: PublicKey; vault: PublicKey; action: OwnerAction; message: Uint8Array; sig: Uint8Array; leaf: bigint | null;
}): Promise<SelfPaidPlan> {
  const { payer, vault, action: a } = o;
  const first: TransactionInstruction[] = [];
  // a buffer left by an interrupted self-paid attempt blocks this wallet's PDA: close it first (rent comes back)
  if (await conn.getAccountInfo(P.sigbufPda(vault, payer), "confirmed")) first.push(P.closeSigBuffer(payer, vault));
  let ataRent = 0;
  if (a.kind === "withdraw_spl") {
    first.push(createAtaIdempotent(payer, a.to, a.mint, a.tokenProgram));
    if (!(await conn.getAccountInfo(ata(a.to, a.mint, a.tokenProgram), "confirmed"))) ataRent = ATA_RENT;
  }
  first.push(P.openSigBuffer(payer, vault, sha(o.message), o.sig.length, o.leaf, o.leaf === null ? undefined : payer));
  const writes = P.writeSigBuffer(payer, vault, o.sig);
  const launched = a.kind === "withdraw_spl" && isLaunchVault((await conn.getAccountInfo(vault, "confirmed"))?.data ?? new Uint8Array());
  const act = actionInstruction(P, payer, vault, a, payer, launched);
  const cu = o.leaf !== null ? 150_000 : 700_000;
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  const build = (ixs: TransactionInstruction[], units: number) => new VersionedTransaction(new TransactionMessage({
    payerKey: payer, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units }), ...ixs],
  }).compileToV0Message());
  const txs = [build(first, 60_000), ...writes.slice(0, -1).map((w) => build([w], 20_000))];
  const last = writes[writes.length - 1];
  // last chunk + action in one tx when it fits (always for a stateful signature)
  let joined: VersionedTransaction | null = null;
  try { joined = build([last, act], cu); if (joined.serialize().length > 1232) joined = null; } catch { joined = null; }
  if (joined) txs.push(joined); else txs.push(build([last], 20_000), build([act], cu));
  const sigbufRent = await conn.getMinimumBalanceForRentExemption(SIGBUF.HDR + o.sig.length);
  const sessionRent = a.kind === "create_session" ? await conn.getMinimumBalanceForRentExemption(SESSION.LEN) : 0;
  const fees = txs.length * 5000;
  const costLamports = fees + ataRent + sessionRent;
  return { txs, needLamports: costLamports + sigbufRent, costLamports };
}

/** Send in order, waiting for each to confirm (the next one reads the buffer the previous one wrote). */
export async function sendInOrder(conn: Connection, signed: Uint8Array[], onSent?: (i: number) => void): Promise<string> {
  let last = "";
  for (let i = 0; i < signed.length; i++) {
    const raw = signed[i];
    const tx = VersionedTransaction.deserialize(raw);
    last = bs58.encode(tx.signatures[0]);
    // a load-balanced RPC may simulate on a node that has not seen the previous tx yet: retry preflight
    for (let k = 0; ; k++) {
      try { await conn.sendRawTransaction(raw, { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 3 }); break; } catch (e) {
        if (k >= 4) throw new Error(`Transaction ${i + 1} of ${signed.length} failed: ${String((e as Error)?.message ?? e).slice(0, 300)}`);
        await sleep(1500);
      }
    }
    await confirm(conn, raw, last);
    onSent?.(i);
  }
  return last;
}

async function confirm(conn: Connection, raw: Uint8Array, sig: string) {
  const { lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  for (let i = 0; ; i++) {
    await sleep(i === 0 ? 500 : 2000);
    const st = (await conn.getSignatureStatuses([sig]).catch(() => null))?.value[0];
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) {
      if (st.err) throw new Error(`Transaction failed on chain: ${JSON.stringify(st.err)}`);
      return;
    }
    if ((await conn.getBlockHeight("confirmed").catch(() => 0)) > lastValidBlockHeight) throw new Error("A transaction expired before landing. Try again.");
    if (!st) await conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {});
  }
}
