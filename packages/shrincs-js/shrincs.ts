// SHRINCS in the browser: thin TypeScript wrapper over shrincs_wasm.wasm (Rust crate
// crates/shrincs-wasm = the same code the Solana program verifies with).
// Keys never leave this module's memory except what the caller stores itself.

export const SHAPE_UNBALANCED = 0;
export const SHAPE_BALANCED = 1;
export const DOMAIN = new TextEncoder().encode("enshrinc:v1");

type Exports = {
  memory: WebAssembly.Memory;
  shr_alloc(n: number): number;
  shr_free(p: number, n: number): void;
  shr_mnemonic_from_entropy(e: number, out: number, cap: number): number;
  shr_seed_from_mnemonic(w: number, len: number, out: number): number;
  shr_keygen(seed: number, shape: number, depth: number, sk: number, pk: number): number;
  shr_cache_build(sk: number): number;
  shr_cache_free(h: number): void;
  shr_sign(m: number, ml: number, c: number, cl: number, sk: number, ctr: bigint, rand: number, cache: number, out: number, cap: number): number;
  shr_verify(m: number, ml: number, s: number, sl: number, c: number, cl: number, pk: number): number;
};

export interface Keypair { sk: Uint8Array; pk: Uint8Array }

export class Shrincs {
  private x: Exports;
  constructor(x: Exports) { this.x = x; }

  private put(b: Uint8Array): number {
    const p = this.x.shr_alloc(b.length);
    new Uint8Array(this.x.memory.buffer, p, b.length).set(b);
    return p;
  }
  private take(p: number, n: number): Uint8Array {
    return new Uint8Array(this.x.memory.buffer, p, n).slice();
  }
  private wipe(p: number, n: number) {
    new Uint8Array(this.x.memory.buffer, p, n).fill(0);
    this.x.shr_free(p, n);
  }

  /** New 24-word mnemonic from crypto.getRandomValues. */
  mnemonicNew(entropy: Uint8Array = crypto.getRandomValues(new Uint8Array(32))): string {
    if (entropy.length !== 32) throw new Error("entropy must be 32 bytes");
    const e = this.put(entropy), out = this.x.shr_alloc(512);
    const n = this.x.shr_mnemonic_from_entropy(e, out, 512);
    const s = new TextDecoder().decode(this.take(out, n));
    this.wipe(e, 32); this.wipe(out, 512);
    return s;
  }

  seedFromMnemonic(words: string): Uint8Array {
    const w = this.put(new TextEncoder().encode(words.normalize("NFKD")));
    const len = new TextEncoder().encode(words.normalize("NFKD")).length;
    const out = this.x.shr_alloc(48);
    const rc = this.x.shr_seed_from_mnemonic(w, len, out);
    const seed = this.take(out, 48);
    this.wipe(w, len); this.wipe(out, 48);
    if (rc !== 0) throw new Error("invalid mnemonic");
    return seed;
  }

  keygen(seed: Uint8Array, shape: number, depth: number): Keypair {
    const s = this.put(seed), sk = this.x.shr_alloc(82), pk = this.x.shr_alloc(48);
    const rc = this.x.shr_keygen(s, shape, depth, sk, pk);
    const r = { sk: this.take(sk, 82), pk: this.take(pk, 48) };
    this.wipe(s, 48); this.wipe(sk, 82); this.wipe(pk, 48);
    if (rc !== 0) throw new Error("invalid FXMSS structure");
    return r;
  }

  /** Cache of the balanced tree: stateful signing in ~ms instead of re-deriving the tree. */
  cacheBuild(sk: Uint8Array): number {
    const p = this.put(sk);
    const h = this.x.shr_cache_build(p);
    this.wipe(p, 82);
    if (h < 0) throw new Error("cache needs a balanced key (depth <= 24)");
    return h;
  }
  cacheFree(h: number) { this.x.shr_cache_free(h); }

  /** ctr = stateful leaf counter, or null for the stateless path. */
  sign(msg: Uint8Array, ctx: Uint8Array, sk: Uint8Array, ctr: number | bigint | null, optRand?: Uint8Array, cache = 0): Uint8Array {
    const m = this.put(msg), c = this.put(ctx), k = this.put(sk);
    const r = optRand ? this.put(optRand) : 0;
    const out = this.x.shr_alloc(5777);
    const n = this.x.shr_sign(m, msg.length, c, ctx.length, k, ctr === null ? -1n : BigInt(ctr), r, cache, out, 5777);
    const sig = n > 0 ? this.take(out, n) : new Uint8Array();
    this.wipe(m, msg.length); this.wipe(c, ctx.length); this.wipe(k, 82); if (r) this.wipe(r, 16); this.wipe(out, 5777);
    if (n <= 0) throw new Error(`sign failed (${n})`);
    return sig;
  }

  verify(msg: Uint8Array, sig: Uint8Array, ctx: Uint8Array, pk: Uint8Array): "stateless" | "stateful" | false {
    const m = this.put(msg), s = this.put(sig), c = this.put(ctx), p = this.put(pk);
    const rc = this.x.shr_verify(m, msg.length, s, sig.length, c, ctx.length, p);
    this.wipe(m, msg.length); this.wipe(s, sig.length); this.wipe(c, ctx.length); this.wipe(p, 48);
    return rc === 1 ? "stateless" : rc === 2 ? "stateful" : false;
  }
}

export async function loadShrincs(wasm: BufferSource | Response | Promise<Response>): Promise<Shrincs> {
  const src = await wasm;
  const { instance } = src instanceof Response
    ? await WebAssembly.instantiateStreaming(src, {})
    : await WebAssembly.instantiate(src as BufferSource, {});
  return new Shrincs(instance.exports as unknown as Exports);
}
