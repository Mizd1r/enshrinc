//! SHRINCS verification (no_std, no alloc). Mirrors `shrincs_verify` of the reference.

use crate::hash::{adrs, base_2b, sha256v, Th};
use crate::params::*;

/// Which path a valid signature used. The on-chain program needs the stateful leaf
/// position to enforce one-time use of WOTS+C leaves.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SigKind {
    Stateful { leaf_height: u8, leaf_index: u64 },
    Stateless,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VerifyError {
    ContextTooLong,
    BadPubkeyLength,
    EmptySignature,
    BadSignatureLength,
    LeafIndexOutOfRange,
    GrindCounterInvalid,
    RootMismatch,
}

/// Boolean API identical to the reference `shrincs_verify`.
pub fn shrincs_verify(message: &[u8], signature: &[u8], ctx: &[u8], pubkey: &[u8]) -> bool {
    verify(message, signature, ctx, pubkey).is_ok()
}

/// Parsed stateful header, available before verification (cheap, no hashing).
pub fn parse_stateful_leaf(signature: &[u8]) -> Option<(u8, u64)> {
    let ind = *signature.first()?;
    if ind == FXMSS_HEIGHT || signature.len() < SHRINCS_SF_SIGNATURE_SIZE_MIN {
        return None;
    }
    let depth = (FXMSS_HEIGHT - ind) as u32;
    let isz = (core::cmp::min(depth, FXMSS_INDEX_BITS) as usize + 7) / 8;
    let mut idx = 0u64;
    for b in &signature[17..17 + isz] {
        idx = (idx << 8) | *b as u64;
    }
    Some((ind, idx))
}

pub fn verify(
    message: &[u8],
    signature: &[u8],
    ctx: &[u8],
    pubkey: &[u8],
) -> Result<SigKind, VerifyError> {
    if ctx.len() > 255 {
        return Err(VerifyError::ContextTooLong);
    }
    if pubkey.len() != PUBKEY_SIZE {
        return Err(VerifyError::BadPubkeyLength);
    }
    let pk_seed: &[u8; 16] = pubkey[0..16].try_into().unwrap();
    let sl_root: &[u8; 16] = pubkey[16..32].try_into().unwrap();
    let sf_root: &[u8; 16] = pubkey[32..48].try_into().unwrap();
    let indicator = *signature.first().ok_or(VerifyError::EmptySignature)?;
    let th = Th::new(pk_seed);
    let ctx_hdr = [0u8, ctx.len() as u8];

    if indicator == FXMSS_HEIGHT {
        let sig = &signature[1..];
        if sig.len() != SPHX_SIGNATURE_SIZE {
            return Err(VerifyError::BadSignatureLength);
        }
        // contextualized message M = 0 ‖ len(ctx) ‖ ctx ‖ sf_root ‖ message
        let r = &sig[0..16];
        let inner = sha256v(&[r, pk_seed, sl_root, &ctx_hdr, ctx, sf_root, message]);
        let digest = sha256v(&[r, pk_seed, &inner, &[0u8; 4]]);
        let root = slh_dsa_root(&th, &digest, &sig[16..]);
        return if &root == sl_root { Ok(SigKind::Stateless) } else { Err(VerifyError::RootMismatch) };
    }

    // Stateful path.
    if signature.len() < SHRINCS_SF_SIGNATURE_SIZE_MIN || signature.len() > SHRINCS_SF_SIGNATURE_SIZE_MAX {
        return Err(VerifyError::BadSignatureLength);
    }
    let r = &signature[1..17];
    let leaf_height = indicator;
    let leaf_depth = (FXMSS_HEIGHT - leaf_height) as u32;
    let isz = (core::cmp::min(leaf_depth, FXMSS_INDEX_BITS) as usize + 7) / 8;
    let mut leaf_index = 0u64;
    for b in &signature[17..17 + isz] {
        leaf_index = (leaf_index << 8) | *b as u64;
    }
    if leaf_depth < FXMSS_INDEX_BITS && leaf_index >= (1u64 << leaf_depth) {
        return Err(VerifyError::LeafIndexOutOfRange);
    }
    let fx = &signature[17 + isz..];
    if fx.len() != 2 + WOTS_C_CHAINS_SIZE + leaf_depth as usize * N {
        return Err(VerifyError::BadSignatureLength);
    }
    let mut leaf = [0u8; 9];
    leaf[0] = leaf_height;
    leaf[1..].copy_from_slice(&leaf_index.to_be_bytes());
    // bound message = 0 ‖ len(ctx) ‖ ctx ‖ sl_root ‖ message
    let inner = sha256v(&[r, pk_seed, sf_root, &leaf, &ctx_hdr, ctx, sl_root, message]);
    let digest = sha256v(&[r, pk_seed, &inner, &leaf]);
    let root = fxmss_root(&th, leaf_height, leaf_index, fx, &digest)?;
    if &root == sf_root {
        Ok(SigKind::Stateful { leaf_height, leaf_index })
    } else {
        Err(VerifyError::RootMismatch)
    }
}

