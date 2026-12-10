// Small key-value surface over Redis: TTL'd blobs, counters, locks. The in-memory
// implementation is for tests and single-process dev only.
import { Redis } from "ioredis";

export interface KV {
  get(k: string): Promise<string | null>;
  set(k: string, v: string, ttlSec?: number): Promise<void>;
  /** Set only if absent; returns true when this call took it. */
  setNx(k: string, v: string, ttlSec: number): Promise<boolean>;
  del(k: string): Promise<void>;
  /** Atomic add; the TTL is applied when the key is created. Returns the new value. */
  incrBy(k: string, by: number, ttlSec: number): Promise<number>;
  close(): Promise<void>;
}

export function redisKV(url: string): KV {
  const r = new Redis(url, { maxRetriesPerRequest: 2, lazyConnect: false, keyPrefix: "enshrinc:" });
  return {
    get: (k) => r.get(k),
    set: async (k, v, ttl) => { if (ttl) await r.set(k, v, "EX", ttl); else await r.set(k, v); },
    setNx: async (k, v, ttl) => (await r.set(k, v, "EX", ttl, "NX")) === "OK",
    del: async (k) => { await r.del(k); },
    incrBy: async (k, by, ttl) => {
      const [[, n]] = (await r.multi().incrby(k, by).expire(k, ttl, "NX").exec()) as [[unknown, number]];
      return Number(n);
    },
    close: async () => { r.disconnect(); },
  };
}

export function memoryKV(): KV {
  const m = new Map<string, { v: string; exp: number }>();
  const live = (k: string) => { const x = m.get(k); if (x && x.exp && x.exp < Date.now()) { m.delete(k); return undefined; } return x; };
  return {
    get: async (k) => live(k)?.v ?? null,
    set: async (k, v, ttl) => { m.set(k, { v, exp: ttl ? Date.now() + ttl * 1000 : 0 }); },
    setNx: async (k, v, ttl) => { if (live(k)) return false; m.set(k, { v, exp: Date.now() + ttl * 1000 }); return true; },
    del: async (k) => { m.delete(k); },
    incrBy: async (k, by, ttl) => {
      const x = live(k);
      const n = Number(x?.v ?? 0) + by;
      m.set(k, { v: String(n), exp: x?.exp ?? Date.now() + ttl * 1000 });
      return n;
    },
    close: async () => {},
  };
}

export const kvJson = {
  get: async <T>(kv: KV, k: string): Promise<T | null> => { const s = await kv.get(k); return s ? (JSON.parse(s) as T) : null; },
  set: (kv: KV, k: string, v: unknown, ttl?: number) => kv.set(k, JSON.stringify(v), ttl),
};
