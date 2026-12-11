// Owner actions authorised by SHRINCS (withdraw SOL/SPL, create/update/revoke session key).
//
//  1. POST /v1/actions/prepare -> nonce + reserved leaf (+ the message, for convenience only:
//     the browser rebuilds it with the SDK's actionMessage and signs its own bytes).
//  2. POST /v1/actions/execute with the SHRINCS signature. We verify it off-chain first (an
//     invalid signature never costs the relayer a fee). Stateful signatures burn a leaf, which
//     needs the guardian (Privy wallet): the response then carries a tx to sign, and
//     POST /v1/tx/{id}/submit finishes the action. Stateless signatures go straight through.
//  3. Relayer opens the signature buffer, uploads it in chunks, the last chunk + the action
//     run in one tx. The program re-verifies everything; we are only the courier.
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import type { Ctx } from "./ctx.ts";
import type { User } from "./auth.ts";
import { kvJson } from "./kv.ts";
import { ApiError, bad, notFound, limited, ruleViolation } from "./errors.ts";
import { ownedVault, vaultState, sessions } from "./vaults.ts";
import { userTier } from "./tiers.ts";
import { compile, feeEstimate, type PendingTx } from "./chain.ts";
import { logError } from "./db.ts";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
import {
  actionFromJson, actionMessage, actionInstruction, isLaunchVault, decodeLaunch, launchLeftToday, createAtaIdempotent, ata, sha, DOMAIN, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, MAX_SIG_LEN, SESSION,
  type OwnerAction,
} from "../../../packages/enshrinc-sdk/src/index.ts";

interface PreparedAction {
  id: string;
  userId: number;
  vault: string;
  action: any; // JSON form
  nonce: string;
  leaf: string | null;
  mode: "stateful" | "stateless";
}

const TTL = 600;
const day = () => Math.floor(Date.now() / 86_400_000);

async function countTx(c: Ctx, u: User) {
  const s = await c.settings.get();
  const n = await c.kv.incrBy(`utx:${u.id}:${day()}`, 1, 86400);
  if (n > s.relayer.perUserDailyTx) throw limited("Daily transaction limit reached for this account");
}

/**
 * Withdrawals are never held back by the relayer's daily budget or the per-user tx cap: the
 * program promises the owner can always leave. Fees and signature-buffer rent (returned when the
 * action runs) are still counted, just not capped. Two things stay capped: the rent of a NEW
 * recipient token account (never returned to the relayer, so it is a real cost an attacker could
 * farm), and an empty relayer wallet. In both cases the API answers `relayer_unavailable` and the
 * app lets the Privy wallet pay the fees itself (apps/web/src/lib/selfpay.ts).
 */
export const isWithdraw = (kind: string) => kind === "withdraw_sol" || kind === "withdraw_spl";
const NO_CAP = Number.MAX_SAFE_INTEGER;
/** Keep this much on the relayer after a withdrawal: a flow is 2-9 txs, never leave one half done. */
const RELAYER_FLOOR = 5_000_000;
const unavailable = (msg: string, details: Record<string, unknown> = {}) =>
  new ApiError(503, "relayer_unavailable", `${msg} Your funds are safe: you can withdraw paying the network fee from your Privy wallet.`, { selfPay: true, ...details });