#[inline]
fn shr(x: u64, s: u32) -> u64 {
    x.checked_shr(s).unwrap_or(0)
}

fn fxmss_root(
    th: &Th,
    leaf_height: u8,
    leaf_index: u64,
    fx: &[u8],
    digest: &[u8; 32],
) -> Result<[u8; 16], VerifyError> {
    // WOTS+C
    let counter = &fx[0..2];
    let mut tail = [0u8; 10];
    tail[8..].copy_from_slice(counter);
    let g = adrs(leaf_height, leaf_index, SF_WOTS_C_GRIND, 0, 0, 0);
    let hashed = th.t(&g[..10], digest, &tail);
    let idx: [u32; WOTS_C_CHAIN_COUNT] = base_2b(&hashed, WOTS_C_CHAIN_BITS as u32);
    if idx.iter().sum::<u32>() as usize != WOTS_C_CONSTANT_SUM {
        return Err(VerifyError::GrindCounterInvalid);
    }
    let mut tips = [0u8; WOTS_C_CHAINS_SIZE];
    for i in 0..WOTS_C_CHAIN_COUNT {
        let mut node: [u8; 16] = fx[2 + i * N..2 + (i + 1) * N].try_into().unwrap();
        for j in idx[i]..15 {
            node = th.t(&adrs(leaf_height, leaf_index, SF_WOTS_C_HASH, 0, i as u32, j), &node, &[]);
        }
        tips[i * N..(i + 1) * N].copy_from_slice(&node);
    }
    let mut node = th.t(&adrs(leaf_height, leaf_index, SF_WOTS_C_PK, 0, 0, 0), &tips, &[]);
    // Merkle path
    let depth = (FXMSS_HEIGHT - leaf_height) as u32;
    let auth = &fx[2 + WOTS_C_CHAINS_SIZE..];
    for level in 0..depth {
        let anc = shr(leaf_index, level);
        let a = adrs(leaf_height + level as u8 + 1, anc >> 1, SF_FXMSS_TREE, 0, 0, 0);
        let sib = &auth[level as usize * N..(level as usize + 1) * N];
        node = if anc & 1 == 0 { th.t(&a, &node, sib) } else { th.t(&a, sib, &node) };
    }
    Ok(node)
}

/// Returns the hypertree root recomputed from a SPHINCS signature (without R).
fn slh_dsa_root(th: &Th, digest: &[u8; 32], sig: &[u8]) -> [u8; 16] {
    let fors_digest = &digest[0..FORS_DIGEST_SIZE];
    let mut tree_index = 0u64;
    for b in &digest[FORS_DIGEST_SIZE..FORS_DIGEST_SIZE + SPHX_DIGEST_TREE_INDEX_SIZE] {
        tree_index = (tree_index << 8) | *b as u64;
    }
    tree_index &= (1u64 << SPHX_TREE_INDEX_BITS) - 1;
    let li = &digest[FORS_DIGEST_SIZE + SPHX_DIGEST_TREE_INDEX_SIZE..SPHX_DIGEST_PREFIX_SIZE];
    let leaf_index = (((li[0] as u32) << 8) | li[1] as u32) & ((1 << SPHX_XMSS_HEIGHT) - 1);

    let fors_sig = &sig[0..FORS_SIGNATURE_SIZE];
    let ht_sig = &sig[FORS_SIGNATURE_SIZE..];
    let mut msg = fors_pubkey_from_sig(th, fors_sig, fors_digest, tree_index, leaf_index);

    let mut tree = tree_index;
    let mut leaf = leaf_index;
    for j in 0..SPHX_LAYER_COUNT {
        let layer_sig = &ht_sig[j * SPHX_XMSS_SIGNATURE_SIZE..(j + 1) * SPHX_XMSS_SIGNATURE_SIZE];
        msg = xmss_pubkey_from_sig(th, leaf, layer_sig, &msg, j as u8, tree);
        leaf = (tree & ((1 << SPHX_XMSS_HEIGHT) - 1)) as u32;
        tree >>= SPHX_XMSS_HEIGHT;
    }
    msg
}

