// Direct pump.fun bonding-curve and PumpSwap routes for session_swap.
//
// The program reads the curve / pool reserves in the same instruction and rejects a fill
// worse than constant product from those reserves (worst-case venue fee, then the key's max
// slippage). We quote with the same formula (venueIdealOut), so quote_out is what the
// program will hold the venue to.
//
// Curve (v3 trades, SOL-paired coins): a buy pays native SOL from a system-owned signer, so
// the trader is the temp PDA ["wsol", vault] (left as a plain system account by the program);
// a sell is signed by the vault and the curve credits the vault directly.
// PumpSwap (v2 trades, canonical SOL pools): trader = vault, SOL leg = temp wSOL account.
// Both venues keep a per-user volume accumulator that the trade would create at the trader's
// expense; the relayer creates it once instead (the vault/PDA can't pay rent inside pump).
import { PublicKey, SystemProgram, TransactionInstruction, type AccountMeta, type Connection } from "@solana/web3.js";
import {
  ata, cat, u64, venueIdealOut, PUMP_FUN, PUMP_SWAP, ROUTE, SIDE, TOKEN_PROGRAM, WSOL_MINT,
} from "../../../packages/enshrinc-sdk/src/index.ts";
import { minOutFor, type Route, type RouteBuilder, type RouteRequest } from "./router.ts";

const FEE_PROGRAM = new PublicKey("pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ");
const b = (s: string) => Buffer.from(s);
const pda = (seeds: (Buffer | Uint8Array)[], prog: PublicKey) => PublicKey.findProgramAddressSync(seeds, prog)[0];

export const DISC = {
  BUY_EXACT_QUOTE_IN_V3: [225, 247, 80, 30, 213, 179, 132, 136],
  SELL_V3: [28, 146, 222, 119, 38, 196, 105, 213],
  AMM_BUY_EXACT_QUOTE_IN_V2: [194, 171, 28, 70, 104, 77, 91, 47],
  AMM_SELL_V2: [93, 246, 130, 60, 231, 233, 64, 178],
  INIT_USER_VOLUME_ACCUMULATOR: [94, 6, 202, 115, 255, 96, 232, 183],
  CURVE: [23, 183, 248, 55, 96, 216, 172, 96],
  POOL: [241, 154, 109, 4, 17, 177, 109, 188],
};
/** BondingCurve offsets; accounts shorter than LEN would be grown (rent paid by the trader). */
export const CURVE = { VT: 8, VQ: 16, RT: 24, COMPLETE: 48, CASHBACK: 82, QUOTE_MINT: 83, LEN: 206 };
/** Pool offsets; LEN = current layout (older pools get a rent top-up from the trader). */
export const POOL = { BASE_MINT: 43, QUOTE_MINT: 75, POOL_BASE: 139, POOL_QUOTE: 171, CASHBACK: 244, VQ: 245, LEN: 287 };
/** 8 buyback fee recipients in pump `Global` / PumpSwap `GlobalConfig`. */
const GLOBAL_BUYBACK = 741, AMM_CONFIG_BUYBACK = 643;
const UVA_LEN = 137;

const rdU64 = (d: Uint8Array, o: number) => Buffer.from(d.buffer, d.byteOffset, d.length).readBigUInt64LE(o);
const rdI128 = (d: Uint8Array, o: number) => {
  const x = Buffer.from(d.buffer, d.byteOffset, d.length);
  return (x.readBigInt64LE(o + 8) << 64n) + x.readBigUInt64LE(o);
};
const eq = (d: Uint8Array, o: number, v: number[]) => v.every((x, i) => d[o + i] === x);
const isZero = (d: Uint8Array, o: number, n: number) => d.subarray(o, o + n).every((x) => x === 0);

export type Venue =
  | { kind: "curve"; curve: PublicKey; solRes: bigint; tokRes: bigint; realTok: bigint }
  | { kind: "pool"; pool: PublicKey; base: PublicKey; quote: PublicKey; solRes: bigint; tokRes: bigint };