export async function prepare(c: Ctx, u: User, body: { vault: string; action: any; mode?: "stateful" | "stateless"; minLeaf?: string }) {
  await ownedVault(c, u, body.vault);
  let a: OwnerAction;
  try { a = actionFromJson(body.action); } catch (e: any) { throw bad(`Bad action: ${e.message}`); }
  // SPL: the token program comes from chain, not from the client
  if (a.kind === "withdraw_spl") {
    const mi = await c.chain.conn.getAccountInfo(a.mint);
    if (!mi || !(mi.owner.equals(TOKEN_PROGRAM) || mi.owner.equals(TOKEN_2022_PROGRAM))) throw bad("Unknown token mint");
    a.tokenProgram = mi.owner;
    body.action = { ...body.action, tokenProgram: mi.owner.toBase58() };
    // Enshrinc Launch rules of the coin this vault launched (readable error; the program enforces them)
    const li = await c.chain.conn.getAccountInfo(c.chain.program.launchPda(a.mint), "confirmed");
    if (li && li.owner.equals(c.chain.program.programId) && li.data[0] === 5) {
      const l = decodeLaunch(li.data);
      if (l.vault.toBase58() === body.vault) {
        if (l.noWithdraw) throw ruleViolation("launch_locked", "You locked withdrawals of this coin when you launched it. You can still sell it within your daily limit.");
        const left = launchLeftToday(l, mi.data.readBigUInt64LE(36), Math.floor(Date.now() / 1000));
        if (a.amount > left) throw ruleViolation("launch_limit", `Your launch rules allow moving ${left.toString()} more raw units of this coin today`, { left: left.toString() });
      }
    }
  }
  // Stealth: what sits in the sub-wallets is gathered into the vault first (internal moves,
  // relayer-paid); the withdrawal itself is the usual SHRINCS-signed one from the vault.
  if ((a.kind === "withdraw_sol" || a.kind === "withdraw_spl") && (await c.db.query("SELECT 1 FROM stealth_subs WHERE vault = $1 LIMIT 1", [body.vault])).rowCount) {
    const v = new PublicKey(body.vault);
    const short = a.kind === "withdraw_sol"
      ? await c.chain.conn.getAccountInfo(v, "confirmed").then(async (i) => !i || BigInt(i.lamports - (await c.chain.conn.getMinimumBalanceForRentExemption(i.data.length))) < a.amount)
      : await c.chain.conn.getTokenAccountBalance(ata(v, a.mint, a.tokenProgram), "confirmed").then((b) => BigInt(b.value.amount) < a.amount, () => true);
    if (short) await (await import("./stealth.ts")).gatherAll(c, body.vault, false, a.kind === "withdraw_spl" ? a.mint.toBase58() : "SOL").catch((e) => logError(c.db, "stealth_gather", e));
  }
  if (a.kind === "create_mandate") {
    // only through the hidden /v1/lend route (feature gate there); here: tier + readable checks
    const t = await userTier(c, u);
    if (!t.tier.features.lend) throw new ApiError(422, "tier_limit", `Lend your bag is not part of your tier (${t.tier.name})`, { tier: t.tier.id });
    await (await import("./lend.ts")).checkCreate(c, u, body.vault, a, body.action);
  }
  if (a.kind === "create_session") {
    const [t, list] = await Promise.all([userTier(c, u), sessions(c, body.vault)]);
    const active = list.filter((s) => !s.expired).length;
    if (active >= t.tier.maxSessionKeys)
      throw new ApiError(422, "tier_limit", `Your tier (${t.tier.name}) allows ${t.tier.maxSessionKeys} active session key(s). Revoke one or upgrade your tier.`, { tier: t.tier.id, max: t.tier.maxSessionKeys });
    if (a.rules.expiresAt <= BigInt(Math.floor(Date.now() / 1000))) throw bad("Expiry must be in the future");
  }
  const { state } = await vaultState(c, body.vault);
  const budget = state.shape === 1 ? 2n ** BigInt(state.depth) : 0n;
  // the browser asks to skip slots it already signed for an action that never landed (the program allows leaf >= next_leaf)
  const min = body.minLeaf !== undefined ? BigInt(body.minLeaf) : 0n;
  const leaf = state.nextLeaf > min ? state.nextLeaf : min;
  const mode = body.mode ?? (leaf < budget ? "stateful" : "stateless");
  if (mode === "stateful" && leaf >= budget) throw bad("No stateful signatures left; use stateless");
  const p: PreparedAction = {
    id: crypto.randomUUID(), userId: u.id, vault: body.vault, action: body.action, nonce: state.nonce.toString(),
    leaf: mode === "stateful" ? leaf.toString() : null, mode,
  };
  await kvJson.set(c.kv, `act:${p.id}`, p, TTL);
  const msg = actionMessage(c.chain.program, new PublicKey(body.vault), state.nonce, a);
  return { id: p.id, nonce: p.nonce, leaf: p.leaf, mode, message: Buffer.from(msg).toString("hex"), domain: Buffer.from(DOMAIN).toString() };
}

