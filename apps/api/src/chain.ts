// Solana I/O for the relayer: building v0 messages with the relayer as fee payer, keeping
// pending transactions until the other signers (Privy guardian, session key) sign the exact
// bytes, then co-signing and sending. The relayer never signs a message it did not build.
import { randomBytes } from "node:crypto";
import {
  Connection, Keypair, PublicKey, TransactionMessage, VersionedMessage, VersionedTransaction, ComputeBudgetProgram,
  type TransactionInstruction, type AddressLookupTableAccount,
} from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519";
import bs58 from "bs58";
import { Enshrinc, explainError } from "../../../packages/enshrinc-sdk/src/index.ts";
import type { Db } from "./db.ts";
import { kvJson, type KV } from "./kv.ts";
import { ApiError, bad, notFound, limited } from "./errors.ts";

export interface PendingTx {
  id: string;
  kind: string;
  userId: number;
  vault: string | null;
  message: string; // base64 serialized v0 message
  signers: string[]; // required signers besides the relayer
  createdAt: number;
  estimateLamports: number; // relayer spend reserved against the daily budget
  meta: Record<string, any>;
}

export interface Chain {
  conn: Connection;
  relayer: Keypair;
  program: Enshrinc;
}

const PENDING_TTL = 180;
const day = () => Math.floor(Date.now() / 86_400_000);

export function makeChain(rpcUrl: string, relayerSecret: Uint8Array, programId: string): Chain {
  return { conn: new Connection(rpcUrl, "confirmed"), relayer: Keypair.fromSecretKey(relayerSecret), program: new Enshrinc(new PublicKey(programId)) };
}

export async function compile(c: Chain, ixs: TransactionInstruction[], opts: { cu: number; priority: number; luts?: AddressLookupTableAccount[] }) {
  const { blockhash } = await c.conn.getLatestBlockhash("confirmed");
  const all = [ComputeBudgetProgram.setComputeUnitLimit({ units: opts.cu }), ...(opts.priority > 0 ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: opts.priority })] : []), ...ixs];
  return new TransactionMessage({ payerKey: c.relayer.publicKey, recentBlockhash: blockhash, instructions: all }).compileToV0Message(opts.luts ?? []);
}

/** Network fee upper bound for a message: 5000 per signature + priority. */
export function feeEstimate(msg: VersionedMessage, cu: number, priority: number) {
  return 5000 * msg.header.numRequiredSignatures + Math.ceil((cu * priority) / 1e6);
}

export class Relay {
  c: Chain;
  db: Db;
  kv: KV;
  constructor(c: Chain, db: Db, kv: KV) { this.c = c; this.db = db; this.kv = kv; }

  // ---- budget: lamports the relayer fronted today (fees + unrecovered rent) ----
  async reserve(lamports: number, budget: number) {
    const k = `relayer:spent:${day()}`;
    const n = await this.kv.incrBy(k, lamports, 2 * 86400);
    if (n > budget) {
      await this.kv.incrBy(k, -lamports, 2 * 86400);
      throw limited("The relayer's daily budget is used up. Try again later.", { scope: "relayer_budget" });
    }
  }
  async settle(reserved: number, actual: number) { await this.kv.incrBy(`relayer:spent:${day()}`, actual - reserved, 2 * 86400); }
  async spentToday() { return Number((await this.kv.get(`relayer:spent:${day()}`)) ?? 0); }

  // ---- pending transactions ----
  async park(p: Omit<PendingTx, "id" | "createdAt">): Promise<PendingTx> {
    const tx: PendingTx = { ...p, id: randomBytes(12).toString("base64url"), createdAt: Date.now() };
    await kvJson.set(this.kv, `ptx:${tx.id}`, tx, PENDING_TTL);
    return tx;
  }
  async take(id: string, userId: number): Promise<PendingTx> {
    if (!/^[A-Za-z0-9_-]{16}$/.test(id)) throw notFound("Unknown or expired transaction");
    const p = await kvJson.get<PendingTx>(this.kv, `ptx:${id}`);
    if (!p || p.userId !== userId) throw notFound("Unknown or expired transaction");
    // one shot: a pending tx can be submitted once
    if (!(await this.kv.setNx(`ptx-used:${id}`, "1", PENDING_TTL))) throw new ApiError(409, "already_submitted", "This transaction was already submitted");
    return p;
  }

  /**
   * Attach the outside signatures to the parked message (exact bytes), verify them,
   * co-sign with the relayer. `signedTx` (base64 VersionedTransaction) or `signatures`
   * ({ pubkey: base58 signature }) are accepted.
   */
  cosign(p: PendingTx, input: { signedTx?: string; signatures?: Record<string, string> }): VersionedTransaction {
    const msgBytes = Buffer.from(p.message, "base64");
    const tx = new VersionedTransaction(VersionedMessage.deserialize(msgBytes));
    const keys = tx.message.staticAccountKeys.slice(0, tx.message.header.numRequiredSignatures).map((k) => k.toBase58());
    let sigs: Record<string, Uint8Array> = {};
    if (input.signedTx) {
      const st = VersionedTransaction.deserialize(Buffer.from(input.signedTx, "base64"));
      if (!Buffer.from(st.message.serialize()).equals(msgBytes)) throw bad("Signed transaction does not match the prepared one");
      st.signatures.forEach((s, i) => (sigs[keys[i]] = s));
    } else if (input.signatures) {
      for (const [k, s] of Object.entries(input.signatures)) {
        let b: Uint8Array;
        try { b = bs58.decode(s); } catch { throw bad(`Bad signature encoding for ${k}`); }
        sigs[k] = b;
      }
    } else throw bad("signatures or signedTx required");
    for (const signer of p.signers) {
      const s = sigs[signer];
      const i = keys.indexOf(signer);
      if (i < 0 || !s || s.length !== 64 || !ed25519.verify(s, msgBytes, new PublicKey(signer).toBytes()))
        throw bad(`Missing or invalid signature for ${signer}`);
      tx.signatures[i] = s;
    }
    tx.sign([this.c.relayer]);
    return tx;
  }

