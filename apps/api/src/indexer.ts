// Indexer: deposits, withdrawals, trades, session-key changes and rejected txs per vault.
// Source: signatures of the vault address and of its token accounts (SPL deposits only touch
// the token account), via the Helius RPC. A Helius webhook (or our own sends) pokes a vault for
// an immediate pass; otherwise active vaults are polled often and idle ones rarely.
import { PublicKey, type Connection, type ConfirmedSignatureInfo, type ParsedTransactionWithMeta, type PartiallyDecodedInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import type { Ctx } from "./ctx.ts";
import { logError } from "./db.ts";
import { IX, explainError, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, WSOL_MINT } from "../../../packages/enshrinc-sdk/src/index.ts";

export interface Ev {
  kind: "deposit" | "withdraw" | "swap" | "session_create" | "session_update" | "session_revoke" | "vault_create" | "rejected" | "mandate_create" | "mandate_close" | "mandate_sweep";
  ix: number;
  ok: boolean;
  mint?: string | null;
  amount?: string | null;
  solAmount?: string | null;
  side?: "buy" | "sell" | null;
  fee?: string | null;
  sessionKey?: string | null;
  counterparty?: string | null;
  error?: string | null;
}

const rdU64 = (b: Uint8Array, o: number) => new DataView(b.buffer, b.byteOffset).getBigUint64(o, true);
const TAG_KIND: Record<number, Ev["kind"]> = {
  [IX.CREATE_VAULT]: "vault_create", [IX.WITHDRAW_SOL]: "withdraw", [IX.WITHDRAW_SPL]: "withdraw", [IX.CREATE_SESSION]: "session_create",
  [IX.UPDATE_SESSION]: "session_update", [IX.REVOKE_SESSION]: "session_revoke", [IX.REVOKE_SESSION_GUARDIAN]: "session_revoke", [IX.SESSION_SWAP]: "swap",
  // Lend your bag: SOL into a mandate and back, positions swept back
  [IX.MANDATE_CREATE]: "mandate_create", [IX.MANDATE_CLOSE]: "mandate_close", [IX.MANDATE_SWEEP]: "mandate_sweep",
  // Stealth: a SHRINCS withdrawal straight from a sub-wallet (moves between the vault and its sub-wallets are internal)
  [IX.STEALTH_WITHDRAW]: "withdraw",
};

/** Pure: events for `vault` in one parsed transaction. */
export function classify(tx: ParsedTransactionWithMeta, vault: string, programId: string): Ev[] {
  const meta = tx.meta;
  if (!meta) return [];
  const keys = tx.transaction.message.accountKeys.map((k) => k.pubkey.toBase58());
  const bal = (addr: string) => { const i = keys.indexOf(addr); return i < 0 ? 0n : BigInt(meta.postBalances[i]) - BigInt(meta.preBalances[i]); };
  const tokDelta = (accIndex: number) => {
    const pre = meta.preTokenBalances?.find((b) => b.accountIndex === accIndex);
    const post = meta.postTokenBalances?.find((b) => b.accountIndex === accIndex);
    return { delta: BigInt(post?.uiTokenAmount.amount ?? "0") - BigInt(pre?.uiTokenAmount.amount ?? "0"), mint: post?.mint ?? pre?.mint ?? null, owner: post?.owner ?? pre?.owner ?? null };
  };
  const err = meta.err ? explainError({ message: JSON.stringify(meta.err), logs: meta.logMessages ?? [] }) : null;
  const out: Ev[] = [];
  const ours = tx.transaction.message.instructions
    .map((ix, i) => ({ ix: ix as PartiallyDecodedInstruction, i }))
    .filter(({ ix }) => ix.programId.toBase58() === programId && "data" in ix);

  for (const { ix, i } of ours) {
    const d = bs58.decode(ix.data);
    const kind = TAG_KIND[d[0]];
    if (!kind) continue; // config / signature-buffer plumbing
    const acc = ix.accounts.map((a) => a.toBase58());
    const vaultPos: Record<number, number> = { [IX.CREATE_VAULT]: 1, [IX.REVOKE_SESSION_GUARDIAN]: 1, [IX.SESSION_SWAP]: 3, [IX.MANDATE_CLOSE]: 1, [IX.MANDATE_SWEEP]: 1 };
    if (acc[vaultPos[d[0]] ?? 0] !== vault) continue;
    if (err) { out.push({ kind: "rejected", ix: i, ok: false, error: `${kind}: ${err}`, sessionKey: d[0] === IX.SESSION_SWAP ? acc[0] : null }); continue; }
    const e: Ev = { kind, ix: i, ok: true };
    if (d[0] === IX.WITHDRAW_SOL) Object.assign(e, { mint: null, solAmount: rdU64(d, 1).toString(), counterparty: acc[3] });
    if (d[0] === IX.WITHDRAW_SPL) {
      const dest = tokDelta(keys.indexOf(acc[5]));
      Object.assign(e, { mint: acc[4], amount: rdU64(d, 1).toString(), counterparty: dest.owner ?? acc[5] });
    }
    if (d[0] === IX.CREATE_SESSION) Object.assign(e, { sessionKey: new PublicKey(d.slice(1, 33)).toBase58(), counterparty: acc[3] });
    if (d[0] === IX.UPDATE_SESSION || d[0] === IX.REVOKE_SESSION) e.counterparty = acc[3]; // session PDA; key resolved by the caller
    if (d[0] === IX.REVOKE_SESSION_GUARDIAN) e.counterparty = acc[2];
    if (d[0] === IX.STEALTH_WITHDRAW) {
      if (acc.length === 5) Object.assign(e, { mint: null, solAmount: rdU64(d, 1).toString(), counterparty: acc[4] });
      else Object.assign(e, { mint: acc[5], amount: rdU64(d, 1).toString(), counterparty: tokDelta(keys.indexOf(acc[6])).owner ?? acc[6] });
    }
    if (d[0] === IX.MANDATE_CREATE) Object.assign(e, { mint: null, solAmount: (-bal(vault)).toString(), counterparty: acc[3], sessionKey: new PublicKey(d.slice(1, 33)).toBase58() });
    if (d[0] === IX.MANDATE_CLOSE) Object.assign(e, { mint: null, solAmount: bal(vault).toString(), counterparty: acc[2] });
    if (d[0] === IX.MANDATE_SWEEP) {
      const to = tokDelta(keys.indexOf(acc[4]));
      Object.assign(e, { mint: acc[3], amount: to.delta.toString(), counterparty: acc[0] });
    }
    if (d[0] === IX.SESSION_SWAP) {
      const buy = d[1] === 0;
      const fee = bal(acc[9]);
      const vaultDelta = bal(vault);
      const tok = tokDelta(keys.indexOf(acc[7]));
      Object.assign(e, {
        side: buy ? "buy" : "sell", mint: acc[8], sessionKey: acc[0], fee: fee.toString(),
        solAmount: (buy ? -vaultDelta - fee : vaultDelta + fee).toString(), amount: (buy ? tok.delta : -tok.delta).toString(),
      });
    }
    out.push(e);
  }
  // Deposits: plain transfers into the vault or its token accounts (no Enshrinc instruction).
  if (!err && ours.length === 0) {
    const sol = bal(vault);
    const from = keys[0];
    if (sol > 0n) out.push({ kind: "deposit", ix: 0, ok: true, mint: null, solAmount: sol.toString(), counterparty: from });
    const seen = new Set<number>();
    for (const b of [...(meta.postTokenBalances ?? []), ...(meta.preTokenBalances ?? [])]) {
      if (seen.has(b.accountIndex)) continue;
      seen.add(b.accountIndex);
      const t = tokDelta(b.accountIndex);
      if (t.owner === vault && t.delta > 0n && t.mint && t.mint !== WSOL_MINT.toBase58())
        out.push({ kind: "deposit", ix: 100 + b.accountIndex, ok: true, mint: t.mint, amount: t.delta.toString(), counterparty: from });
    }
  }
  return out;
}

/**
 * Every signature newer than `until` (all history when there is no cursor), newest first, paging
 * with `before`. Stops at `maxPages` pages; `complete` is false then (the oldest part is skipped).
 */
export async function newSignatures(conn: Pick<Connection, "getSignaturesForAddress">, address: PublicKey, until: string | undefined, pageSize = 1000, maxPages = 20) {
  const out: ConfirmedSignatureInfo[] = [];
  let before: string | undefined;
  for (let i = 0; i < maxPages; i++) {
    const page = await conn.getSignaturesForAddress(address, { until, before, limit: pageSize }, "confirmed");
    out.push(...page);
    if (page.length < pageSize) return { sigs: out, complete: true };
    before = page[page.length - 1].signature;
  }
  return { sigs: out, complete: false };
}

export class Indexer {
  c: Ctx;
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private queue = new Set<string>();
  private lastDiscovery = new Map<string, number>();
  /** Set once the Helius webhook is registered: active vaults then poll once a minute, not every pass. */
  webhookLive = false;
  constructor(c: Ctx) { this.c = c; }

  start() { const tick = async () => { await this.cycle().catch((e) => logError(this.c.db, "indexer", e)); this.timer = setTimeout(tick, this.c.env.indexerIntervalMs); }; this.timer = setTimeout(tick, 1000); }
  stop() { if (this.timer) clearTimeout(this.timer); }
  poke(vault: string) { this.queue.add(vault); setTimeout(() => this.drain().catch((e) => logError(this.c.db, "indexer", e)), 1500); }

  private async drain() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.size) {
        const v = this.queue.values().next().value as string;
        this.queue.delete(v);
        await this.indexVault(v);
      }
    } finally { this.running = false; }
  }

  /** Active vaults (owner seen in the last 15 min) every cycle; idle ones every 10 min. */
  async cycle() {
    const { rows } = await this.c.db.query(
      `SELECT v.address FROM vaults v JOIN users u ON u.id = v.user_id
       WHERE v.indexed_at IS NULL OR v.indexed_at < now() - interval '10 minutes'
          OR (u.last_seen > now() - interval '15 minutes' AND v.indexed_at < now() - $1::interval)
       ORDER BY v.indexed_at NULLS FIRST LIMIT 100`, [this.webhookLive ? "60 seconds" : "0 seconds"]);
    for (const r of rows) this.queue.add(r.address);
    await this.drain();
  }

  async indexVault(vault: string) {
    const c = this.c;
    await this.discover(vault);
    await this.indexAddress(vault, vault, "vault");
    const { rows } = await c.db.query("SELECT address FROM token_accounts WHERE vault = $1", [vault]);
    for (const r of rows) await this.indexAddress(vault, r.address, "token");
    // Stealth sub-wallets: their trades are the vault's (one history)
    const subs = await c.db.query("SELECT address FROM stealth_subs WHERE vault = $1", [vault]);
    for (const r of subs.rows) await this.indexAddress(vault, r.address, "stealth");
    await c.db.query("UPDATE vaults SET indexed_at = now() WHERE address = $1", [vault]);
  }

  private async discover(vault: string) {
    const last = this.lastDiscovery.get(vault) ?? 0;
    if (Date.now() - last < 60_000) return;
    this.lastDiscovery.set(vault, Date.now());
    for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
      const r = await this.c.chain.conn.getTokenAccountsByOwner(new PublicKey(vault), { programId }, "confirmed");
      for (const a of r.value) {
        const mint = new PublicKey(a.account.data.subarray(0, 32)).toBase58();
        const r2 = await this.c.db.query("INSERT INTO token_accounts(address, vault, mint) VALUES ($1,$2,$3) ON CONFLICT (address) DO NOTHING", [a.pubkey.toBase58(), vault, mint]);
        if (r2.rowCount) this.c.watch([a.pubkey.toBase58()]);
      }
    }
  }

  private async indexAddress(vault: string, address: string, which: "vault" | "token" | "stealth") {
    const c = this.c;
    const table = which === "vault" ? "vaults" : which === "token" ? "token_accounts" : "stealth_subs";
    const { rows } = await c.db.query(`SELECT index_cursor FROM ${table} WHERE address = $1`, [address]);
    const until = rows[0]?.index_cursor ?? undefined;
    const { sigs, complete } = await newSignatures(c.chain.conn, new PublicKey(address), until);
    if (!sigs.length) return;
    if (!complete) await logError(c.db, "indexer", new Error(`${address}: more than ${sigs.length} new signatures in one pass; older ones skipped`));
    const pid = c.chain.program.programId.toBase58();
    const ordered = [...sigs].reverse(); // oldest first
    for (let n = 0; n < ordered.length; n++) {
      const s = ordered[n];
      // move the cursor as we go, so a crash mid-way resumes where it stopped
      if (n > 0 && n % 50 === 0) await c.db.query(`UPDATE ${table} SET index_cursor = $2 WHERE address = $1`, [address, ordered[n - 1].signature]);
      const tx = await c.chain.conn.getParsedTransaction(s.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
      if (!tx) continue;
      // a sub-wallet's own events (its swaps, deposits sent to it) are stored under its vault
      for (const e of classify(tx, which === "stealth" ? address : vault, pid)) {
        if ((e.kind === "session_update" || e.kind === "session_revoke") && e.counterparty) {
          const k = await c.db.query("SELECT session_key FROM events WHERE vault = $1 AND kind = 'session_create' AND counterparty = $2 LIMIT 1", [vault, e.counterparty]);
          e.sessionKey = k.rows[0]?.session_key ?? null;
        }
        await c.db.query(
          `INSERT INTO events(vault, sig, ix, kind, ok, mint, amount, sol_amount, side, fee, session_key, counterparty, error, slot, block_time)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14, to_timestamp($15)) ON CONFLICT DO NOTHING`,
          [vault, s.signature, e.ix, e.kind, e.ok, e.mint ?? null, e.amount ?? null, e.solAmount ?? null, e.side ?? null, e.fee ?? null,
            e.sessionKey ?? null, e.counterparty ?? null, e.error ?? null, tx.slot, tx.blockTime ?? Math.floor(Date.now() / 1000)],
        );
      }
    }
    await c.db.query(`UPDATE ${table} SET index_cursor = $2 WHERE address = $1`, [address, sigs[0].signature]);
  }
}