export const pumpPdas = {
  curve: (mint: PublicKey) => pda([b("bonding-curve"), mint.toBuffer()], PUMP_FUN),
  canonicalPool: (mint: PublicKey) => {
    const auth = pda([b("pool-authority"), mint.toBuffer()], PUMP_FUN);
    return pda([b("pool"), Buffer.alloc(2), auth.toBuffer(), mint.toBuffer(), WSOL_MINT.toBuffer()], PUMP_SWAP);
  },
  uva: (prog: PublicKey, user: PublicKey) => pda([b("user_volume_accumulator"), user.toBuffer()], prog),
  eventAuthority: (prog: PublicKey) => pda([b("__event_authority")], prog),
  feeConfig: (prog: PublicKey) => pda([b("fee_config"), prog.toBuffer()], FEE_PROGRAM),
  global: pda([b("global")], PUMP_FUN),
  ammGlobalConfig: pda([b("global_config")], PUMP_SWAP),
};

/** Where `mint` trades against SOL on pump right now (null: not supported -> use Jupiter). */
export async function findVenue(conn: Connection, mint: PublicKey): Promise<Venue | null> {
  const curve = pumpPdas.curve(mint), pool = pumpPdas.canonicalPool(mint);
  const [c, p] = await conn.getMultipleAccountsInfo([curve, pool], "confirmed");
  if (c && c.owner.equals(PUMP_FUN) && c.data.length >= CURVE.LEN && eq(c.data, 0, DISC.CURVE) && c.data[CURVE.COMPLETE] === 0) {
    const q = c.data.subarray(CURVE.QUOTE_MINT, CURVE.QUOTE_MINT + 32);
    const solPaired = isZero(c.data, CURVE.QUOTE_MINT, 32) || WSOL_MINT.equals(new PublicKey(q));
    // cashback coins can't use v3 trades
    if (!solPaired || c.data[CURVE.CASHBACK] === 1) return null;
    return { kind: "curve", curve, solRes: rdU64(c.data, CURVE.VQ), tokRes: rdU64(c.data, CURVE.VT), realTok: rdU64(c.data, CURVE.RT) };
  }
  if (!p || !p.owner.equals(PUMP_SWAP) || p.data.length < POOL.LEN || !eq(p.data, 0, DISC.POOL) || p.data[POOL.CASHBACK] === 1) return null;
  if (!mint.equals(new PublicKey(p.data.subarray(POOL.BASE_MINT, POOL.BASE_MINT + 32)))) return null;
  if (!WSOL_MINT.equals(new PublicKey(p.data.subarray(POOL.QUOTE_MINT, POOL.QUOTE_MINT + 32)))) return null;
  const base = new PublicKey(p.data.subarray(POOL.POOL_BASE, POOL.POOL_BASE + 32));
  const quote = new PublicKey(p.data.subarray(POOL.POOL_QUOTE, POOL.POOL_QUOTE + 32));
  const [bi, qi] = await conn.getMultipleAccountsInfo([base, quote], "confirmed");
  if (!bi || !qi) return null;
  const solRes = rdU64(qi.data, 64) + rdI128(p.data, POOL.VQ);
  if (solRes <= 0n) return null;
  return { kind: "pool", pool, base, quote, solRes, tokRes: rdU64(bi.data, 64) };
}

const meta = (pubkey: PublicKey, isWritable = false): AccountMeta => ({ pubkey, isSigner: false, isWritable });

/** Spot-price impact in % (fees excluded), for the max-impact setting. */
function impactPct(side: number, solRes: bigint, tokRes: bigint, amountIn: bigint, out: bigint) {
  const fee = 1 - 125 / 10_125;
  const spot = side === SIDE.BUY ? (Number(amountIn) * fee * Number(tokRes)) / Number(solRes) : ((Number(amountIn) * Number(solRes)) / Number(tokRes)) * (1 - 0.0125);
  return spot > 0 ? Math.max(0, (1 - Number(out) / spot) * 100) : 100;
}

export interface DirectRoute extends Route {
  /** Instructions the relayer adds before session_swap (volume accumulator inits). */
  pre: TransactionInstruction[];
  /** Rent the relayer pays for `pre`. */
  preLamports: number;
}

