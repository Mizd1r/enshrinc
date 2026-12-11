// Unit tests for the browser-side security logic: key sealing, transaction checks before
// signing, amount math. `npm test -w @enshrinc/web`
import { describe, it, expect } from "vitest";
import { Keypair, PublicKey, TransactionMessage, TransactionInstruction, ComputeBudgetProgram, SystemProgram } from "@solana/web3.js";
import { Enshrinc, ROUTE, sha, createAtaIdempotent, WSOL_MINT, PUMP_FUN, PUMP_SWAP } from "../../../packages/enshrinc-sdk/src/index.ts";
import { seal, open, WrongPassword, b64 } from "../src/lib/keystore.ts";
import { checkLeafReservation, checkGuardianRevoke, checkSwap, checkStealthSet, TxCheckError } from "../src/lib/txcheck.ts";
import { unsignedTx } from "../src/lib/actions.ts";
import { toBase, fromBase, isAddress } from "../src/lib/format.ts";

const FAST = { m: 1024, t: 1, p: 1 };
const P = new Enshrinc(new PublicKey("HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT"));
const relayer = Keypair.generate().publicKey, guardian = Keypair.generate().publicKey, vault = Keypair.generate().publicKey;
const msgB64 = (ixs: any[], payer = relayer) => b64(new TransactionMessage({ payerKey: payer, recentBlockhash: "11111111111111111111111111111111", instructions: ixs }).compileToV0Message().serialize());
const cb = ComputeBudgetProgram.setComputeUnitLimit({ units: 60_000 });

describe("keystore (Argon2id + AES-GCM)", () => {
  const sk = crypto.getRandomValues(new Uint8Array(82));
  it("round-trips with the right password", async () => {
    const s = await seal(sk, "ab".repeat(48), "correct horse", FAST);
    expect(s.kdf.alg).toBe("argon2id");
    expect(await open(s, "correct horse")).toEqual(sk);
  });
  it("rejects a wrong password", async () => {
    const s = await seal(sk, "ab".repeat(48), "correct horse", FAST);
    await expect(open(s, "wrong horse!")).rejects.toBeInstanceOf(WrongPassword);
  });
  it("binds the public key (record cannot be moved to another wallet)", async () => {
    const s = await seal(sk, "ab".repeat(48), "correct horse", FAST);
    await expect(open({ ...s, pubkey: "cd".repeat(48) }, "correct horse")).rejects.toBeInstanceOf(WrongPassword);
  });
  it("refuses short passwords and never stores the secret in clear", async () => {
    await expect(seal(sk, "ab".repeat(48), "short", FAST)).rejects.toThrow(/at least/);
    const s = await seal(sk, "ab".repeat(48), "correct horse", FAST);
    expect(JSON.stringify(s)).not.toContain(b64(sk));
  });
});

describe("leaf reservation check (Privy co-sign)", () => {
  const message = new Uint8Array([1, 2, 3]);
  const good = () => msgB64([cb, P.openSigBuffer(relayer, vault, sha(message), 725, 7n, guardian)]);
  const o = { relayer: relayer.toBase58(), guardian: guardian.toBase58(), programId: P.programId.toBase58(), message, leaf: 7n };
  it("accepts the exact reservation", () => { expect(checkLeafReservation(good(), o).length).toBeGreaterThan(0); });
  it("rejects a reservation for another message", () => { expect(() => checkLeafReservation(good(), { ...o, message: new Uint8Array([9]) })).toThrow(TxCheckError); });
  it("rejects another slot", () => { expect(() => checkLeafReservation(good(), { ...o, leaf: 8n })).toThrow(/slot/); });
  it("rejects when the guardian pays the fee", () => {
    expect(() => checkLeafReservation(msgB64([P.openSigBuffer(relayer, vault, sha(message), 725, 7n, guardian)], guardian), o)).toThrow(/relayer/);
  });
  it("rejects an extra SOL transfer out of the guardian", () => {
    const t = msgB64([P.openSigBuffer(relayer, vault, sha(message), 725, 7n, guardian), SystemProgram.transfer({ fromPubkey: guardian, toPubkey: relayer, lamports: 1 })]);
    expect(() => checkLeafReservation(t, o)).toThrow(TxCheckError);
  });
  it("allows the recipient ATA creation paid by the relayer", () => {
    const t = msgB64([cb, createAtaIdempotent(relayer, Keypair.generate().publicKey, WSOL_MINT), P.openSigBuffer(relayer, vault, sha(message), 725, 7n, guardian)]);
    expect(() => checkLeafReservation(t, o)).not.toThrow();
  });
  it("rejects an ATA creation paid by the guardian (guardian writable)", () => {
    const t = msgB64([createAtaIdempotent(guardian, Keypair.generate().publicKey, WSOL_MINT), P.openSigBuffer(relayer, vault, sha(message), 725, 7n, guardian)]);
    expect(() => checkLeafReservation(t, o)).toThrow(/writable/);
  });
});

