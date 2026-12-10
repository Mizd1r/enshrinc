// Local storage (IndexedDB): the sealed SHRINCS key per wallet, session keys (encrypted with a
// non-extractable device key), and the highest stateful signature slot this device has signed.
import type { SealedKey } from "./keystore.ts";

export interface KeyRecord { pubkey: string; vault: string; sealed: SealedKey; createdAt: number }
export interface SessionRecord { pubkey: string; vault: string; iv: string; ct: string; label: string; createdAt: number }

const DB = "enshrinc";
let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  if (!dbp) dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore("keys", { keyPath: "pubkey" });
      d.createObjectStore("sessions", { keyPath: "pubkey" });
      d.createObjectStore("meta");
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}
const req = <T>(r: IDBRequest<T>) => new Promise<T>((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function tx(store: string, mode: IDBTransactionMode) { return (await db()).transaction(store, mode).objectStore(store); }

export const store = {
  async keys(): Promise<KeyRecord[]> { return req((await tx("keys", "readonly")).getAll()); },
  async keyForVault(vault: string): Promise<KeyRecord | undefined> { return (await store.keys()).find((k) => k.vault === vault); },
  async putKey(k: KeyRecord) { await req((await tx("keys", "readwrite")).put(k)); },
  async deleteKey(pubkey: string) { await req((await tx("keys", "readwrite")).delete(pubkey)); },

  async sessions(vault: string): Promise<SessionRecord[]> { return (await req((await tx("sessions", "readonly")).getAll() as IDBRequest<SessionRecord[]>)).filter((s) => s.vault === vault); },
  async putSession(s: SessionRecord) { await req((await tx("sessions", "readwrite")).put(s)); },
  async deleteSession(pubkey: string) { await req((await tx("sessions", "readwrite")).delete(pubkey)); },

  async meta<T>(k: string): Promise<T | undefined> { return req((await tx("meta", "readonly")).get(k)); },
  async setMeta(k: string, v: unknown) { await req((await tx("meta", "readwrite")).put(v, k)); },

  /** Highest stateful leaf this device has ever signed for a vault (-1 = none). */
  async maxLeaf(vault: string): Promise<bigint> { const v = await store.meta<string>(`leaf:${vault}`); return v === undefined ? -1n : BigInt(v); },
  async markLeaf(vault: string, leaf: bigint) {
    if (leaf > (await store.maxLeaf(vault))) await store.setMeta(`leaf:${vault}`, leaf.toString());
  },
};
