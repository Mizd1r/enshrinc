//! SHRINCS key generation and signing (client side; needs `alloc`).
//!
//! Straight port of the reference algorithms. Deterministic except for the optional
//! `opt_rand` of the stateless path. Not constant-time-hardened beyond what the
//! reference provides; it runs only in the user's browser / in tests.

use alloc::vec::Vec;

use crate::hash::{adrs, base_2b, sha256v, Th};
use crate::params::*;
use crate::verify::{fors_pubkey_from_sig, wots_tw_indexes, xmss_pubkey_from_sig};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SignError {
    InvalidFxmssStructure,
    WotsCGrindExhausted,
    ContextTooLong,
}

struct Keys<'a> {
    th: Th,
    sk_seed: &'a [u8; 16],
}

impl Keys<'_> {
    #[inline]
    fn prf(&self, a: &[u8; 22]) -> [u8; 16] {
        self.th.t(a, self.sk_seed, &[])
    }
}

fn hmac_sha256(key: &[u8], parts: &[&[u8]]) -> [u8; 32] {
    debug_assert!(key.len() <= 64);
    let mut k = [0u8; 64];
    k[..key.len()].copy_from_slice(key);
    let mut ipad = [0u8; 64];
    let mut opad = [0u8; 64];
    for i in 0..64 {
        ipad[i] = k[i] ^ 0x36;
        opad[i] = k[i] ^ 0x5c;
    }
    let mut v: Vec<&[u8]> = Vec::with_capacity(parts.len() + 1);
    v.push(&ipad);
    v.extend_from_slice(parts);
    let inner = sha256v(&v);
    sha256v(&[&opad, &inner])
}

fn check_structure(shape: u8, depth: u8) -> Result<(), SignError> {
    if shape != FXMSS_SHAPE_UNBALANCED && shape != FXMSS_SHAPE_BALANCED {
        return Err(SignError::InvalidFxmssStructure);
    }
    if depth == 0 || (shape == FXMSS_SHAPE_BALANCED && depth > BXMSS_MAX_DEPTH) {
        return Err(SignError::InvalidFxmssStructure);
    }
    Ok(())
}

// ---------- WOTS-TW / XMSS (stateless) ----------

fn wots_tw_pubkey_gen(k: &Keys, layer: u8, tree: u64, kp: u32) -> [u8; 16] {
    let mut tips = [0u8; WOTS_TW_CHAINS_SIZE];
    for i in 0..WOTS_TW_CHAIN_COUNT as u32 {
        let mut node = k.prf(&adrs(layer, tree, SL_WOTS_TW_PRF, kp, i, 0));
        for j in 0..15 {
            node = k.th.t(&adrs(layer, tree, SL_WOTS_TW_HASH, kp, i, j), &node, &[]);
        }
        tips[i as usize * N..(i as usize + 1) * N].copy_from_slice(&node);
    }
    k.th.t(&adrs(layer, tree, SL_WOTS_TW_PK, kp, 0, 0), &tips, &[])
}

fn wots_tw_sign(k: &Keys, msg: &[u8; 16], layer: u8, tree: u64, kp: u32, out: &mut Vec<u8>) {
    let idx = wots_tw_indexes(msg);
    for i in 0..WOTS_TW_CHAIN_COUNT {
        let mut node = k.prf(&adrs(layer, tree, SL_WOTS_TW_PRF, kp, i as u32, 0));
        for j in 0..idx[i] {
            node = k.th.t(&adrs(layer, tree, SL_WOTS_TW_HASH, kp, i as u32, j), &node, &[]);
        }
        out.extend_from_slice(&node);
    }
}

fn xmss_node(k: &Keys, idx: u32, h: u32, layer: u8, tree: u64) -> [u8; 16] {
    if h == 0 {
        return wots_tw_pubkey_gen(k, layer, tree, idx);
    }
    let l = xmss_node(k, idx << 1, h - 1, layer, tree);
    let r = xmss_node(k, (idx << 1) + 1, h - 1, layer, tree);
    k.th.t(&adrs(layer, tree, SL_XMSS_TREE, 0, h, idx), &l, &r)
}

fn xmss_sign(k: &Keys, msg: &[u8; 16], kp: u32, layer: u8, tree: u64, out: &mut Vec<u8>) {
    wots_tw_sign(k, msg, layer, tree, kp, out);
    for j in 0..SPHX_XMSS_HEIGHT as u32 {
        out.extend_from_slice(&xmss_node(k, (kp >> j) ^ 1, j, layer, tree));
    }
}

// ---------- FORS ----------

