// The SHRINCS secret key at rest: AES-256-GCM under a key derived from the user's password with
// Argon2id. The public key is bound as associated data, so a record cannot be swapped onto
// another wallet. Runs inside the signer worker; nothing here talks to the network.
import { argon2id } from "hash-wasm";

export interface KdfParams { alg: "argon2id"; m: number; t: number; p: number; salt: string }
export interface SealedKey { v: 1; pubkey: string; kdf: KdfParams; iv: string; ct: string }

/** 64 MiB, 3 passes: about a second on a laptop, a few on a phone. */
export const DEFAULT_KDF = { m: 65536, t: 3, p: 1 };
export const MIN_PASSWORD = 8;

export const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
export const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
/** WebCrypto wants ArrayBuffer-backed views (TS 5.9 typing). */
export const bs = (u: Uint8Array) => u as unknown as BufferSource;
export const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export const unhex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
const aad = (pubkey: string) => new TextEncoder().encode(`enshrinc:key:v1:${pubkey}`);

export class WrongPassword extends Error { constructor() { super("Wrong password"); } }

async function aesKey(password: string, kdf: KdfParams): Promise<CryptoKey> {
  const raw = await argon2id({
    password: password.normalize("NFKC"), salt: unb64(kdf.salt), parallelism: kdf.p, iterations: kdf.t, memorySize: kdf.m,
    hashLength: 32, outputType: "binary",
  });
  try { return await crypto.subtle.importKey("raw", bs(raw), "AES-GCM", false, ["encrypt", "decrypt"]); }
  finally { raw.fill(0); }
}

export async function seal(secret: Uint8Array, pubkeyHex: string, password: string, params = DEFAULT_KDF): Promise<SealedKey> {
  if (password.length < MIN_PASSWORD) throw new Error(`Password must be at least ${MIN_PASSWORD} characters`);
  const kdf: KdfParams = { alg: "argon2id", ...params, salt: b64(crypto.getRandomValues(new Uint8Array(16))) };
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await aesKey(password, kdf);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(pubkeyHex) }, key, bs(secret)));
  return { v: 1, pubkey: pubkeyHex, kdf, iv: b64(iv), ct: b64(ct) };
}

export async function open(s: SealedKey, password: string): Promise<Uint8Array> {
  if (s.v !== 1 || s.kdf.alg !== "argon2id") throw new Error("Unknown key format");
  const key = await aesKey(password, s.kdf);
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(s.iv), additionalData: aad(s.pubkey) }, key, unb64(s.ct)));
  } catch { throw new WrongPassword(); }
}
