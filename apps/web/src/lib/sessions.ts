// Session keys: ed25519 keypairs made in the browser. They hold 0 SOL and can only trade inside
// the vault under the rules the SHRINCS key signed. Stored encrypted with a device key that
// cannot be exported from the browser (WebCrypto, non-extractable).
import { ed25519 } from "@noble/curves/ed25519";
import bs58 from "bs58";
import { store, type SessionRecord } from "./store.ts";
import { b64, unb64, bs } from "./keystore.ts";

async function deviceKey(): Promise<CryptoKey> {
  let k = await store.meta<CryptoKey>("deviceKey");
  if (!k) {
    k = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    await store.setMeta("deviceKey", k);
  }
  return k;
}
const aad = (pub: string) => new TextEncoder().encode(`enshrinc:session:v1:${pub}`);

export interface SessionKey { pubkey: string; sign(msg: Uint8Array): Uint8Array }

async function save(vault: string, seed: Uint8Array, label: string): Promise<string> {
  const pub = bs58.encode(ed25519.getPublicKey(seed));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(pub) }, await deviceKey(), bs(seed)));
  await store.putSession({ pubkey: pub, vault, iv: b64(iv), ct: b64(ct), label, createdAt: Date.now() });
  return pub;
}
async function seedOf(r: SessionRecord): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(r.iv), additionalData: aad(r.pubkey) }, await deviceKey(), unb64(r.ct)));
}

export const sessionKeys = {
  /** New key, saved locally before it is registered on chain (so a crash never loses it). */
  async create(vault: string, label: string) { return save(vault, ed25519.utils.randomPrivateKey(), label); },
  /** Import a key exported from another device (base58 64-byte secret, as wallets export it). */
  async import(vault: string, secret: string, label = "Imported") {
    let raw: Uint8Array;
    try { raw = bs58.decode(secret.trim()); } catch { throw new Error("Not a base58 key"); }
    if (raw.length !== 64 && raw.length !== 32) throw new Error("A session key is 64 bytes (base58)");
    const seed = raw.slice(0, 32);
    if (raw.length === 64 && bs58.encode(ed25519.getPublicKey(seed)) !== bs58.encode(raw.slice(32))) throw new Error("Key is corrupted");
    return save(vault, seed, label);
  },
  list: (vault: string) => store.sessions(vault),
  async get(pubkey: string, vault: string): Promise<SessionKey | null> {
    const r = (await store.sessions(vault)).find((s) => s.pubkey === pubkey);
    if (!r) return null;
    const seed = await seedOf(r);
    return { pubkey, sign: (msg) => ed25519.sign(msg, seed) };
  },
  /** base58 of seed‖pubkey (64 bytes): the format Phantom/Solflare/solana-keygen use. */
  async export(pubkey: string, vault: string) {
    const r = (await store.sessions(vault)).find((s) => s.pubkey === pubkey);
    if (!r) throw new Error("This key is not on this device");
    const seed = await seedOf(r);
    const out = new Uint8Array(64); out.set(seed); out.set(bs58.decode(pubkey), 32);
    seed.fill(0);
    return bs58.encode(out);
  },
  forget: (pubkey: string) => store.deleteSession(pubkey),
};
