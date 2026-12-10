//! WASM exports for the browser: 24 words -> SHRINCS key, signing, verification.
//!
//! Raw C ABI (no wasm-bindgen) so the build needs only `rustup target add
//! wasm32-unknown-unknown`. JS side: `packages/shrincs-js/shrincs.ts`.
//!
//! Seed derivation (Enshrinc v1, documented in docs/shrincs-notes.md):
//!   entropy(32 B) -> BIP-39 mnemonic (24 English words)
//!   bip39_seed = PBKDF2-HMAC-SHA512(mnemonic, "mnemonic", 2048)            (standard BIP-39, empty passphrase)
//!   shrincs_seed(48) = HMAC-SHA256(K, bip39_seed ‖ 0x01) ‖ HMAC-SHA256(K, bip39_seed ‖ 0x02)[..16],
//!   K = "enshrinc:shrincs-seed:v1"
use shrincs_verify::{
    hash::sha256v,
    params::*,
    sign::{self, BxmssCache},
    verify, SigKind,
};
use std::alloc::{alloc as sys_alloc, dealloc as sys_dealloc, Layout};
use std::cell::RefCell;

pub const SEED_KEY: &[u8] = b"enshrinc:shrincs-seed:v1";

fn hmac_sha256(key: &[u8], parts: &[&[u8]]) -> [u8; 32] {
    let mut k = [0u8; 64];
    k[..key.len()].copy_from_slice(key);
    let ipad: Vec<u8> = k.iter().map(|b| b ^ 0x36).collect();
    let opad: Vec<u8> = k.iter().map(|b| b ^ 0x5c).collect();
    let mut v: Vec<&[u8]> = vec![&ipad];
    v.extend_from_slice(parts);
    let inner = sha256v(&v);
    sha256v(&[&opad, &inner])
}

/// 24 words -> 48-byte SHRINCS keygen seed. Errors on bad checksum / word count.
pub fn seed_from_mnemonic(words: &str) -> Result<[u8; 48], bip39::Error> {
    let m = bip39::Mnemonic::parse_normalized(words.trim())?;
    if m.word_count() != 24 {
        return Err(bip39::Error::BadWordCount(m.word_count()));
    }
    let s = m.to_seed_normalized("");
    let a = hmac_sha256(SEED_KEY, &[&s, &[1]]);
    let b = hmac_sha256(SEED_KEY, &[&s, &[2]]);
    let mut out = [0u8; 48];
    out[..32].copy_from_slice(&a);
    out[32..].copy_from_slice(&b[..16]);
    Ok(out)
}

pub fn mnemonic_from_entropy(entropy: &[u8; 32]) -> String {
    bip39::Mnemonic::from_entropy(entropy).expect("32 bytes").to_string()
}

// ---------------- raw exports ----------------

unsafe fn slice<'a>(p: *const u8, n: usize) -> &'a [u8] {
    if n == 0 { &[] } else { std::slice::from_raw_parts(p, n) }
}
unsafe fn slice_mut<'a>(p: *mut u8, n: usize) -> &'a mut [u8] {
    std::slice::from_raw_parts_mut(p, n)
}

#[no_mangle]
pub extern "C" fn shr_alloc(n: usize) -> *mut u8 {
    unsafe { sys_alloc(Layout::from_size_align(n.max(1), 8).unwrap()) }
}
#[no_mangle]
pub unsafe extern "C" fn shr_free(p: *mut u8, n: usize) {
    sys_dealloc(p, Layout::from_size_align(n.max(1), 8).unwrap())
}

/// entropy(32) -> mnemonic UTF-8 into out (cap >= 256). Returns length.
#[no_mangle]
pub unsafe extern "C" fn shr_mnemonic_from_entropy(entropy: *const u8, out: *mut u8, cap: usize) -> i32 {
    let e: [u8; 32] = slice(entropy, 32).try_into().unwrap();
    let s = mnemonic_from_entropy(&e);
    if s.len() > cap { return -1; }
    slice_mut(out, s.len()).copy_from_slice(s.as_bytes());
    s.len() as i32
}

/// mnemonic -> 48-byte seed. 0 ok, -1 invalid mnemonic.
#[no_mangle]
pub unsafe extern "C" fn shr_seed_from_mnemonic(words: *const u8, len: usize, out48: *mut u8) -> i32 {
    let Ok(w) = std::str::from_utf8(slice(words, len)) else { return -1 };
    match seed_from_mnemonic(w) {
        Ok(s) => { slice_mut(out48, 48).copy_from_slice(&s); 0 }
        Err(_) => -1,
    }
}

