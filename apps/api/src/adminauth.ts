// Admin login: one password, stored only as an Argon2id hash (PHC string). Brute force is
// stopped three ways: a per-IP route rate limit, a per-IP lockout after a few failures and a
// global lockout when failures pile up from many IPs (that also raises an alert). Sessions are
// random tokens in an HttpOnly, SameSite=Strict cookie; Redis keeps only their SHA-256.
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { argon2idAsync } from "@noble/hashes/argon2";
import type { Db } from "./db.ts";
import type { KV } from "./kv.ts";

// OWASP minimum for Argon2id: m = 19 MiB, t = 2, p = 1
const PARAMS = { m: 19456, t: 2, p: 1 };

export async function hashPassword(password: string, params = PARAMS): Promise<string> {
  const salt = randomBytes(16);
  const h = await argon2idAsync(password, salt, { ...params, dkLen: 32 });
  return `$argon2id$v=19$m=${params.m},t=${params.t},p=${params.p}$${salt.toString("base64").replace(/=+$/, "")}$${Buffer.from(h).toString("base64").replace(/=+$/, "")}`;
}

const PHC = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;
export const isArgon2Hash = (s: string) => PHC.test(s);

export async function verifyPassword(password: string, phc: string | null): Promise<boolean> {
  const m = phc ? PHC.exec(phc) : null;
  // no hash configured: still spend the same time, then refuse
  const [mem, t, p] = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [PARAMS.m, PARAMS.t, PARAMS.p];
  if (mem > 262144 || t > 10 || p > 4) return false;
  const salt = m ? Buffer.from(m[4], "base64") : randomBytes(16);
  const want = m ? Buffer.from(m[5], "base64") : randomBytes(32);
  const got = Buffer.from(await argon2idAsync(password, salt, { m: mem, t, p, dkLen: want.length }));
  return !!m && got.length === want.length && timingSafeEqual(got, want);
}

export const LIMITS = {
  ipFailures: 5, ipLockSec: 15 * 60, // 5 wrong passwords from one IP -> 15 min lock
  globalFailures: 30, globalWindowSec: 3600, globalLockSec: 15 * 60, // 30 from anywhere in an hour -> 15 min lock for all
  sessionIdleSec: 60 * 60, sessionMaxSec: 12 * 3600,
  minPasswordLength: 12,
};

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export interface AdminSession { createdAt: number; ip: string; preview: string; gen: number }

export type LoginResult = { ok: true; token: string; session: AdminSession } | { ok: false; reason: "wrong" | "locked"; retryInSec?: number; lockedNow?: "ip" | "global" };

export class AdminAuth {
  db: Db;
  kv: KV;
  envHash: string | null;
  constructor(db: Db, kv: KV, envHash: string | null) { this.db = db; this.kv = kv; this.envHash = envHash; }

  /** The panel's own password (after a change) wins over the bootstrap hash from the env. */
  async currentHash(): Promise<string | null> {
    const { rows } = await this.db.query("SELECT password_hash FROM admin_secret WHERE id = 1");
    return rows[0]?.password_hash ?? this.envHash;
  }

  private async gen() { return Number((await this.kv.get("adm:gen")) ?? 0); }

  async lockedFor(ip: string): Promise<number> {
    const now = Date.now();
    const until = Math.max(Number((await this.kv.get(`adm:lock:ip:${ip}`)) ?? 0), Number((await this.kv.get("adm:lock:all")) ?? 0));
    return until > now ? Math.ceil((until - now) / 1000) : 0;
  }