fn fors_node(k: &Keys, idx: u32, h: u32, tree: u64, kp: u32) -> [u8; 16] {
    if h == 0 {
        let sk = k.prf(&adrs(0, tree, SL_FORS_PRF, kp, 0, idx));
        return k.th.t(&adrs(0, tree, SL_FORS_TREE, kp, 0, idx), &sk, &[]);
    }
    let l = fors_node(k, idx << 1, h - 1, tree, kp);
    let r = fors_node(k, (idx << 1) + 1, h - 1, tree, kp);
    k.th.t(&adrs(0, tree, SL_FORS_TREE, kp, h, idx), &l, &r)
}

fn fors_sign(k: &Keys, digest: &[u8], tree: u64, kp: u32, out: &mut Vec<u8>) {
    let set: [u32; SPHX_FORS_COUNT] = base_2b(digest, SPHX_FORS_HEIGHT as u32);
    for i in 0..SPHX_FORS_COUNT {
        let ti = (i as u32) * (1 << SPHX_FORS_HEIGHT) + set[i];
        out.extend_from_slice(&k.prf(&adrs(0, tree, SL_FORS_PRF, kp, 0, ti)));
        for j in 0..SPHX_FORS_HEIGHT as u32 {
            out.extend_from_slice(&fors_node(k, (ti >> j) ^ 1, j, tree, kp));
        }
    }
}

// ---------- WOTS+C / FXMSS (stateful) ----------

fn wots_c_pubkey_gen(k: &Keys, h: u8, idx: u64, shape: u8, depth: u8) -> [u8; 16] {
    let w1 = ((shape as u32) << 24) | ((depth as u32) << 16);
    let mut tips = [0u8; WOTS_C_CHAINS_SIZE];
    for i in 0..WOTS_C_CHAIN_COUNT as u32 {
        let mut node = k.prf(&adrs(h, idx, SF_WOTS_C_PRF, w1, i, 0));
        for j in 0..15 {
            node = k.th.t(&adrs(h, idx, SF_WOTS_C_HASH, 0, i, j), &node, &[]);
        }
        tips[i as usize * N..(i as usize + 1) * N].copy_from_slice(&node);
    }
    k.th.t(&adrs(h, idx, SF_WOTS_C_PK, 0, 0, 0), &tips, &[])
}

/// FXMSS node at `(idx, h)`; `h = FXMSS_HEIGHT - node_depth`.
fn fxmss_node(k: &Keys, idx: u64, h: u8, shape: u8, depth: u8) -> [u8; 16] {
    let node_depth = FXMSS_HEIGHT - h;
    if node_depth == depth || (shape == FXMSS_SHAPE_UNBALANCED && idx == 1) {
        return wots_c_pubkey_gen(k, h, idx, shape, depth);
    }
    let l = fxmss_node(k, idx << 1, h - 1, shape, depth);
    let r = fxmss_node(k, (idx << 1) + 1, h - 1, shape, depth);
    k.th.t(&adrs(h, idx, SF_FXMSS_TREE, 0, 0, 0), &l, &r)
}

/// Optional cache for balanced trees: all nodes, level by level. With it a stateful
/// signature costs ~one WOTS+C chain set instead of regenerating the whole tree.
pub struct BxmssCache {
    pub depth: u8,
    /// levels[0] = leaves (2^depth nodes), levels[depth] = [root]
    pub levels: Vec<Vec<[u8; 16]>>,
}

pub fn bxmss_build_cache(seckey: &[u8; SECKEY_SIZE]) -> Result<BxmssCache, SignError> {
    let (shape, depth) = (seckey[64], seckey[65]);
    if shape != FXMSS_SHAPE_BALANCED || depth == 0 || depth > 24 {
        return Err(SignError::InvalidFxmssStructure);
    }
    let k = Keys { th: Th::new(seckey[32..48].try_into().unwrap()), sk_seed: seckey[0..16].try_into().unwrap() };
    let leaf_h = FXMSS_HEIGHT - depth;
    let mut levels = Vec::with_capacity(depth as usize + 1);
    let leaves: Vec<[u8; 16]> =
        (0..(1u64 << depth)).map(|i| wots_c_pubkey_gen(&k, leaf_h, i, shape, depth)).collect();
    levels.push(leaves);
    for lvl in 1..=depth as usize {
        let prev = &levels[lvl - 1];
        let h = leaf_h + lvl as u8;
        let cur: Vec<[u8; 16]> = (0..prev.len() / 2)
            .map(|i| k.th.t(&adrs(h, i as u64, SF_FXMSS_TREE, 0, 0, 0), &prev[2 * i], &prev[2 * i + 1]))
            .collect();
        levels.push(cur);
    }
    Ok(BxmssCache { depth, levels })
}