export async function execute(c: Ctx, u: User, body: { id: string; signature: string }) {
  const p = await kvJson.get<PreparedAction>(c.kv, `act:${body.id}`);
  if (!p || p.userId !== u.id) throw notFound("Unknown or expired action; prepare it again");
  const sig = Buffer.from(body.signature, "base64");
  if (sig.length === 0 || sig.length > MAX_SIG_LEN) throw bad("Bad signature length");
  const a = actionFromJson(p.action);
  const vault = new PublicKey(p.vault);
  const { state } = await vaultState(c, p.vault);
  if (state.nonce.toString() !== p.nonce) throw new ApiError(409, "stale", "The wallet changed since this action was prepared; prepare it again");
  const msg = actionMessage(c.chain.program, vault, state.nonce, a);
  const kind = c.shrincs.verify(msg, sig, DOMAIN, state.pubkey);
  if (!kind) throw new ApiError(422, "bad_signature", "SHRINCS signature does not verify for this action");
  if (kind !== p.mode) throw bad(`Expected a ${p.mode} signature`);
  if (p.mode === "stateful" && state.nextLeaf > BigInt(p.leaf!)) throw new ApiError(409, "stale", "Signature slot moved; prepare again");
  const withdraw = isWithdraw(a.kind);
  if (!withdraw) await countTx(c, u);

  const P = c.chain.program;
  const relayer = c.chain.relayer.publicKey;
  const s = await c.settings.get();
  const pre: TransactionInstruction[] = [];
  // a buffer left over from an interrupted action blocks the PDA: close it first
  if (await c.chain.conn.getAccountInfo(P.sigbufPda(vault, relayer))) pre.push(P.closeSigBuffer(relayer, vault));
  // the recipient's token account is created up front: the final tx is size-bound by the signature
  if (a.kind === "withdraw_spl") pre.push(createAtaIdempotent(relayer, a.to, a.mint, a.tokenProgram));
  const ataRent = a.kind === "withdraw_spl" && !(await c.chain.conn.getAccountInfo(ata(a.to, a.mint, a.tokenProgram))) ? 2_039_280 : 0;
  const open = P.openSigBuffer(relayer, vault, sha(msg), sig.length, p.leaf === null ? null : BigInt(p.leaf), state.guardian);
  const job: ActionJob = { actionId: p.id, vault: p.vault, sig: sig.toString("base64"), action: p.action, mode: p.mode };
  const sigbufRent = await c.chain.conn.getMinimumBalanceForRentExemption(112 + sig.length);
  if (withdraw) {
    // a new recipient token account is the one unrecovered cost: it stays under the daily budget
    if (ataRent && (await c.relay.spentToday()) + ataRent > s.relayer.dailyBudgetLamports)
      throw unavailable("The relayer's daily budget cannot cover a new token account for this recipient.", { scope: "relayer_budget" });
    const bal = await c.chain.conn.getBalance(relayer).catch(() => null);
    if (bal !== null && bal < RELAYER_FLOOR + sigbufRent + ataRent) throw unavailable("The relayer is out of SOL right now.", { scope: "relayer_balance" });
  }

  if (p.mode === "stateful") {
    // guardian co-signs the leaf reservation; relayer pays
    const m = await compile(c.chain, [...pre, open], { cu: 60_000, priority: s.relayer.priorityMicroLamports });
    const est = feeEstimate(m, 60_000, s.relayer.priorityMicroLamports) + sigbufRent + ataRent;
    const ptx = await c.relay.park({
      kind: "action_open", userId: u.id, vault: p.vault, message: Buffer.from(m.serialize()).toString("base64"),
      signers: [state.guardian.toBase58()], estimateLamports: est, meta: { job },
    });
    return { status: "needs_guardian" as const, tx: { id: ptx.id, message: ptx.message, signers: ptx.signers } };
  }
  await c.relay.sendOwn([...pre, open], { cu: 60_000, priority: s.relayer.priorityMicroLamports, kind: "action_open", vault: p.vault, userId: u.id, budget: withdraw ? NO_CAP : s.relayer.dailyBudgetLamports, extraLamports: sigbufRent + ataRent });
  return { status: "done" as const, ...(await finish(c, u, job)) };
}

export interface ActionJob { actionId: string; vault: string; sig: string; action: any; mode: "stateful" | "stateless" }

