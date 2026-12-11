// Enshrinc SDK: instruction builders, PDAs, account decoders and the signed-message
// format for programs/enshrinc. Mirrors programs/enshrinc/src/state.rs byte for byte.
// Used by the backend (relayer, indexer) and the browser (dashboard, terminal).
// explicit: the browser has no global Buffer (vite aliases "buffer" to the polyfill, Node uses its builtin)
import { Buffer } from "buffer";
import { PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from "@solana/web3.js";
import { sha256 } from "@noble/hashes/sha2";

export const DOMAIN = new TextEncoder().encode("enshrinc:v1");
export const NO_LEAF = 0xffff_ffff_ffff_ffffn;
export const MAX_SIG_LEN = 5777;
export const MAX_FEE_BPS = 100;
export const MAX_MINTS = 8;
export const CHUNK = 900;

export const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const TOKEN_2022_PROGRAM = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
export const WSOL_MINT = new PublicKey("So11111111111111111111111111111111111111112");
export const JUPITER_V6 = new PublicKey("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
export const PUMP_FUN = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
export const PUMP_SWAP = new PublicKey("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");

export const ROUTE = { JUPITER: 1, PUMP_FUN: 2, PUMP_SWAP: 4, ALL: 7 } as const;
export const routeProgram = (r: number) => (r === ROUTE.JUPITER ? JUPITER_V6 : r === ROUTE.PUMP_FUN ? PUMP_FUN : r === ROUTE.PUMP_SWAP ? PUMP_SWAP : null);

export const IX = {
  INIT_CONFIG: 0, SET_CONFIG: 1, CREATE_VAULT: 2, OPEN_SIG_BUFFER: 3, WRITE_SIG_BUFFER: 4, CLOSE_SIG_BUFFER: 5,
  WITHDRAW_SOL: 6, WITHDRAW_SPL: 7, CREATE_SESSION: 8, UPDATE_SESSION: 9, REVOKE_SESSION: 10,
  REVOKE_SESSION_GUARDIAN: 11, SESSION_SWAP: 12,
} as const;
export const CFG_FIELD = { ADMIN: 0, TREASURY: 1, RELAYER: 2, PAUSED: 3 } as const;
export const ACTION = { WITHDRAW_SOL: 1, WITHDRAW_SPL: 2, CREATE_SESSION: 3, UPDATE_SESSION: 4, REVOKE_SESSION: 5 } as const;
export const SIDE = { BUY: 0, SELL: 1 } as const;
export const MODE = { ALLOWLIST: 0, ANY: 1 } as const;
export const SHAPE_BALANCED = 1;
/** Wallet default: BXMSS-12 = 4096 constant-size (725 B) stateful signatures, then stateless. */
export const DEFAULT_DEPTH = 12;

/** Program error codes (ProgramError::Custom) -> human message. */
export const ERRORS: Record<number, string> = {
  1: "Bad instruction", 2: "Bad account", 3: "Missing signature", 4: "Unauthorized", 5: "Trading is paused",
  6: "Bad key structure", 7: "Bad signature length", 8: "Guardian signature required", 9: "Signature slot already used",
  10: "Signature slot out of range", 11: "Signature slot not reserved", 12: "Bad buffer offset", 13: "Buffer mismatch",
  14: "Signed message does not match this action", 15: "Invalid SHRINCS signature", 16: "Insufficient funds",
  17: "Bad mint", 18: "Unsupported token program", 19: "Unsupported signature scheme", 20: "Invalid key rules",
  21: "Session key expired", 22: "Route not allowed by this key", 23: "Token not in this key's list",
  24: "Over the per-trade limit", 25: "Over the daily limit", 26: "Slippage: output below the minimum",
  27: "Fee above cap", 28: "Route touches a protected account", 29: "Router spent more than allowed",
  30: "Token account was tampered with", 31: "Bad PDA", 32: "Math overflow",
  33: "This pump.fun / PumpSwap route is not supported for this token",
};

/** Direct routes: worst-case venue fee the program allows for (state.rs VENUE_FEE_CAP_BPS). */
export const VENUE_FEE_CAP_BPS = 125n;
/**
 * Mirror of state.rs `venue_ideal_out`: the program's reference output for a direct
 * pump.fun / PumpSwap trade from the venue's pre-trade reserves. BUY: lamports in -> tokens,
 * SELL: tokens in -> lamports. Relayers quote with this so quote_out matches the on-chain rule.
 */
export function venueIdealOut(side: number, solRes: bigint, tokRes: bigint, amountIn: bigint): bigint {
  const max1 = (x: bigint) => (x > 0n ? x : 1n);
  if (side === SIDE.BUY) {
    let x = (amountIn * 10_000n) / (10_000n + VENUE_FEE_CAP_BPS) - 2n;
    if (x < 0n) x = 0n;
    return (tokRes * x) / max1(solRes + x);
  }
  const gross = (solRes * amountIn) / max1(tokRes + amountIn);
  const out = (gross * (10_000n - VENUE_FEE_CAP_BPS)) / 10_000n - 2n;
  return out > 0n ? out : 0n;
}

const enc = new TextEncoder();
const SEED = { CONFIG: enc.encode("config"), VAULT: enc.encode("vault"), SIGBUF: enc.encode("sigbuf"), SESSION: enc.encode("session"), WSOL: enc.encode("wsol") };

// ---------- bytes ----------
export const u16 = (n: number) => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, n, true); return b; };
export const u32 = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };
export const u64 = (n: bigint | number) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n), true); return b; };
export const i64 = (n: bigint | number) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigInt64(0, BigInt(n), true); return b; };
export const cat = (...p: Uint8Array[]) => { const o = new Uint8Array(p.reduce((a, x) => a + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
const rdU64 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset).getBigUint64(o, true);
const rdI64 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset).getBigInt64(o, true);
const rdU16 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset).getUint16(o, true);
export const sha = (...p: Uint8Array[]) => sha256(cat(...p));

