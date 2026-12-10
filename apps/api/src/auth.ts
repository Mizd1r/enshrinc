// Login is Privy only (no money moves through it). The access token proves the Privy user;
// the Solana wallet linked in Privy becomes the vault guardian (it can only revoke session
// keys and co-sign leaf reservations) and is where $ENSHRINC is held for tiers.
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { FastifyRequest } from "fastify";
import type { Db } from "./db.ts";
import type { Env } from "./env.ts";
import { ApiError } from "./errors.ts";

export interface User { id: number; did: string; wallet: string | null; wallets: string[]; betaTier: string | null }

export interface Privy {
  verify(token: string): Promise<string>; // -> did
  solanaWallets(did: string): Promise<string[]>;
}

export function privyClient(env: Env): Privy {
  const jwks = createRemoteJWKSet(new URL(`https://auth.privy.io/api/v1/apps/${env.privyAppId}/jwks.json`));
  const basic = Buffer.from(`${env.privyAppId}:${env.privyAppSecret}`).toString("base64");
  return {
    async verify(token) {
      const { payload } = await jwtVerify(token, jwks, { issuer: "privy.io", audience: env.privyAppId });
      if (typeof payload.sub !== "string") throw new Error("no subject");
      return payload.sub;
    },
    async solanaWallets(did) {
      const r = await fetch(`https://auth.privy.io/api/v1/users/${encodeURIComponent(did)}`, {
        headers: { authorization: `Basic ${basic}`, "privy-app-id": env.privyAppId }, signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) throw new Error(`privy users: HTTP ${r.status}`);
      const u: any = await r.json();
      const ws = (u.linked_accounts ?? []).filter((a: any) => a.type === "wallet" && a.chain_type === "solana");
      // embedded (Privy) wallet first: it is always available for co-signing
      ws.sort((a: any, b: any) => Number(b.wallet_client_type === "privy") - Number(a.wallet_client_type === "privy"));
      return ws.map((a: any) => String(a.address));
    },
  };
}

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export class Auth {
  db: Db;
  env: Env;
  privy: Privy | null;
  private walletCache = new Map<string, { at: number; v: string[] }>();
  constructor(db: Db, env: Env, privy: Privy | null) { this.db = db; this.env = env; this.privy = privy; }

  async user(req: FastifyRequest): Promise<User> {
    const h = req.headers.authorization ?? "";
    let did: string;
    let wallets: string[];
    if (this.env.devAuth && h.startsWith("Dev ")) {
      // tests / local only: "Dev <did>:<wallet>"
      const [d, w] = h.slice(4).split(":");
      if (!d || !w || !B58.test(w)) throw new ApiError(401, "unauthorized", "Bad dev token");
      did = `dev:${d}`;
      wallets = [w];
    } else if (h.startsWith("Bearer ") && this.privy) {
      try { did = await this.privy.verify(h.slice(7)); } catch { throw new ApiError(401, "unauthorized", "Invalid or expired login"); }
      wallets = await this.wallets(did);
    } else throw new ApiError(401, "unauthorized", "Login required");

    const { rows } = await this.db.query(
      `INSERT INTO users(privy_did, wallet) VALUES ($1, $2)
       ON CONFLICT (privy_did) DO UPDATE SET last_seen = now(),
         wallet = CASE WHEN users.wallet IS NULL OR NOT (users.wallet = ANY($3::text[])) THEN EXCLUDED.wallet ELSE users.wallet END
       RETURNING id, wallet, beta_tier`,
      [did, wallets[0] ?? null, wallets],
    );
    return { id: Number(rows[0].id), did, wallet: rows[0].wallet, wallets, betaTier: rows[0].beta_tier };
  }

  private async wallets(did: string) {
    const c = this.walletCache.get(did);
    if (c && Date.now() - c.at < 60_000) return c.v;
    const v = await this.privy!.solanaWallets(did);
    this.walletCache.set(did, { at: Date.now(), v });
    return v;
  }
  forget(did: string) { this.walletCache.delete(did); }
}