/// Reference `shrincs_sf_leaf_select`.
pub fn sf_leaf_select(shape: u8, depth: u8, state_ctr: Option<u64>) -> Option<(u64, u8)> {
    let ctr = state_ctr?;
    if shape == FXMSS_SHAPE_UNBALANCED {
        if ctr == depth as u64 {
            return Some((0, FXMSS_HEIGHT - depth));
        } else if ctr < depth as u64 {
            return Some((1, FXMSS_HEIGHT - 1 - ctr as u8));
        }
    } else if shape == FXMSS_SHAPE_BALANCED
        && (depth as u32 >= FXMSS_INDEX_BITS || ctr < (1u64 << depth))
    {
        return Some((ctr, FXMSS_HEIGHT - depth));
    }
    None
}

// ---------- SHRINCS API ----------

/// `shrincs_keygen(seed, sf_structure)` -> (seckey 82 B, pubkey 48 B)
pub fn keygen(seed: &[u8; 48], shape: u8, depth: u8) -> Result<([u8; SECKEY_SIZE], [u8; PUBKEY_SIZE]), SignError> {
    check_structure(shape, depth)?;
    let sk_seed: &[u8; 16] = seed[0..16].try_into().unwrap();
    let pk_seed: &[u8; 16] = seed[32..48].try_into().unwrap();
    let k = Keys { th: Th::new(pk_seed), sk_seed };
    let sl_root = xmss_node(&k, 0, SPHX_XMSS_HEIGHT as u32, SPHX_LAYER_COUNT as u8 - 1, 0);
    let sf_root = fxmss_node(&k, 0, FXMSS_HEIGHT, shape, depth);
    let mut sk = [0u8; SECKEY_SIZE];
    sk[0..48].copy_from_slice(seed);
    sk[48..64].copy_from_slice(&sl_root);
    sk[64] = shape;
    sk[65] = depth;
    sk[66..82].copy_from_slice(&sf_root);
    Ok((sk, pubkey_from_seckey(&sk)))
}

pub fn pubkey_from_seckey(sk: &[u8; SECKEY_SIZE]) -> [u8; PUBKEY_SIZE] {
    let mut pk = [0u8; PUBKEY_SIZE];
    pk[0..32].copy_from_slice(&sk[32..64]);
    pk[32..48].copy_from_slice(&sk[66..82]);
    pk
}

/// `shrincs_sign(message, ctx, seckey, state_ctr, opt_rand)`.
/// `state_ctr = None` (or an exhausted counter) signs on the stateless path.
pub fn sign(
    message: &[u8],
    ctx: &[u8],
    sk: &[u8; SECKEY_SIZE],
    state_ctr: Option<u64>,
    opt_rand: Option<&[u8; 16]>,
) -> Result<Vec<u8>, SignError> {
    sign_with_cache(message, ctx, sk, state_ctr, opt_rand, None)
}