describe("guardian revoke check", () => {
  const key = Keypair.generate().publicKey;
  const o = { relayer: relayer.toBase58(), guardian: guardian.toBase58(), programId: P.programId.toBase58() };
  it("accepts a single revoke", () => { expect(() => checkGuardianRevoke(msgB64([cb, P.revokeSessionGuardian(guardian, vault, key, relayer)]), o)).not.toThrow(); });
  it("rejects anything else bundled", () => {
    expect(() => checkGuardianRevoke(msgB64([P.revokeSessionGuardian(guardian, vault, key, relayer), P.revokeSessionGuardian(guardian, vault, Keypair.generate().publicKey, relayer)]), o)).toThrow(/single/);
  });
});

describe("session swap check", () => {
  const sk = Keypair.generate().publicKey, mint = Keypair.generate().publicKey, treasury = Keypair.generate().publicKey;
  const swap = (o: Partial<{ side: number; amountIn: bigint; minOut: bigint; feeBps: number }> = {}, pre: TransactionInstruction[] = []) => msgB64([cb, ...pre, P.sessionSwap({
    sessionKey: sk, relayer, treasury, vault, vaultToken: Keypair.generate().publicKey, mint, side: o.side ?? 0, route: ROUTE.JUPITER, feeBps: o.feeBps ?? 100,
    amountIn: o.amountIn ?? 100_000_000n, minOut: o.minOut ?? 990n, quoteOut: 1000n, routeKeys: [{ pubkey: vault, isSigner: false, isWritable: true }], routeData: new Uint8Array([1]),
  })]);
  const o = { relayer: relayer.toBase58(), sessionKey: sk.toBase58(), programId: P.programId.toBase58(), side: "buy" as const, amount: 100_000_000n, minOut: 990n, maxFeeBps: 100 };
  it("accepts the quoted swap", () => { expect(() => checkSwap(swap(), o)).not.toThrow(); });
  it("rejects a different amount", () => { expect(() => checkSwap(swap({ amountIn: 200_000_000n }), o)).toThrow(/amount/); });
  it("rejects a lower minimum output", () => { expect(() => checkSwap(swap({ minOut: 1n }), o)).toThrow(/minimum/); });
  it("rejects the other side", () => { expect(() => checkSwap(swap({ side: 1 }), o)).toThrow(/side/); });
  it("rejects a fee above the tier", () => { expect(() => checkSwap(swap({ feeBps: 100 }), { ...o, maxFeeBps: 50 })).toThrow(/fee/); });
  const pumpIx = (prog: PublicKey, data: number[]) => new TransactionInstruction({ programId: prog, data: Buffer.from(data), keys: [{ pubkey: relayer, isSigner: true, isWritable: true }, { pubkey: vault, isSigner: false, isWritable: false }] });
  const withPre = (pre: TransactionInstruction) => swap({}, [pre]);
  it("accepts the relayer's pump volume-accumulator init before a direct swap", () => {
    for (const prog of [PUMP_FUN, PUMP_SWAP]) expect(() => checkSwap(withPre(pumpIx(prog, [94, 6, 202, 115, 255, 96, 232, 183])), o)).not.toThrow();
  });
  it("rejects any other pump instruction (e.g. a direct buy)", () => {
    expect(() => checkSwap(withPre(pumpIx(PUMP_SWAP, [102, 6, 61, 18, 1, 218, 235, 234, 1, 0, 0, 0, 0, 0, 0, 0])), o)).toThrow(/PumpSwap instruction/);
    expect(() => checkSwap(withPre(pumpIx(PUMP_FUN, [1, 2, 3, 4, 5, 6, 7, 8])), o)).toThrow(/pump.fun instruction/);
  });
});