// ---------- layouts (offsets from state.rs) ----------
export const CONFIG = { LEN: 128, PAUSED: 2, ADMIN: 8, TREASURY: 40, RELAYER: 72 };
export const VAULT = { LEN: 144, SCHEME: 2, SF_SHAPE: 3, SF_DEPTH: 4, NONCE: 8, NEXT_LEAF: 16, ID: 24, PUBKEY: 56, GUARDIAN: 104 };
export const SIGBUF = { HDR: 112 };
export const RULES = { MINTS: 29, MAX_LEN: 29 + 32 * MAX_MINTS };
const S_RULES = 2;
export const SESSION = { RULES: S_RULES, VAULT: S_RULES + RULES.MAX_LEN, get KEY() { return this.VAULT + 32; }, get RENT_PAYER() { return this.KEY + 32; }, get DAY() { return this.RENT_PAYER + 32; }, get SPENT_TODAY() { return this.DAY + 8; }, get VOLUME() { return this.SPENT_TODAY + 8; }, get TRADES() { return this.VOLUME + 8; }, get LEN() { return this.TRADES + 8; } };
export const DISC = { CONFIG: 1, VAULT: 2, SIGBUF: 3, SESSION: 4 };

export interface Rules {
  mode: number; // MODE.ALLOWLIST | MODE.ANY
  routes: number; // ROUTE bitmask
  maxSlippageBps: number;
  perTradeLamports: bigint;
  dailyLamports: bigint;
  expiresAt: bigint; // unix seconds
  mints: PublicKey[];
}

