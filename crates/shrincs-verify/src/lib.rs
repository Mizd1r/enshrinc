//! SHRINCS (BIP draft v0.2.0, `SHRINCS/shrincs-bip`) for Solana.
//!
//! * `verify` — no_std, no alloc, used by the on-chain program. On `target_os = "solana"`
//!   every SHA-256 is a single `sol_sha256` syscall.
//! * `sign` feature — key generation and signing for clients (WASM) and tests.
//!
//! Byte-exact with the Python reference: passes all BIP test vectors (`vectors/`).
#![no_std]

#[cfg(feature = "sign")]
extern crate alloc;

pub mod hash;
pub mod params;
mod verify;

#[cfg(feature = "sign")]
pub mod sign;

pub use verify::{parse_stateful_leaf, shrincs_verify, verify, SigKind, VerifyError};

/// Map a stateful leaf position to the signer's state counter for a given FXMSS
/// structure, or `None` if the position is not a signing leaf of that structure.
/// Inverse of the reference `shrincs_sf_leaf_select`.
pub fn sf_leaf_counter(shape: u8, depth: u8, leaf_height: u8, leaf_index: u64) -> Option<u64> {
    use params::*;
    if depth == 0 || leaf_height == FXMSS_HEIGHT {
        return None;
    }
    let leaf_depth = FXMSS_HEIGHT - leaf_height;
    match shape {
        FXMSS_SHAPE_UNBALANCED => {
            if leaf_index == 1 && leaf_depth <= depth {
                Some((leaf_depth - 1) as u64)
            } else if leaf_index == 0 && leaf_depth == depth {
                Some(depth as u64)
            } else {
                None
            }
        }
        FXMSS_SHAPE_BALANCED if depth <= BXMSS_MAX_DEPTH => {
            if leaf_depth == depth && (depth as u32 >= FXMSS_INDEX_BITS || leaf_index < (1u64 << depth)) {
                Some(leaf_index)
            } else {
                None
            }
        }
        _ => None,
    }
}

/// Number of stateful signatures a structure allows.
pub fn sf_budget(shape: u8, depth: u8) -> u64 {
    match shape {
        params::FXMSS_SHAPE_UNBALANCED => depth as u64 + 1,
        params::FXMSS_SHAPE_BALANCED if depth >= 64 => u64::MAX,
        params::FXMSS_SHAPE_BALANCED => 1u64 << depth,
        _ => 0,
    }
}