describe("Jito tip in a swap (relayer pays)", () => {
  const sk = Keypair.generate().publicKey, mint = Keypair.generate().publicKey, treasury = Keypair.generate().publicKey;
  const TIP = new PublicKey("96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5");
  const swapWith = (extra: TransactionInstruction[]) => msgB64([cb, P.sessionSwap({
    sessionKey: sk, relayer, treasury, vault, vaultToken: Keypair.generate().publicKey, mint, side: 0, route: ROUTE.JUPITER, feeBps: 100,
    amountIn: 100_000_000n, minOut: 990n, quoteOut: 1000n, routeKeys: [{ pubkey: vault, isSigner: false, isWritable: true }], routeData: new Uint8Array([1]),
  }), ...extra]);
  const o = { relayer: relayer.toBase58(), sessionKey: sk.toBase58(), programId: P.programId.toBase58(), side: "buy" as const, amount: 100_000_000n, minOut: 990n, maxFeeBps: 100 };
  const tip = (from: PublicKey, to: PublicKey, lamports: number) => SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports });
  it("accepts one small tip from the relayer to a Jito tip account", () => { expect(() => checkSwap(swapWith([tip(relayer, TIP, 50_000)]), o)).not.toThrow(); });
  it("rejects a tip to any other account", () => { expect(() => checkSwap(swapWith([tip(relayer, Keypair.generate().publicKey, 50_000)]), o)).toThrow(/System/); });
  it("rejects a large tip", () => { expect(() => checkSwap(swapWith([tip(relayer, TIP, 50_000_000)]), o)).toThrow(/System/); });
  it("rejects two tips", () => { expect(() => checkSwap(swapWith([tip(relayer, TIP, 1000), tip(relayer, TIP, 1000)]), o)).toThrow(/System/); });
  it("rejects System transfers from anyone but the relayer", () => { expect(() => checkSwap(swapWith([tip(vault, TIP, 1000)]), o)).toThrow(); });
});

describe("helpers", () => {
  it("unsignedTx lays out signature slots for a v0 message", () => {
    const m = Uint8Array.from(atob(msgB64([P.revokeSessionGuardian(guardian, vault, Keypair.generate().publicKey, relayer)])), (c) => c.charCodeAt(0));
    const t = unsignedTx(m);
    expect(t[0]).toBe(2);
    expect(t.length).toBe(1 + 128 + m.length);
  });
  it("decimal amounts <-> base units without floats", () => {
    expect(toBase("1.5", 9)).toBe(1_500_000_000n);
    expect(toBase("0.000000001", 9)).toBe(1n);
    expect(() => toBase("1.0000000001", 9)).toThrow();
    expect(() => toBase("1e3", 9)).toThrow();
    expect(fromBase(1_500_000_000n, 9)).toBe("1.5");
    expect(fromBase(1n, 9, 4)).toBe("<0.0001");
    expect(fromBase(12345678901234567890n, 6)).toBe("12,345,678,901,234.56789");
  });
  it("address validation", () => {
    expect(isAddress(Keypair.generate().publicKey.toBase58())).toBe(true);
    expect(isAddress("notanaddress")).toBe(false);
    expect(isAddress("1".repeat(44))).toBe(false);
  });
});

// ---------------- Lend your bag ----------------
import { checkMandateClose } from "../src/lib/txcheck.ts";
import { termsOf, DEFAULT_TERMS } from "../src/lib/lend.ts";

describe("mandate trade check", () => {
  const sk = Keypair.generate().publicKey, mint = Keypair.generate().publicKey, treasury = Keypair.generate().publicKey;
  const md = P.mandatePda(vault, sk);
  const swap = (holder: PublicKey, mandate = true) => msgB64([cb, P.sessionSwap({
    sessionKey: sk, relayer, treasury, vault: holder, vaultToken: Keypair.generate().publicKey, mint, side: 0, route: ROUTE.JUPITER, feeBps: 100,
    amountIn: 100n, minOut: 1n, quoteOut: 1n, routeKeys: [{ pubkey: holder, isSigner: false, isWritable: true }], routeData: new Uint8Array([1]), mandate,
  })]);
  const o = { relayer: relayer.toBase58(), sessionKey: sk.toBase58(), programId: P.programId.toBase58(), side: "buy" as const, amount: 100n, minOut: 1n, maxFeeBps: 100, mandate: md.toBase58() };
  it("accepts a trade of this mandate (mandate is account 3 and 4)", () => { expect(() => checkSwap(swap(md), o)).not.toThrow(); });
  it("rejects a trade of another mandate", () => { expect(() => checkSwap(swap(P.mandatePda(vault, Keypair.generate().publicKey)), o)).toThrow(/not for your mandate/); });
  it("rejects the key trading the owner's vault instead", () => { expect(() => checkSwap(swap(vault, false), o)).toThrow(/not for your mandate/); });
});