export function encodeRules(r: Rules): Uint8Array {
  if (r.mints.length > MAX_MINTS) throw new Error(`at most ${MAX_MINTS} mints`);
  return cat(Uint8Array.from([r.mode, r.routes]), u16(r.maxSlippageBps), Uint8Array.from([r.mints.length]),
    u64(r.perTradeLamports), u64(r.dailyLamports), i64(r.expiresAt), ...r.mints.map((m) => m.toBytes()));
}
export function decodeRules(d: Uint8Array): Rules {
  const n = d[4];
  return {
    mode: d[0], routes: d[1], maxSlippageBps: rdU16(d, 2), perTradeLamports: rdU64(d, 5), dailyLamports: rdU64(d, 13),
    expiresAt: rdI64(d, 21), mints: Array.from({ length: n }, (_, i) => new PublicKey(d.slice(29 + 32 * i, 61 + 32 * i))),
  };
}

// ---------- client ----------
export class Enshrinc {
  readonly programId: PublicKey;
  constructor(programId: PublicKey) { this.programId = programId; }

  configPda() { return PublicKey.findProgramAddressSync([SEED.CONFIG], this.programId)[0]; }
  static vaultId(pubkey: Uint8Array, guardian: PublicKey, shape = SHAPE_BALANCED, depth = DEFAULT_DEPTH) {
    return sha(enc.encode("enshrinc:vault:v1"), pubkey, guardian.toBytes(), Uint8Array.from([shape, depth]));
  }
  vaultPda(pubkey: Uint8Array, guardian: PublicKey, shape = SHAPE_BALANCED, depth = DEFAULT_DEPTH) {
    return PublicKey.findProgramAddressSync([SEED.VAULT, Enshrinc.vaultId(pubkey, guardian, shape, depth)], this.programId)[0];
  }
  sigbufPda(vault: PublicKey, authority: PublicKey) { return PublicKey.findProgramAddressSync([SEED.SIGBUF, vault.toBytes(), authority.toBytes()], this.programId)[0]; }
  sessionPda(vault: PublicKey, key: PublicKey) { return PublicKey.findProgramAddressSync([SEED.SESSION, vault.toBytes(), key.toBytes()], this.programId)[0]; }
  wsolPda(vault: PublicKey) { return PublicKey.findProgramAddressSync([SEED.WSOL, vault.toBytes()], this.programId); }

  /** The exact bytes a SHRINCS key signs: program_id ‖ vault ‖ action ‖ nonce ‖ params. */
  message(vault: PublicKey, action: number, nonce: bigint, ...params: Uint8Array[]) {
    return cat(this.programId.toBytes(), vault.toBytes(), Uint8Array.from([action]), u64(nonce), ...params);
  }
  static params = {
    withdrawSol: (to: PublicKey, amount: bigint) => cat(to.toBytes(), u64(amount)),
    withdrawSpl: (mint: PublicKey, dest: PublicKey, amount: bigint) => cat(mint.toBytes(), dest.toBytes(), u64(amount)),
    createSession: (key: PublicKey, r: Rules) => cat(key.toBytes(), encodeRules(r)),
    updateSession: (key: PublicKey, r: Rules) => cat(key.toBytes(), encodeRules(r)),
    revokeSession: (key: PublicKey) => key.toBytes(),
  };

  private ix(keys: AccountMeta[], data: Uint8Array) { return new TransactionInstruction({ programId: this.programId, keys, data: Buffer.from(data) }); }
  private static m(pubkey: PublicKey, isSigner: boolean, isWritable: boolean): AccountMeta { return { pubkey, isSigner, isWritable }; }

