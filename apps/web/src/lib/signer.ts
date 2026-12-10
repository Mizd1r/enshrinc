// Page-side handle to the signer worker. The secret key never enters the page's memory.
import type { SealedKey } from "./keystore.ts";

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };
let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, Pending>();

function w() {
  if (!worker) {
    worker = new Worker(new URL("./signer.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      e.data.ok ? p.resolve(e.data.result) : p.reject(new Error(e.data.error));
    };
  }
  return worker;
}
function call<T>(op: string, args?: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    w().postMessage({ id, op, args });
  });
}

const AUTO_LOCK_MS = 15 * 60_000;
let lockTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<(unlocked: boolean) => void>();
function touch() {
  clearTimeout(lockTimer);
  lockTimer = setTimeout(() => void signer.lock(), AUTO_LOCK_MS);
}
const emit = (u: boolean) => listeners.forEach((f) => f(u));

export const signer = {
  warm: () => call<boolean>("warm"),
  newMnemonic: () => call<string>("mnemonic"),
  /** Loads the key from 24 words into the worker; returns the public key (hex). */
  async fromWords(words: string) { const pk = await call<string>("derive", { words }); touch(); emit(true); return pk; },
  seal: (password: string) => call<SealedKey>("seal", { password }),
  async unlock(sealed: SealedKey, password: string) { const pk = await call<string>("unlock", { sealed, password }); touch(); emit(true); return pk; },
  async sign(msg: Uint8Array, leaf: bigint | null) { touch(); return call<Uint8Array>("sign", { msg, leaf: leaf === null ? null : leaf.toString() }); },
  verify: (msg: Uint8Array, sig: Uint8Array, pubkey: string) => call<false | "stateful" | "stateless">("verify", { msg, sig, pubkey }),
  async lock() { clearTimeout(lockTimer); await call("lock"); emit(false); },
  status: () => call<{ unlocked: boolean; pubkey: string | null }>("status"),
  onChange(f: (unlocked: boolean) => void) { listeners.add(f); return () => listeners.delete(f); },
};