  /** Send with preflight (a failing simulation costs nothing), confirm, record. */
  async send(tx: VersionedTransaction, rec: { kind: string; vault: string | null; userId: number | null; reserved: number }): Promise<string> {
    const sig = bs58.encode(tx.signatures[0]);
    try {
      await this.c.conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 3 });
    } catch (e: any) {
      await this.settle(rec.reserved, 0);
      let logs: string[] = e?.transactionLogs ?? e?.logs ?? (await e?.getLogs?.(this.c.conn).catch(() => null)) ?? [];
      // some RPCs return no logs with the preflight error: simulate once more to get them
      if (!logs?.length) logs = (await this.c.conn.simulateTransaction(tx, { sigVerify: false, commitment: "confirmed" }).catch(() => null))?.value.logs ?? [];
      const why = describe(e?.transactionMessage ?? e?.message, logs);
      const tail = logs.filter((l) => !/consumed \d+ of|^Program \w+ (invoke|success)/.test(l)).slice(-6).join(" | ");
      await this.db.query("INSERT INTO app_errors(source, message) VALUES ($1, $2)", [`tx_rejected:${rec.kind}`, `${rec.vault ?? "-"}: ${why}${tail ? ` || ${tail}` : ""}`.slice(0, 1500)]).catch(() => {});
      throw new ApiError(422, "tx_rejected", why, { stage: "simulation" });
    }
    const res = await this.confirm(tx, sig);
    const meta = (await this.c.conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null))?.meta;
    // net outflow: rent paid now and refunded later (signature buffers) nets out across txs
    const spent = meta ? meta.preBalances[0] - meta.postBalances[0] : rec.reserved;
    await this.settle(rec.reserved, spent);
    const err = res.err ? describe(JSON.stringify(res.err), meta?.logMessages ?? []) : null;
    await this.db.query(
      "INSERT INTO relayer_txs(sig, kind, vault, user_id, net_lamports, ok, error) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (sig) DO NOTHING",
      [sig, rec.kind, rec.vault, rec.userId, spent, !err, err],
    );
    if (err) throw new ApiError(422, "tx_failed", err, { signature: sig });
    return sig;
  }

  /** Rebroadcast every 2 s until confirmed or the blockhash expires (dropped packets are normal). */
  private async confirm(tx: VersionedTransaction, sig: string): Promise<{ err: unknown }> {
    const raw = tx.serialize();
    const { lastValidBlockHeight } = await this.c.conn.getLatestBlockhash("confirmed");
    for (let i = 0; ; i++) {
      await new Promise((r) => setTimeout(r, i === 0 ? 500 : 2000));
      const st = (await this.c.conn.getSignatureStatuses([sig]).catch(() => null))?.value[0];
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return { err: st.err };
      const h = await this.c.conn.getBlockHeight("confirmed").catch(() => 0);
      if (h > lastValidBlockHeight) return { err: "transaction expired before landing" };
      if (!st) await this.c.conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {});
    }
  }

  /** Build + sign + send a relayer-only transaction. */
  async sendOwn(ixs: TransactionInstruction[], o: { cu: number; priority: number; kind: string; vault: string | null; userId: number | null; budget: number; extraLamports?: number; luts?: AddressLookupTableAccount[] }) {
    const msg = await compile(this.c, ixs, { cu: o.cu, priority: o.priority, luts: o.luts });
    const reserved = feeEstimate(msg, o.cu, o.priority) + (o.extraLamports ?? 0);
    await this.reserve(reserved, o.budget);
    const tx = new VersionedTransaction(msg);
    tx.sign([this.c.relayer]);
    return this.send(tx, { kind: o.kind, vault: o.vault, userId: o.userId, reserved });
  }
}

/** Program error -> readable reason; otherwise the most telling log line. */
export function describe(message: unknown, logs: string[]): string {
  const why = explainError({ message: String(message ?? ""), logs });
  if (/custom program error|"Custom"/i.test(String(message) + logs.join(" "))) return why;
  const detail = String(message ?? "").match(/Message: ([^\n]+)/)?.[1];
  if (detail && !logs.length) return detail.replace(/^Transaction simulation failed: /, "").slice(0, 240);
  const hint = [...logs].reverse().find((l) => /failed|error|insufficient|exceeded/i.test(l));
  return hint ? `${why.replace(/\.$/, "")}: ${hint.replace(/^Program \w+ /, "").slice(0, 200)}` : why;
}

export const explorer = (sig: string, cluster?: string) => `https://solscan.io/tx/${sig}${cluster ? `?cluster=${cluster}` : ""}`;