  initConfig(deployer: PublicKey, admin: PublicKey, treasury: PublicKey, relayer: PublicKey) {
    const M = Enshrinc.m;
    return this.ix([M(deployer, true, true), M(this.configPda(), false, true), M(SystemProgram.programId, false, false)],
      cat(Uint8Array.from([IX.INIT_CONFIG]), admin.toBytes(), treasury.toBytes(), relayer.toBytes()));
  }
  setConfig(admin: PublicKey, field: number, value: PublicKey | boolean) {
    const v = typeof value === "boolean" ? cat(Uint8Array.from([value ? 1 : 0]), new Uint8Array(31)) : value.toBytes();
    return this.ix([Enshrinc.m(admin, true, false), Enshrinc.m(this.configPda(), false, true)], cat(Uint8Array.from([IX.SET_CONFIG, field]), v));
  }
  createVault(payer: PublicKey, pubkey: Uint8Array, guardian: PublicKey, shape = SHAPE_BALANCED, depth = DEFAULT_DEPTH) {
    const M = Enshrinc.m;
    return this.ix([M(payer, true, true), M(this.vaultPda(pubkey, guardian, shape, depth), false, true), M(guardian, false, false),
      M(this.configPda(), false, false), M(SystemProgram.programId, false, false)], cat(Uint8Array.from([IX.CREATE_VAULT]), pubkey, Uint8Array.from([shape, depth])));
  }
  /** `leaf` reserves (burns) a stateful leaf and needs the guardian to sign. */
  openSigBuffer(authority: PublicKey, vault: PublicKey, msgHash: Uint8Array, sigLen: number, leaf: bigint | null, guardian?: PublicKey) {
    const M = Enshrinc.m;
    const keys = [M(authority, true, true), M(vault, false, true), M(this.sigbufPda(vault, authority), false, true), M(SystemProgram.programId, false, false)];
    if (leaf !== null) keys.push(M(guardian!, true, false));
    return this.ix(keys, cat(Uint8Array.from([IX.OPEN_SIG_BUFFER]), msgHash, u32(sigLen), Uint8Array.from([leaf === null ? 0 : 1]), u64(leaf ?? 0n)));
  }
  writeSigBuffer(authority: PublicKey, vault: PublicKey, sig: Uint8Array): TransactionInstruction[] {
    const out: TransactionInstruction[] = [];
    for (let o = 0; o < sig.length; o += CHUNK)
      out.push(this.ix([Enshrinc.m(authority, true, false), Enshrinc.m(this.sigbufPda(vault, authority), false, true)],
        cat(Uint8Array.from([IX.WRITE_SIG_BUFFER]), u32(o), sig.slice(o, o + CHUNK))));
    return out;
  }
  closeSigBuffer(authority: PublicKey, vault: PublicKey) {
    return this.ix([Enshrinc.m(authority, true, true), Enshrinc.m(this.sigbufPda(vault, authority), false, true)], Uint8Array.from([IX.CLOSE_SIG_BUFFER]));
  }
  withdrawSol(authority: PublicKey, vault: PublicKey, to: PublicKey, amount: bigint) {
    const M = Enshrinc.m;
    return this.ix([M(vault, false, true), M(this.sigbufPda(vault, authority), false, true), M(authority, false, true), M(to, false, true)],
      cat(Uint8Array.from([IX.WITHDRAW_SOL]), u64(amount)));
  }
  withdrawSpl(authority: PublicKey, vault: PublicKey, from: PublicKey, mint: PublicKey, dest: PublicKey, amount: bigint, tokenProgram = TOKEN_PROGRAM) {
    const M = Enshrinc.m;
    return this.ix([M(vault, false, true), M(this.sigbufPda(vault, authority), false, true), M(authority, false, true), M(from, false, true),
      M(mint, false, false), M(dest, false, true), M(tokenProgram, false, false)], cat(Uint8Array.from([IX.WITHDRAW_SPL]), u64(amount)));
  }
  createSession(authority: PublicKey, vault: PublicKey, key: PublicKey, r: Rules) {
    const M = Enshrinc.m;
    return this.ix([M(vault, false, true), M(this.sigbufPda(vault, authority), false, true), M(authority, true, true),
      M(this.sessionPda(vault, key), false, true), M(SystemProgram.programId, false, false)], cat(Uint8Array.from([IX.CREATE_SESSION]), key.toBytes(), encodeRules(r)));
  }
  updateSession(authority: PublicKey, vault: PublicKey, key: PublicKey, r: Rules) {
    const M = Enshrinc.m;
    return this.ix([M(vault, false, true), M(this.sigbufPda(vault, authority), false, true), M(authority, false, true), M(this.sessionPda(vault, key), false, true)],
      cat(Uint8Array.from([IX.UPDATE_SESSION]), encodeRules(r)));
  }
  revokeSession(authority: PublicKey, vault: PublicKey, key: PublicKey, rentDest: PublicKey) {
    const M = Enshrinc.m;
    return this.ix([M(vault, false, true), M(this.sigbufPda(vault, authority), false, true), M(authority, false, true),
      M(this.sessionPda(vault, key), false, true), M(rentDest, false, true)], Uint8Array.from([IX.REVOKE_SESSION]));
  }
  revokeSessionGuardian(guardian: PublicKey, vault: PublicKey, key: PublicKey, rentDest: PublicKey) {
    const M = Enshrinc.m;
    return this.ix([M(guardian, true, false), M(vault, false, false), M(this.sessionPda(vault, key), false, true), M(rentDest, false, true)],
      Uint8Array.from([IX.REVOKE_SESSION_GUARDIAN]));
  }
  /**
   * Session swap. `routeKeys`/`routeData` are the router instruction's accounts and data
   * (e.g. Jupiter `swap-instructions` with userPublicKey = vault, source/destination = the
   * vault's temp wSOL PDA and token account). The vault must appear in routeKeys.
   */
  sessionSwap(a: {
    sessionKey: PublicKey; relayer: PublicKey; treasury: PublicKey; vault: PublicKey; vaultToken: PublicKey; mint: PublicKey;
    side: number; route: number; feeBps: number; amountIn: bigint; minOut: bigint; quoteOut: bigint;
    routeKeys: AccountMeta[]; routeData: Uint8Array;
  }) {
    const M = Enshrinc.m;
    const [wsol, wsolBump] = this.wsolPda(a.vault);
    const router = routeProgram(a.route);
    if (!router) throw new Error("bad route");
    const keys = [
      M(a.sessionKey, true, false), M(a.relayer, true, true), M(this.configPda(), false, false), M(a.vault, false, true),
      M(this.sessionPda(a.vault, a.sessionKey), false, true), M(wsol, false, true), M(WSOL_MINT, false, false), M(a.vaultToken, false, true),
      M(a.mint, false, false), M(a.treasury, false, true), M(TOKEN_PROGRAM, false, false), M(SystemProgram.programId, false, false), M(router, false, false),
      // the vault signs inside our CPI, never at the top level
      ...a.routeKeys.map((k) => ({ ...k, isSigner: k.pubkey.equals(a.vault) ? false : k.isSigner })),
    ];
    return this.ix(keys, cat(Uint8Array.from([IX.SESSION_SWAP, a.side, a.route]), u16(a.feeBps), u64(a.amountIn), u64(a.minOut), u64(a.quoteOut),
      Uint8Array.from([wsolBump]), a.routeData));
  }
}