export function pumpRouter(conn: Connection, relayer: PublicKey) {
  const cfgCache = new Map<string, { at: number; v: Uint8Array }>();
  async function cfg(addr: PublicKey) {
    const k = addr.toBase58(), hit = cfgCache.get(k);
    if (hit && Date.now() - hit.at < 600_000) return hit.v;
    const a = await conn.getAccountInfo(addr, "confirmed");
    if (!a) throw new Error(`pump config ${k} missing`);
    cfgCache.set(k, { at: Date.now(), v: a.data });
    return a.data;
  }
  const pick = (d: Uint8Array, off: number) => {
    const i = Math.floor(Math.random() * 8);
    return new PublicKey(d.subarray(off + 32 * i, off + 32 * i + 32));
  };
  async function uvaInit(prog: PublicKey, user: PublicKey, rent: number) {
    const uva = pumpPdas.uva(prog, user);
    if (await conn.getAccountInfo(uva, "confirmed")) return { uva, ixs: [] as TransactionInstruction[], lamports: 0 };
    const ix = new TransactionInstruction({
      programId: prog, data: Buffer.from(DISC.INIT_USER_VOLUME_ACCUMULATOR),
      keys: [{ pubkey: relayer, isSigner: true, isWritable: true }, meta(user), meta(uva, true), meta(SystemProgram.programId), meta(pumpPdas.eventAuthority(prog)), meta(prog)],
    });
    return { uva, ixs: [ix], lamports: rent };
  }

  return {
    findVenue: (mint: PublicKey) => findVenue(conn, mint),
    /** Direct route if `mint` is on a supported pump venue and the route is allowed, else null. */
    async build(r: RouteRequest, v: Venue | null = null): Promise<DirectRoute | null> {
      v ??= await findVenue(conn, r.mint);
      if (!v) return null;
      const route = v.kind === "curve" ? ROUTE.PUMP_FUN : ROUTE.PUMP_SWAP;
      if (!(r.routes & route)) return null;
      const side = r.side === "buy" ? SIDE.BUY : SIDE.SELL;
      const quoteOut = venueIdealOut(side, v.solRes, v.tokRes, r.amountIn);
      if (quoteOut <= 0n) return null;
      const minOut = minOutFor(quoteOut, r.slippageBps);
      const rent = await conn.getMinimumBalanceForRentExemption(UVA_LEN);
      const data = (d: number[]) => Buffer.from(cat(Uint8Array.from(d), u64(r.amountIn), u64(minOut)));
      const impact = impactPct(side, v.solRes, v.tokRes, r.amountIn, quoteOut);

      if (v.kind === "curve") {
        // a buy past the curve's real tokens spills into the synthetic migration (other price)
        if (side === SIDE.BUY && quoteOut >= v.realTok) return null;
        const user = side === SIDE.BUY ? r.wsolPda : r.vault;
        const u = await uvaInit(PUMP_FUN, user, rent);
        const g = await cfg(pumpPdas.global);
        const routeKeys = [
          meta(pumpPdas.global), meta(r.mint), meta(WSOL_MINT), meta(r.tokenProgram), meta(TOKEN_PROGRAM),
          meta(v.curve, true), meta(ata(v.curve, r.mint, r.tokenProgram), true), meta(ata(v.curve, WSOL_MINT), true),
          meta(user, true), meta(r.vaultToken, true), meta(ata(user, WSOL_MINT), true), meta(u.uva, true),
          meta(pumpPdas.feeConfig(PUMP_FUN)), meta(pick(g, GLOBAL_BUYBACK), true), meta(SystemProgram.programId),
          meta(pumpPdas.eventAuthority(PUMP_FUN)), meta(PUMP_FUN),
        ];
        return {
          route, routeKeys, routeData: data(side === SIDE.BUY ? DISC.BUY_EXACT_QUOTE_IN_V3 : DISC.SELL_V3), luts: [],
          quoteOut, priceImpactPct: impact, labels: ["pump.fun"], cu: 250_000, pre: u.ixs, preLamports: u.lamports,
        };
      }
      const u = await uvaInit(PUMP_SWAP, r.vault, rent);
      const gc = await cfg(pumpPdas.ammGlobalConfig);
      const routeKeys = [
        meta(v.pool, true), meta(r.vault, true), meta(pumpPdas.ammGlobalConfig), meta(r.mint), meta(WSOL_MINT),
        meta(r.vaultToken, true), meta(r.wsolPda, true), meta(v.base, true), meta(v.quote, true),
        meta(r.tokenProgram), meta(TOKEN_PROGRAM), meta(SystemProgram.programId), meta(u.uva, true),
        meta(pumpPdas.feeConfig(PUMP_SWAP)), meta(ata(pick(gc, AMM_CONFIG_BUYBACK), WSOL_MINT), true),
        meta(pumpPdas.eventAuthority(PUMP_SWAP)), meta(PUMP_SWAP),
      ];
      return {
        route, routeKeys, routeData: data(side === SIDE.BUY ? DISC.AMM_BUY_EXACT_QUOTE_IN_V2 : DISC.AMM_SELL_V2), luts: [],
        quoteOut, priceImpactPct: impact, labels: ["PumpSwap"], cu: 250_000, pre: u.ixs, preLamports: u.lamports,
      };
    },
  };
}