/// seed(48), structure -> seckey(82) ‖ pubkey(48). 0 ok, -1 bad structure.
#[no_mangle]
pub unsafe extern "C" fn shr_keygen(seed: *const u8, shape: u8, depth: u8, out_sk: *mut u8, out_pk: *mut u8) -> i32 {
    let s: [u8; 48] = slice(seed, 48).try_into().unwrap();
    match sign::keygen(&s, shape, depth) {
        Ok((sk, pk)) => {
            slice_mut(out_sk, 82).copy_from_slice(&sk);
            slice_mut(out_pk, 48).copy_from_slice(&pk);
            0
        }
        Err(_) => -1,
    }
}

thread_local! {
    static CACHES: RefCell<Vec<Option<BxmssCache>>> = const { RefCell::new(Vec::new()) };
}

/// Build the BXMSS node cache (makes stateful signing ~instant). Returns handle >= 1 or -1.
#[no_mangle]
pub unsafe extern "C" fn shr_cache_build(sk: *const u8) -> i32 {
    let k: [u8; 82] = slice(sk, 82).try_into().unwrap();
    match sign::bxmss_build_cache(&k) {
        Ok(c) => CACHES.with(|v| { let mut v = v.borrow_mut(); v.push(Some(c)); v.len() as i32 }),
        Err(_) => -1,
    }
}
#[no_mangle]
pub extern "C" fn shr_cache_free(h: i32) {
    CACHES.with(|v| if let Some(e) = v.borrow_mut().get_mut((h - 1) as usize) { *e = None; });
}

/// Sign. `ctr < 0` = stateless. `opt_rand` may be null. `cache` 0 = none.
/// Writes into out (cap >= 5777). Returns signature length or negative error.
#[no_mangle]
pub unsafe extern "C" fn shr_sign(
    msg: *const u8, msg_len: usize, ctx: *const u8, ctx_len: usize, sk: *const u8,
    ctr: i64, opt_rand: *const u8, cache: i32, out: *mut u8, cap: usize,
) -> i32 {
    let k: [u8; 82] = slice(sk, 82).try_into().unwrap();
    let rand: Option<[u8; 16]> = if opt_rand.is_null() { None } else { Some(slice(opt_rand, 16).try_into().unwrap()) };
    let ctr = if ctr < 0 { None } else { Some(ctr as u64) };
    let res = CACHES.with(|v| {
        let v = v.borrow();
        let c = if cache > 0 { v.get((cache - 1) as usize).and_then(|e| e.as_ref()) } else { None };
        sign::sign_with_cache(slice(msg, msg_len), slice(ctx, ctx_len), &k, ctr, rand.as_ref(), c)
    });
    match res {
        Ok(sig) if sig.len() <= cap => { slice_mut(out, sig.len()).copy_from_slice(&sig); sig.len() as i32 }
        Ok(_) => -3,
        Err(_) => -2,
    }
}

/// Verify. Returns 1 stateless-valid, 2 stateful-valid, 0 invalid.
#[no_mangle]
pub unsafe extern "C" fn shr_verify(msg: *const u8, msg_len: usize, sig: *const u8, sig_len: usize, ctx: *const u8, ctx_len: usize, pk: *const u8) -> i32 {
    match verify(slice(msg, msg_len), slice(sig, sig_len), slice(ctx, ctx_len), slice(pk, 48)) {
        Ok(SigKind::Stateless) => 1,
        Ok(SigKind::Stateful { .. }) => 2,
        Err(_) => 0,
    }
}

#[no_mangle]
pub extern "C" fn shr_sl_sig_size() -> u32 { SHRINCS_SL_SIGNATURE_SIZE as u32 }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mnemonic_roundtrip_and_known_seed() {
        let w = mnemonic_from_entropy(&[0u8; 32]);
        assert_eq!(w.split(' ').count(), 24);
        assert!(w.starts_with("abandon abandon"));
        let s1 = seed_from_mnemonic(&w).unwrap();
        let s2 = seed_from_mnemonic(&format!("  {w} ")).unwrap();
        assert_eq!(s1, s2);
        let mut bad = w.clone();
        bad.push_str("x");
        assert!(seed_from_mnemonic(&bad).is_err());
        println!("seed(abandon*23 art) = {}", s1.iter().map(|b| format!("{b:02x}")).collect::<String>());
    }
}