// ---------- decoders ----------
export interface VaultState { scheme: number; shape: number; depth: number; nonce: bigint; nextLeaf: bigint; id: Uint8Array; pubkey: Uint8Array; guardian: PublicKey }
export function decodeVault(d: Uint8Array): VaultState {
  if (d.length < VAULT.LEN || d[0] !== DISC.VAULT) throw new Error("not a vault");
  return { scheme: d[VAULT.SCHEME], shape: d[VAULT.SF_SHAPE], depth: d[VAULT.SF_DEPTH], nonce: rdU64(d, VAULT.NONCE), nextLeaf: rdU64(d, VAULT.NEXT_LEAF),
    id: d.slice(VAULT.ID, VAULT.ID + 32), pubkey: d.slice(VAULT.PUBKEY, VAULT.PUBKEY + 48), guardian: new PublicKey(d.slice(VAULT.GUARDIAN, VAULT.GUARDIAN + 32)) };
}
export interface ConfigState { paused: boolean; admin: PublicKey; treasury: PublicKey; relayer: PublicKey }
export function decodeConfig(d: Uint8Array): ConfigState {
  if (d.length < CONFIG.LEN || d[0] !== DISC.CONFIG) throw new Error("not a config");
  return { paused: d[CONFIG.PAUSED] !== 0, admin: new PublicKey(d.slice(8, 40)), treasury: new PublicKey(d.slice(40, 72)), relayer: new PublicKey(d.slice(72, 104)) };
}
export interface SessionState { rules: Rules; vault: PublicKey; key: PublicKey; rentPayer: PublicKey; day: bigint; spentToday: bigint; volume: bigint; trades: bigint }
export function decodeSession(d: Uint8Array): SessionState {
  if (d.length < SESSION.LEN || d[0] !== DISC.SESSION) throw new Error("not a session");
  const S = SESSION;
  return { rules: decodeRules(d.slice(S.RULES, S.RULES + RULES.MAX_LEN)), vault: new PublicKey(d.slice(S.VAULT, S.VAULT + 32)), key: new PublicKey(d.slice(S.KEY, S.KEY + 32)),
    rentPayer: new PublicKey(d.slice(S.RENT_PAYER, S.RENT_PAYER + 32)), day: rdU64(d, S.DAY), spentToday: rdU64(d, S.SPENT_TODAY), volume: rdU64(d, S.VOLUME), trades: rdU64(d, S.TRADES) };
}
/** Remaining daily allowance of a session key at unix time `now`. */
export function dailyLeft(s: SessionState, now: number) {
  const day = BigInt(Math.floor(now / 86400));
  return s.rules.dailyLamports - (s.day === day ? s.spentToday : 0n);
}
/** Parse `custom program error: 0x..` from logs / error text into a readable reason. */
export function explainError(e: unknown): string {
  const t = String((e as any)?.message ?? e) + " " + ((e as any)?.logs ?? []).join(" ");
  const m = t.match(/custom program error: 0x([0-9a-f]+)/i) ?? t.match(/"Custom":(\d+)/);
  if (!m) return t.split("\n")[0].slice(0, 200);
  const code = m[0].includes("0x") ? parseInt(m[1], 16) : parseInt(m[1], 10);
  return ERRORS[code] ?? `Program error ${code}`;
}