describe("mandate close check (owner's Privy wallet)", () => {
  const md = P.mandatePda(vault, Keypair.generate().publicKey), payout = Keypair.generate().publicKey;
  const o = { relayer: relayer.toBase58(), guardian: guardian.toBase58(), programId: P.programId.toBase58(), mandate: md.toBase58(), vault: vault.toBase58() };
  it("accepts one close of this mandate", () => { expect(() => checkMandateClose(msgB64([cb, P.mandateClose(guardian, vault, md, payout)]), o)).not.toThrow(); });
  it("rejects closing another mandate", () => { expect(() => checkMandateClose(msgB64([P.mandateClose(guardian, vault, Keypair.generate().publicKey, payout)]), o)).toThrow(/different mandate/); });
  it("rejects anything bundled with it", () => { expect(() => checkMandateClose(msgB64([P.mandateClose(guardian, vault, md, payout), P.revokeSessionGuardian(guardian, vault, Keypair.generate().publicKey, relayer)]), o)).toThrow(/single/); });
  it("rejects the guardian paying the fee", () => { expect(() => checkMandateClose(msgB64([P.mandateClose(guardian, vault, md, payout)], guardian), o)).toThrow(/relayer/); });
});

describe("mandate terms form", () => {
  const t = { ...DEFAULT_TERMS, amountSol: "0.5" };
  it("fills limits from the amount and builds rules", () => {
    const r = termsOf(t, 1_000_000_000n);
    expect(r.err).toBeNull();
    expect(r.amount).toBe(500_000_000n);
    expect(r.shareBps).toBe(2000);
    expect(r.rules!.perTradeLamports).toBe("500000000");
    expect(r.rules!.expiresAt).toBeGreaterThan(Date.now() / 1000 + 29 * 86400);
  });
  it("refuses a share over 50%, more than the wallet, no routes", () => {
    expect(termsOf({ ...t, sharePct: "51" }, null).err).toMatch(/share/);
    expect(termsOf(t, 100n).err).toMatch(/wallet/);
    expect(termsOf({ ...t, routes: 0 }, null).err).toMatch(/route/);
  });
});

describe("Stealth switch check", () => {
  const o = { relayer: relayer.toBase58(), guardian: guardian.toBase58(), programId: P.programId.toBase58(), vault: vault.toBase58(), on: true };
  it("accepts the asked switch for this wallet", () => { expect(() => checkStealthSet(msgB64([cb, P.stealthSet(guardian, vault, true)]), o)).not.toThrow(); });
  it("rejects the opposite state, another wallet, or anything bundled", () => {
    expect(() => checkStealthSet(msgB64([P.stealthSet(guardian, vault, false)]), o)).toThrow(/single Stealth switch/);
    expect(() => checkStealthSet(msgB64([P.stealthSet(guardian, Keypair.generate().publicKey, true)]), o)).toThrow(/another wallet/);
    expect(() => checkStealthSet(msgB64([P.stealthSet(guardian, vault, true), P.revokeSessionGuardian(guardian, vault, Keypair.generate().publicKey, relayer)]), o)).toThrow(/single Stealth switch/);
  });
});

describe("quantum exposure scanner", async () => {
  const { shareText, usd } = await import("../src/lib/scan.ts");
  const { scanPath } = await import("../src/lib/router.ts");
  const A = "HSuSvbmU1YwhAi425n625s4dtKdvKCEgaNaoNKGspsVN";
  const base = { address: A, kind: "wallet", onCurve: true, usd: 10, sol: 1, firstSeen: 1, daysPublic: 512, txCount: 3, txCountCapped: false, sampled: 3, signedInSample: 2, signed: 2, signedExact: true, score: 61, level: "high", factors: [], scannedAt: 1, headline: "" } as const;
  it("parses /scan and /scan/<address>, ignores the rest", () => {
    const at = (p: string) => { (globalThis as any).location = { pathname: p }; return scanPath(); };
    expect(at("/scan")).toBe("");
    expect(at("/scan/")).toBe("");
    expect(at(`/scan/${A}`)).toBe(A);
    expect(at("/scan/0OIl")).toBe(null);
    expect(at("/scanner")).toBe(null);
    expect(at("/")).toBe(null);
  });
  it("share text states numbers, no dates or threats", () => {
    const t = shareText({ ...base });
    expect(t).toContain("512 days");
    expect(t).toContain("61/100");
    expect(t).not.toMatch(/20\d\d|hack|steal|drain/i);
    expect(shareText({ ...base, onCurve: false, kind: "enshrinc_vault", score: 0, level: "none" })).toContain("no ed25519 private key");
  });
  it("formats value", () => {
    expect(usd(null)).toBe("n/a");
    expect(usd(0.2)).toBe("<$1");
    expect(usd(1234.5)).toBe("$1,234.50");
    expect(usd(48_213.7)).toBe("$48,214");
  });
});