pub(crate) fn fors_pubkey_from_sig(
    th: &Th,
    sig: &[u8],
    fors_digest: &[u8],
    tree: u64,
    kp: u32,
) -> [u8; 16] {
    let set: [u32; SPHX_FORS_COUNT] = base_2b(fors_digest, SPHX_FORS_HEIGHT as u32);
    let mut roots = [0u8; SPHX_FORS_COUNT * N];
    for i in 0..SPHX_FORS_COUNT {
        let off = i * N * (SPHX_FORS_HEIGHT + 1);
        let ti = (i as u32) * (1 << SPHX_FORS_HEIGHT) + set[i];
        let mut node = th.t(&adrs(0, tree, SL_FORS_TREE, kp, 0, ti), &sig[off..off + N], &[]);
        for j in 0..SPHX_FORS_HEIGHT as u32 {
            let a = adrs(0, tree, SL_FORS_TREE, kp, j + 1, ti >> (j + 1));
            let so = off + N * (j as usize + 1);
            let sib = &sig[so..so + N];
            node = if (ti >> j) & 1 == 1 { th.t(&a, sib, &node) } else { th.t(&a, &node, sib) };
        }
        roots[i * N..(i + 1) * N].copy_from_slice(&node);
    }
    th.t(&adrs(0, tree, SL_FORS_ROOTS, kp, 0, 0), &roots, &[])
}

pub(crate) fn wots_tw_indexes(message: &[u8; 16]) -> [u32; WOTS_TW_CHAIN_COUNT] {
    let m: [u32; WOTS_TW_CHAIN_COUNT1] = base_2b(message, WOTS_TW_CHAIN_BITS as u32);
    let checksum = WOTS_TW_CHECKSUM_MAX as u32 - m.iter().sum::<u32>();
    let mut out = [0u32; WOTS_TW_CHAIN_COUNT];
    out[..WOTS_TW_CHAIN_COUNT1].copy_from_slice(&m);
    for i in 0..WOTS_TW_CHAIN_COUNT2 {
        out[WOTS_TW_CHAIN_COUNT - 1 - i] = (checksum >> (WOTS_TW_CHAIN_BITS * i)) & 15;
    }
    out
}

pub(crate) fn xmss_pubkey_from_sig(
    th: &Th,
    kp: u32,
    sig: &[u8],
    message: &[u8; 16],
    layer: u8,
    tree: u64,
) -> [u8; 16] {
    let idx = wots_tw_indexes(message);
    let mut tips = [0u8; WOTS_TW_CHAINS_SIZE];
    for i in 0..WOTS_TW_CHAIN_COUNT {
        let mut node: [u8; 16] = sig[i * N..(i + 1) * N].try_into().unwrap();
        for j in idx[i]..15 {
            node = th.t(&adrs(layer, tree, SL_WOTS_TW_HASH, kp, i as u32, j), &node, &[]);
        }
        tips[i * N..(i + 1) * N].copy_from_slice(&node);
    }
    let mut node = th.t(&adrs(layer, tree, SL_WOTS_TW_PK, kp, 0, 0), &tips, &[]);
    let auth = &sig[WOTS_TW_CHAINS_SIZE..];
    for k in 0..SPHX_XMSS_HEIGHT as u32 {
        let a = adrs(layer, tree, SL_XMSS_TREE, 0, k + 1, kp >> (k + 1));
        let sib = &auth[k as usize * N..(k as usize + 1) * N];
        node = if (kp >> k) & 1 == 1 { th.t(&a, sib, &node) } else { th.t(&a, &node, sib) };
    }
    node
}
