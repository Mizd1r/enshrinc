//! SHRINCS parameters and derived constants (BIP draft v0.2.0, shrincs-bip `impl/shrincs.py`).

pub const N: usize = 16;

pub const WOTS_C_CHAIN_BITS: usize = 4;
pub const WOTS_TW_CHAIN_BITS: usize = 4;
pub const SPHX_LAYER_COUNT: usize = 5;
pub const SPHX_XMSS_HEIGHT: usize = 9;
pub const SPHX_FORS_HEIGHT: usize = 13;
pub const SPHX_FORS_COUNT: usize = 10;
pub const FXMSS_HEIGHT: u8 = 255;
pub const BXMSS_MAX_DEPTH: u8 = 64;
pub const FXMSS_INDEX_BITS: u32 = 64;

const fn ceildiv(a: usize, b: usize) -> usize {
    (a + b - 1) / b
}

const CHAIN_MAX: usize = (1 << WOTS_TW_CHAIN_BITS) - 1; // 15

pub const WOTS_TW_CHAIN_COUNT1: usize = ceildiv(128, WOTS_TW_CHAIN_BITS); // 32
pub const WOTS_TW_CHECKSUM_MAX: usize = WOTS_TW_CHAIN_COUNT1 * CHAIN_MAX; // 480
/// 1 + #{n in 1..COUNT1 : 2^(4n) <= 480} = 1 + 2 = 3
pub const WOTS_TW_CHAIN_COUNT2: usize = 3;
pub const WOTS_TW_CHAIN_COUNT: usize = WOTS_TW_CHAIN_COUNT1 + WOTS_TW_CHAIN_COUNT2; // 35
pub const WOTS_TW_CHAINS_SIZE: usize = WOTS_TW_CHAIN_COUNT * N; // 560
pub const WOTS_C_CHAIN_COUNT: usize = ceildiv(128, WOTS_C_CHAIN_BITS); // 32
pub const WOTS_C_CHAINS_SIZE: usize = WOTS_C_CHAIN_COUNT * N; // 512
pub const WOTS_C_CONSTANT_SUM: usize = ceildiv(
    (WOTS_C_CHAIN_COUNT - 1) * CHAIN_MAX + (1 << WOTS_C_CHAIN_BITS)
        - (1 << (WOTS_C_CHAIN_BITS * WOTS_C_CHAIN_COUNT - 128)),
    2,
); // 240
pub const SPHX_XMSS_SIGNATURE_SIZE: usize = WOTS_TW_CHAINS_SIZE + N * SPHX_XMSS_HEIGHT; // 704
pub const HYPERTREE_SIGNATURE_SIZE: usize = SPHX_LAYER_COUNT * SPHX_XMSS_SIGNATURE_SIZE; // 3520
pub const FXMSS_SIGNATURE_SIZE_MIN: usize = 2 + WOTS_C_CHAINS_SIZE + N; // 530
pub const FXMSS_SIGNATURE_SIZE_MAX: usize = 2 + WOTS_C_CHAINS_SIZE + N * FXMSS_HEIGHT as usize; // 4594
pub const SHRINCS_SF_SIGNATURE_SIZE_MIN: usize = 1 + N + 1 + FXMSS_SIGNATURE_SIZE_MIN; // 548
pub const SHRINCS_SF_SIGNATURE_SIZE_MAX: usize = 1 + N + 8 + FXMSS_SIGNATURE_SIZE_MAX; // 4619
pub const FORS_DIGEST_SIZE: usize = ceildiv(SPHX_FORS_COUNT * SPHX_FORS_HEIGHT, 8); // 17
pub const FORS_SIGNATURE_SIZE: usize = N * SPHX_FORS_COUNT * (SPHX_FORS_HEIGHT + 1); // 2240
pub const SPHX_TREE_INDEX_BITS: usize = SPHX_XMSS_HEIGHT * (SPHX_LAYER_COUNT - 1); // 36
pub const SPHX_DIGEST_TREE_INDEX_SIZE: usize = ceildiv(SPHX_TREE_INDEX_BITS, 8); // 5
pub const SPHX_DIGEST_LEAF_INDEX_SIZE: usize = ceildiv(SPHX_XMSS_HEIGHT, 8); // 2
pub const SPHX_DIGEST_PREFIX_SIZE: usize =
    FORS_DIGEST_SIZE + SPHX_DIGEST_TREE_INDEX_SIZE + SPHX_DIGEST_LEAF_INDEX_SIZE; // 24
pub const SPHX_SIGNATURE_SIZE: usize = N + FORS_SIGNATURE_SIZE + HYPERTREE_SIGNATURE_SIZE; // 5776
pub const SHRINCS_SL_SIGNATURE_SIZE: usize = 1 + SPHX_SIGNATURE_SIZE; // 5777

pub const PUBKEY_SIZE: usize = 48;
pub const SECKEY_SIZE: usize = 82;

pub const FXMSS_SHAPE_UNBALANCED: u8 = 0;
pub const FXMSS_SHAPE_BALANCED: u8 = 1;

// ADRS type flags
pub const SL_WOTS_TW_HASH: u8 = 0;
pub const SL_WOTS_TW_PK: u8 = 1;
pub const SL_XMSS_TREE: u8 = 2;
pub const SL_FORS_TREE: u8 = 3;
pub const SL_FORS_ROOTS: u8 = 4;
pub const SL_WOTS_TW_PRF: u8 = 5;
pub const SL_FORS_PRF: u8 = 6;
pub const SF_WOTS_C_HASH: u8 = 16;
pub const SF_WOTS_C_PK: u8 = 17;
pub const SF_FXMSS_TREE: u8 = 18;
pub const SF_WOTS_C_PRF: u8 = 21;
pub const SF_WOTS_C_GRIND: u8 = 22;

const _: () = {
    assert!(WOTS_C_CONSTANT_SUM == 240);
    assert!(SHRINCS_SF_SIGNATURE_SIZE_MIN == 548);
    assert!(SHRINCS_SF_SIGNATURE_SIZE_MAX == 4619);
    assert!(SHRINCS_SL_SIGNATURE_SIZE == 5777);
    assert!(SHRINCS_SF_SIGNATURE_SIZE_MAX < SHRINCS_SL_SIGNATURE_SIZE);
    // COUNT2 check: 16^2 = 256 <= 480 < 16^3
    assert!((1 << (WOTS_TW_CHAIN_BITS * 2)) <= WOTS_TW_CHECKSUM_MAX);
    assert!((1 << (WOTS_TW_CHAIN_BITS * 3)) > WOTS_TW_CHECKSUM_MAX);
};
