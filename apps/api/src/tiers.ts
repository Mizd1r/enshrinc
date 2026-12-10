// Tiers by $ENSHRINC held on the user's Privy wallet, valued at the current price (no
// averaging). No CA configured = beta: tier chosen by the admin (default for everyone).
import { PublicKey } from "@solana/web3.js";
import type { Ctx } from "./ctx.ts";
import type { User } from "./auth.ts";
import { tierForUsd, type Tier } from "./settings.ts";
import { kvJson } from "./kv.ts";

export interface TierStatus {
  tier: Tier;
  beta: boolean;
  holdings: { amount: string; decimals: number; usd: number } | null;
  priceUsd: number | null;
  next: { tier: Tier; usdMissing: number } | null;
}

/** Sum of all token accounts of `owner` for `mint` (the mint filter covers both token programs). */
export async function tokenBalance(c: Ctx, owner: string, mint: string): Promise<{ amount: bigint; decimals: number }> {
  let amount = 0n, decimals = 0;
  const r = await c.chain.conn.getParsedTokenAccountsByOwner(new PublicKey(owner), { mint: new PublicKey(mint) }, "confirmed");
  for (const a of r.value) {
    const t = a.account.data.parsed?.info?.tokenAmount;
    if (t) { amount += BigInt(t.amount); decimals = t.decimals; }
  }
  return { amount, decimals };
}

export async function userTier(c: Ctx, u: User, fresh = false): Promise<TierStatus> {
  const s = await c.settings.get();
  const byId = (id: string | null) => s.tiers.find((t) => t.id === id);
  if (!s.token.ca) {
    const tier = byId(u.betaTier) ?? byId(s.beta.defaultTier) ?? s.tiers[0];
    return { tier, beta: true, holdings: null, priceUsd: null, next: null };
  }
  const key = `tier:${u.id}:${s.token.ca}:${u.wallet}`;
  type Cached = { amount: string; decimals: number; price: number | null };
  let h = fresh ? null : await kvJson.get<Cached>(c.kv, key);
  if (!h) {
    const [bal, prices] = await Promise.all([
      u.wallet ? tokenBalance(c, u.wallet, s.token.ca) : Promise.resolve({ amount: 0n, decimals: 0 }),
      c.market.prices([s.token.ca]).catch(() => new Map<string, number>()),
    ]);
    h = { amount: bal.amount.toString(), decimals: bal.decimals, price: prices.get(s.token.ca) ?? null };
    await kvJson.set(c.kv, key, h, 30);
  }
  const usd = h.price === null ? 0 : (Number(h.amount) / 10 ** h.decimals) * h.price;
  const tier = tierForUsd(s.tiers, usd);
  const higher = [...s.tiers].sort((a, b) => a.minUsd - b.minUsd).find((t) => t.minUsd > tier.minUsd);
  return {
    tier, beta: false, holdings: { amount: h.amount, decimals: h.decimals, usd }, priceUsd: h.price,
    next: higher ? { tier: higher, usdMissing: Math.max(0, higher.minUsd - usd) } : null,
  };
}