  async login(password: string, ip: string): Promise<LoginResult> {
    const wait = await this.lockedFor(ip);
    if (wait) return { ok: false, reason: "locked", retryInSec: wait };
    const good = typeof password === "string" && password.length <= 256 && (await verifyPassword(password, await this.currentHash()));
    if (!good) {
      const n = await this.kv.incrBy(`adm:fail:ip:${ip}`, 1, LIMITS.ipLockSec);
      const g = await this.kv.incrBy("adm:fail:all", 1, LIMITS.globalWindowSec);
      let lockedNow: "ip" | "global" | undefined;
      if (g >= LIMITS.globalFailures && (await this.kv.setNx("adm:lock:all", String(Date.now() + LIMITS.globalLockSec * 1000), LIMITS.globalLockSec))) {
        await this.kv.del("adm:fail:all");
        lockedNow = "global";
      } else if (n >= LIMITS.ipFailures) {
        await this.kv.set(`adm:lock:ip:${ip}`, String(Date.now() + LIMITS.ipLockSec * 1000), LIMITS.ipLockSec);
        await this.kv.del(`adm:fail:ip:${ip}`);
        lockedNow = "ip";
      }
      return { ok: false, reason: lockedNow ? "locked" : "wrong", lockedNow, retryInSec: lockedNow ? LIMITS.ipLockSec : undefined };
    }
    await this.kv.del(`adm:fail:ip:${ip}`);
    const token = randomBytes(32).toString("base64url");
    const session: AdminSession = { createdAt: Date.now(), ip, preview: randomBytes(24).toString("base64url"), gen: await this.gen() };
    await this.kv.set(`adm:sess:${sha(token)}`, JSON.stringify(session), LIMITS.sessionIdleSec);
    await this.kv.set(`adm:preview:${sha(session.preview)}`, String(session.gen), LIMITS.sessionMaxSec);
    return { ok: true, token, session };
  }

  /** Valid session -> extend the idle timer (never past the absolute maximum). */
  async session(token: string | undefined): Promise<AdminSession | null> {
    if (!token || token.length > 100) return null;
    const k = `adm:sess:${sha(token)}`;
    const raw = await this.kv.get(k);
    if (!raw) return null;
    const s = JSON.parse(raw) as AdminSession;
    const left = Math.floor((s.createdAt + LIMITS.sessionMaxSec * 1000 - Date.now()) / 1000);
    if (left <= 0 || s.gen !== (await this.gen())) { await this.kv.del(k); return null; }
    await this.kv.set(k, raw, Math.min(LIMITS.sessionIdleSec, left));
    return s;
  }

  async logout(token: string | undefined) {
    if (!token || token.length > 100) return;
    const k = `adm:sess:${sha(token)}`;
    const raw = await this.kv.get(k);
    if (raw) await this.kv.del(`adm:preview:${sha((JSON.parse(raw) as AdminSession).preview)}`);
    await this.kv.del(k);
  }

  /** Preview token: lets the app show hidden updates in "admin only" mode. Grants nothing else. */
  async isPreview(token: unknown): Promise<boolean> {
    if (typeof token !== "string" || token.length < 20 || token.length > 100) return false;
    const g = await this.kv.get(`adm:preview:${sha(token)}`);
    return g !== null && Number(g) === (await this.gen()); // a password change ends every preview too
  }

  async changePassword(current: string, next: string): Promise<void> {
    if (!(await verifyPassword(current, await this.currentHash()))) throw new Error("Current password is wrong");
    if (typeof next !== "string" || next.length < LIMITS.minPasswordLength || next.length > 256) throw new Error(`New password: at least ${LIMITS.minPasswordLength} characters`);
    if (next === current) throw new Error("New password is the same as the current one");
    const h = await hashPassword(next);
    await this.kv.incrBy("adm:gen", 1, 10 * 365 * 86400); // every open session ends
    await this.db.query("INSERT INTO admin_secret(id, password_hash) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET password_hash = EXCLUDED.password_hash, updated_at = now()", [h]);
  }
}

export async function audit(db: Db, action: string, detail: unknown, ip: string | null) {
  await db.query("INSERT INTO admin_audit(action, detail, ip) VALUES ($1, $2, $3)", [action, detail === undefined ? null : JSON.stringify(detail), ip]);
}