// ---------- associated token accounts ----------
export const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export function ata(owner: PublicKey, mint: PublicKey, tokenProgram = TOKEN_PROGRAM) {
  return PublicKey.findProgramAddressSync([owner.toBytes(), tokenProgram.toBytes(), mint.toBytes()], ATA_PROGRAM)[0];
}
/** CreateIdempotent: no-op if the ATA already exists. */
export function createAtaIdempotent(payer: PublicKey, owner: PublicKey, mint: PublicKey, tokenProgram = TOKEN_PROGRAM) {
  return new TransactionInstruction({
    programId: ATA_PROGRAM, data: Buffer.from([1]),
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true }, { pubkey: ata(owner, mint, tokenProgram), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false }, { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }, { pubkey: tokenProgram, isSigner: false, isWritable: false },
    ],
  });
}

// ---------- SHRINCS actions (one description shared by the browser and the relayer) ----------
/**
 * An owner action authorised by a SHRINCS signature. The browser MUST build the signed bytes
 * itself with `actionMessage` (nonce read from chain), never sign bytes handed to it by a server.
 */
export type OwnerAction =
  | { kind: "withdraw_sol"; to: PublicKey; amount: bigint }
  | { kind: "withdraw_spl"; mint: PublicKey; to: PublicKey; amount: bigint; tokenProgram?: PublicKey }
  | { kind: "create_session"; key: PublicKey; rules: Rules }
  | { kind: "update_session"; key: PublicKey; rules: Rules }
  | { kind: "revoke_session"; key: PublicKey };