/**
 * Route selection: a direct pump route when the token is on the curve / a canonical
 * PumpSwap pool and the key + admin allow it (stronger on-chain price check, cheaper);
 * otherwise Jupiter.
 */
export function routerChain(direct: ReturnType<typeof pumpRouter>, jupiter: RouteBuilder): RouteBuilder {
  return {
    async build(r) {
      if (r.routes & (ROUTE.PUMP_FUN | ROUTE.PUMP_SWAP)) {
        const d = await direct.build(r);
        if (d) return d;
      }
      if (r.routes & ROUTE.JUPITER) return jupiter.build(r);
      throw new NoAllowedRoute();
    },
  };
}

export class NoAllowedRoute extends Error {
  constructor() {
    super("This token is not on a pump.fun route the key allows");
  }
}

/**
 * Prices for fresh pump.fun coins: Jupiter Price v3 has no `usdPrice` for a coin for a while
 * after launch. For mints Jupiter didn't price, take the spot price from the bonding curve /
 * canonical PumpSwap pool reserves (virtual reserves, fees excluded) × the SOL price.
 * Cached 20 s (misses 60 s); at most PRICE_FALLBACK_MAX lookups per call to bound RPC load.
 */
const PRICE_FALLBACK_MAX = 8;
export function withPumpPrices<M extends { prices(mints: string[]): Promise<Map<string, number>> }>(
  inner: M, conn: Connection, kv: { get(k: string): Promise<string | null>; set(k: string, v: string, ttl?: number): Promise<void> },
): M {
  const decimals = new Map<string, number>();
  async function spotSol(mint: string): Promise<number | null> {
    const key = new PublicKey(mint);
    const v = await findVenue(conn, key);
    if (!v || v.tokRes <= 0n) return null;
    let dec = decimals.get(mint);
    if (dec === undefined) {
      const m = await conn.getAccountInfo(key, "confirmed");
      if (!m || m.data.length < 45) return null;
      dec = m.data[44];
      decimals.set(mint, dec);
    }
    return (Number(v.solRes) / 1e9) / (Number(v.tokRes) / 10 ** dec);
  }
  const prices = async (mints: string[]) => {
    const uniq = [...new Set(mints)];
    const sol = WSOL_MINT.toBase58();
    const want = uniq.includes(sol) ? uniq : [...uniq, sol];
    const out = await inner.prices(want).catch(() => new Map<string, number>());
    const solUsd = out.get(sol);
    if (!uniq.includes(sol)) out.delete(sol);
    if (!solUsd) return out;
    let n = 0;
    for (const m of uniq) {
      if (out.has(m) || m === sol) continue;
      const ck = `pumpprice:${m}`;
      const c = await kv.get(ck);
      if (c !== null) { if (c !== "") out.set(m, Number(c) * solUsd); continue; }
      if (n++ >= PRICE_FALLBACK_MAX) continue;
      let p: number | null = null;
      try { p = await spotSol(m); } catch { p = null; }
      const ok = p !== null && Number.isFinite(p) && p > 0;
      await kv.set(ck, ok ? String(p) : "", ok ? 20 : 60);
      if (ok) out.set(m, p! * solUsd);
    }
    return out;
  };
  return { ...inner, prices };
}