pub fn sign_with_cache(
    message: &[u8],
    ctx: &[u8],
    sk: &[u8; SECKEY_SIZE],
    state_ctr: Option<u64>,
    opt_rand: Option<&[u8; 16]>,
    cache: Option<&BxmssCache>,
) -> Result<Vec<u8>, SignError> {
    if ctx.len() > 255 {
        return Err(SignError::ContextTooLong);
    }
    let sk_seed: &[u8; 16] = sk[0..16].try_into().unwrap();
    let sk_prf = &sk[16..32];
    let pk_seed: &[u8; 16] = sk[32..48].try_into().unwrap();
    let sl_root = &sk[48..64];
    let (shape, depth) = (sk[64], sk[65]);
    let sf_root = &sk[66..82];
    check_structure(shape, depth)?;
    let k = Keys { th: Th::new(pk_seed), sk_seed };
    let ctx_hdr = [0u8, ctx.len() as u8];

    let Some((leaf_index, leaf_height)) = sf_leaf_select(shape, depth, state_ctr) else {
        // Stateless: indicator ‖ R ‖ FORS ‖ hypertree, over M = 0‖len‖ctx‖sf_root‖message
        let opt: &[u8] = match opt_rand {
            Some(r) => r,
            None => pk_seed,
        };
        let r_full = hmac_sha256(sk_prf, &[opt, &ctx_hdr, ctx, sf_root, message]);
        let r = &r_full[..16];
        let inner = sha256v(&[r, pk_seed, sl_root, &ctx_hdr, ctx, sf_root, message]);
        let digest = sha256v(&[r, pk_seed, &inner, &[0u8; 4]]);
        let fors_digest = &digest[..FORS_DIGEST_SIZE];
        let mut tree = 0u64;
        for b in &digest[FORS_DIGEST_SIZE..FORS_DIGEST_SIZE + SPHX_DIGEST_TREE_INDEX_SIZE] {
            tree = (tree << 8) | *b as u64;
        }
        tree &= (1u64 << SPHX_TREE_INDEX_BITS) - 1;
        let li = &digest[FORS_DIGEST_SIZE + SPHX_DIGEST_TREE_INDEX_SIZE..SPHX_DIGEST_PREFIX_SIZE];
        let mut leaf = (((li[0] as u32) << 8) | li[1] as u32) & ((1 << SPHX_XMSS_HEIGHT) - 1);

        let mut out = Vec::with_capacity(SHRINCS_SL_SIGNATURE_SIZE);
        out.push(FXMSS_HEIGHT);
        out.extend_from_slice(r);
        let fstart = out.len();
        fors_sign(&k, fors_digest, tree, leaf, &mut out);
        let mut msg = fors_pubkey_from_sig(&k.th, &out[fstart..], fors_digest, tree, leaf);
        for j in 0..SPHX_LAYER_COUNT {
            let s = out.len();
            xmss_sign(&k, &msg, leaf, j as u8, tree, &mut out);
            msg = xmss_pubkey_from_sig(&k.th, leaf, &out[s..], &msg, j as u8, tree);
            leaf = (tree & ((1 << SPHX_XMSS_HEIGHT) - 1)) as u32;
            tree >>= SPHX_XMSS_HEIGHT;
        }
        debug_assert_eq!(out.len(), SHRINCS_SL_SIGNATURE_SIZE);
        return Ok(out);
    };

    // Stateful path.
    let mut leaf9 = [0u8; 9];
    leaf9[0] = leaf_height;
    leaf9[1..].copy_from_slice(&leaf_index.to_be_bytes());
    let mut prf_key = [0xffu8; 64];
    prf_key[..16].copy_from_slice(sk_prf);
    let r_full = hmac_sha256(&prf_key, &[pk_seed, &leaf9, &ctx_hdr, ctx, sl_root, message]);
    let r = &r_full[..16];
    let inner = sha256v(&[r, pk_seed, sf_root, &leaf9, &ctx_hdr, ctx, sl_root, message]);
    let digest = sha256v(&[r, pk_seed, &inner, &leaf9]);

    // WOTS+C grinding.
    let g = adrs(leaf_height, leaf_index, SF_WOTS_C_GRIND, 0, 0, 0);
    let mut found = None;
    for c in 0..=u16::MAX {
        let mut tail = [0u8; 10];
        tail[8..].copy_from_slice(&c.to_be_bytes());
        let hashed = k.th.t(&g[..10], &digest, &tail);
        let idx: [u32; WOTS_C_CHAIN_COUNT] = base_2b(&hashed, WOTS_C_CHAIN_BITS as u32);
        if idx.iter().sum::<u32>() as usize == WOTS_C_CONSTANT_SUM {
            found = Some((c, idx));
            break;
        }
    }
    let (counter, idx) = found.ok_or(SignError::WotsCGrindExhausted)?;

    let leaf_depth = (FXMSS_HEIGHT - leaf_height) as u32;
    let isz = (core::cmp::min(leaf_depth, FXMSS_INDEX_BITS) as usize + 7) / 8;
    let mut out = Vec::with_capacity(1 + 16 + isz + 2 + WOTS_C_CHAINS_SIZE + 16 * leaf_depth as usize);
    out.push(leaf_height);
    out.extend_from_slice(r);
    out.extend_from_slice(&leaf_index.to_be_bytes()[8 - isz..]);
    out.extend_from_slice(&counter.to_be_bytes());
    let w1 = ((shape as u32) << 24) | ((depth as u32) << 16);
    for i in 0..WOTS_C_CHAIN_COUNT {
        let mut node = k.prf(&adrs(leaf_height, leaf_index, SF_WOTS_C_PRF, w1, i as u32, 0));
        for j in 0..idx[i] {
            node = k.th.t(&adrs(leaf_height, leaf_index, SF_WOTS_C_HASH, 0, i as u32, j), &node, &[]);
        }
        out.extend_from_slice(&node);
    }
    match cache {
        Some(c) if shape == FXMSS_SHAPE_BALANCED && c.depth == depth => {
            for level in 0..leaf_depth as usize {
                out.extend_from_slice(&c.levels[level][((leaf_index >> level) ^ 1) as usize]);
            }
        }
        _ => {
            for level in 0..leaf_depth {
                let sib = leaf_index.checked_shr(level).unwrap_or(0) ^ 1;
                out.extend_from_slice(&fxmss_node(&k, sib, leaf_height + level as u8, shape, depth));
            }
        }
    }
    Ok(out)
}