export const ACTION_OF: Record<OwnerAction["kind"], number> = {
  withdraw_sol: ACTION.WITHDRAW_SOL, withdraw_spl: ACTION.WITHDRAW_SPL, create_session: ACTION.CREATE_SESSION,
  update_session: ACTION.UPDATE_SESSION, revoke_session: ACTION.REVOKE_SESSION,
};
/** SPL withdrawals go to the recipient's associated token account. */
export function actionParams(a: OwnerAction): Uint8Array {
  switch (a.kind) {
    case "withdraw_sol": return Enshrinc.params.withdrawSol(a.to, a.amount);
    case "withdraw_spl": return Enshrinc.params.withdrawSpl(a.mint, ata(a.to, a.mint, a.tokenProgram ?? TOKEN_PROGRAM), a.amount);
    case "create_session": return Enshrinc.params.createSession(a.key, a.rules);
    case "update_session": return Enshrinc.params.updateSession(a.key, a.rules);
    case "revoke_session": return Enshrinc.params.revokeSession(a.key);
  }
}
export function actionMessage(p: Enshrinc, vault: PublicKey, nonce: bigint, a: OwnerAction) {
  return p.message(vault, ACTION_OF[a.kind], nonce, actionParams(a));
}
/** The program instruction that consumes the uploaded signature (authority = whoever opened the buffer). */
export function actionInstruction(p: Enshrinc, authority: PublicKey, vault: PublicKey, a: OwnerAction, rentDest = authority) {
  switch (a.kind) {
    case "withdraw_sol": return p.withdrawSol(authority, vault, a.to, a.amount);
    case "withdraw_spl": {
      const tp = a.tokenProgram ?? TOKEN_PROGRAM;
      return p.withdrawSpl(authority, vault, ata(vault, a.mint, tp), a.mint, ata(a.to, a.mint, tp), a.amount, tp);
    }
    case "create_session": return p.createSession(authority, vault, a.key, a.rules);
    case "update_session": return p.updateSession(authority, vault, a.key, a.rules);
    case "revoke_session": return p.revokeSession(authority, vault, a.key, rentDest);
  }
}
/** JSON form used by the HTTP API (amounts as decimal strings, keys as base58). */
export function actionFromJson(j: any): OwnerAction {
  const pk = (s: unknown) => new PublicKey(String(s));
  const amt = (s: unknown) => { const v = BigInt(String(s)); if (v <= 0n) throw new Error("amount must be > 0"); return v; };
  switch (j?.kind) {
    case "withdraw_sol": return { kind: j.kind, to: pk(j.to), amount: amt(j.amount) };
    case "withdraw_spl": return { kind: j.kind, mint: pk(j.mint), to: pk(j.to), amount: amt(j.amount), tokenProgram: j.tokenProgram ? pk(j.tokenProgram) : undefined };
    case "create_session": case "update_session": return { kind: j.kind, key: pk(j.key), rules: rulesFromJson(j.rules) };
    case "revoke_session": return { kind: j.kind, key: pk(j.key) };
    default: throw new Error("unknown action kind");
  }
}
export function rulesFromJson(r: any): Rules {
  return {
    mode: r.mode === "any" || r.mode === MODE.ANY ? MODE.ANY : MODE.ALLOWLIST,
    routes: Number(r.routes), maxSlippageBps: Number(r.maxSlippageBps),
    perTradeLamports: BigInt(String(r.perTradeLamports)), dailyLamports: BigInt(String(r.dailyLamports)),
    expiresAt: BigInt(String(r.expiresAt)), mints: (r.mints ?? []).map((m: string) => new PublicKey(m)),
  };
}
export function rulesToJson(r: Rules) {
  return {
    mode: r.mode === MODE.ANY ? "any" : "allowlist", routes: r.routes, maxSlippageBps: r.maxSlippageBps,
    perTradeLamports: r.perTradeLamports.toString(), dailyLamports: r.dailyLamports.toString(),
    expiresAt: Number(r.expiresAt), mints: r.mints.map((m) => m.toBase58()),
  };
}
