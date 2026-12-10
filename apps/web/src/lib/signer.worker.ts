// SHRINCS signer worker. Holds the unlocked secret key in its own memory: the page only gets
// the public key and finished signatures. Key derivation and signing (0.3-0.5 s) never block the UI.
/// <reference lib="webworker" />
import { loadShrincs, SHAPE_BALANCED, type Shrincs } from "../../../../packages/shrincs-js/shrincs.ts";
import { seal, open, hex, type SealedKey } from "./keystore.ts";

const DEPTH = 12; // = SDK DEFAULT_DEPTH (BXMSS-12)
const DOMAIN = new TextEncoder().encode("enshrinc:v1");

let shr: Shrincs | null = null;
let sk: Uint8Array | null = null;
let pk: string | null = null;

async function lib() {
  if (!shr) shr = await loadShrincs(fetch(new URL("/shrincs.wasm", self.location.origin)));
  return shr;
}
function wipe() { sk?.fill(0); sk = null; pk = null; }

/** Words → key. Accepts any spacing/case; the WASM checks the BIP-39 checksum. */
async function derive(words: string) {
  const s = await lib();
  const norm = words.trim().toLowerCase().split(/\s+/).join(" ");
  if (norm.split(" ").length !== 24) throw new Error("Enter all 24 words");
  let seed: Uint8Array;
  try { seed = s.seedFromMnemonic(norm); } catch { throw new Error("These words are not a valid recovery phrase (checksum failed). Check spelling and order."); }
  const k = s.keygen(seed, SHAPE_BALANCED, DEPTH);
  seed.fill(0);
  wipe();
  sk = k.sk; pk = hex(k.pk);
  return pk;
}

const ops: Record<string, (a: any) => Promise<unknown>> = {
  async mnemonic() { return (await lib()).mnemonicNew(); },
  derive: (a: { words: string }) => derive(a.words),
  async seal(a: { password: string }) {
    if (!sk || !pk) throw new Error("No key loaded");
    return seal(sk, pk, a.password);
  },
  async unlock(a: { sealed: SealedKey; password: string }) {
    const secret = await open(a.sealed, a.password);
    wipe();
    sk = secret; pk = a.sealed.pubkey;
    return pk;
  },
  async sign(a: { msg: Uint8Array; leaf: string | null }) {
    if (!sk) throw new Error("Wallet is locked");
    return (await lib()).sign(a.msg, DOMAIN, sk, a.leaf === null ? null : BigInt(a.leaf));
  },
  async verify(a: { msg: Uint8Array; sig: Uint8Array; pubkey: string }) {
    const p = Uint8Array.from(a.pubkey.match(/../g)!.map((x) => parseInt(x, 16)));
    return (await lib()).verify(a.msg, a.sig, DOMAIN, p);
  },
  async lock() { wipe(); return true; },
  async status() { return { unlocked: !!sk, pubkey: pk }; },
  async warm() { await lib(); return true; },
};

self.onmessage = async (e: MessageEvent<{ id: number; op: string; args?: unknown }>) => {
  const { id, op, args } = e.data;
  try {
    const f = ops[op];
    if (!f) throw new Error(`unknown op ${op}`);
    const result = await f(args ?? {});
    (self as unknown as Worker).postMessage({ id, ok: true, result });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, ok: false, error: String((err as Error)?.message ?? err), name: (err as Error)?.constructor?.name });
  }
};