/** Upload the signature and run the action (after the buffer is open). */
export async function finish(c: Ctx, u: User, job: ActionJob) {
  const P = c.chain.program;
  const relayer = c.chain.relayer.publicKey;
  const vault = new PublicKey(job.vault);
  const a = actionFromJson(job.action);
  const s = await c.settings.get();
  const o = { priority: s.relayer.priorityMicroLamports, vault: job.vault, userId: u.id, budget: isWithdraw(a.kind) ? NO_CAP : s.relayer.dailyBudgetLamports };
  const writes = P.writeSigBuffer(relayer, vault, Uint8Array.from(Buffer.from(job.sig, "base64")));
  // The buffer was opened by the previous tx. A load-balanced RPC may simulate the next step on a
  // node that has not seen it yet (BAD_ACCOUNT in preflight): wait until it is visible, and retry a
  // rejected preflight a few times (a failed simulation costs nothing and changes no state).
  const sigbuf = P.sigbufPda(vault, relayer);
  for (let i = 0; i < 20 && !(await c.chain.conn.getAccountInfo(sigbuf, "confirmed").catch(() => null)); i++) await sleep(750);
  const sendOwn: typeof c.relay.sendOwn = async (ixs, opts) => {
    for (let i = 0; ; i++) {
      try { return await c.relay.sendOwn(ixs, opts); } catch (e) {
        if (!(e instanceof ApiError && e.code === "tx_rejected") || i >= 3) throw e;
        await sleep(1500);
      }
    }
  };
  for (const w of writes.slice(0, -1)) await sendOwn([w], { ...o, cu: 20_000, kind: "action_upload" });
  const last = writes[writes.length - 1];
  const launched = a.kind === "withdraw_spl" && isLaunchVault((await c.chain.conn.getAccountInfo(vault, "confirmed"))?.data ?? new Uint8Array());
  const act = actionInstruction(P, relayer, vault, a, relayer, launched);
  const extra = a.kind === "create_session" ? await c.chain.conn.getMinimumBalanceForRentExemption(SESSION.LEN) : 0;
  const cu = job.mode === "stateful" ? 150_000 : 700_000;
  // last chunk + action in one tx when it fits, otherwise two txs (the buffer keeps the signature)
  const probe = await compile(c.chain, [last, act], { cu, priority: o.priority });
  let sig: string;
  if (probe.serialize().length + 1 + 64 * probe.header.numRequiredSignatures <= 1232) sig = await sendOwn([last, act], { ...o, cu, kind: a.kind, extraLamports: extra });
  else {
    await sendOwn([last], { ...o, cu: 20_000, kind: "action_upload" });
    sig = await sendOwn([act], { ...o, cu, kind: a.kind, extraLamports: extra });
  }
  await c.kv.del(`act:${job.actionId}`);
  c.poke(job.vault);
  if (a.kind === "create_mandate") return { signature: sig, mandate: await (await import("./lend.ts")).recordCreate(c, u, job.vault, a, job.action, sig) };
  return { signature: sig };
}

/** Second half of a parked transaction (after the outside signer signed). */
export async function submitParked(c: Ctx, u: User, id: string, input: { signedTx?: string; signatures?: Record<string, string> }) {
  const p: PendingTx = await c.relay.take(id, u.id);
  const s = await c.settings.get();
  const tx = c.relay.cosign(p, input);
  if (p.kind === "swap") {
    const { checkSwapSubmit } = await import("./swap.ts");
    await checkSwapSubmit(c, u, p);
  }
  if (p.kind === "launch") {
    const { checkLaunchSubmit } = await import("./launch.ts");
    await checkLaunchSubmit(c, p);
  }
  const free = p.kind === "action_open" && isWithdraw((p.meta.job as ActionJob).action.kind);
  await c.relay.reserve(p.estimateLamports, free ? NO_CAP : s.relayer.dailyBudgetLamports);
  const sig = await c.relay.send(tx, { kind: p.kind, vault: p.vault, userId: u.id, reserved: p.estimateLamports, jito: (p.kind === "swap" || p.kind === "launch") && p.meta.jito === true });
  if (p.vault) c.poke(p.vault);
  if (p.kind === "launch") await (await import("./launch.ts")).recordLaunch(c, p, sig);
  if (p.kind === "lend_close") await (await import("./lend.ts")).afterClose(c, p);
  if (p.kind === "stealth_set" && p.vault) await (await import("./stealth.ts")).afterToggle(c, p.vault, p.meta.on === true);
  if (p.kind === "swap" && p.meta.mandate) (await import("./lend.ts")).forget(String(p.meta.mandate));
  if (p.kind === "action_open") return { openSignature: sig, ...(await finish(c, u, p.meta.job as ActionJob)) };
  return { signature: sig };
}

/** Guardian (Privy wallet) revokes a session key; nothing else is unlocked by this path. */
export async function revokeByGuardian(c: Ctx, u: User, body: { vault: string; key: string }) {
  const v = await ownedVault(c, u, body.vault);
  const P = c.chain.program;
  const vault = new PublicKey(body.vault);
  const key = new PublicKey(body.key);
  if (!(await c.chain.conn.getAccountInfo(P.sessionPda(vault, key)))) throw notFound("Session key not found");
  const s = await c.settings.get();
  await countTx(c, u);
  const guardian = new PublicKey(v.guardian);
  const m = await compile(c.chain, [P.revokeSessionGuardian(guardian, vault, key, c.chain.relayer.publicKey)], { cu: 30_000, priority: s.relayer.priorityMicroLamports });
  const ptx = await c.relay.park({
    kind: "revoke_guardian", userId: u.id, vault: body.vault, message: Buffer.from(m.serialize()).toString("base64"),
    signers: [guardian.toBase58()], estimateLamports: feeEstimate(m, 30_000, s.relayer.priorityMicroLamports), meta: {},
  });
  return { tx: { id: ptx.id, message: ptx.message, signers: ptx.signers } };
}
