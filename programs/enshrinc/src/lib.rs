//! Enshrinc: a Solana wallet program controlled by SHRINCS post-quantum signatures.
//!
//! Written with Pinocchio (no Anchor, no alloc) to keep the deployed `.so` small.
//!
//! Money can leave a vault in exactly two ways:
//! 1. `withdraw_sol` / `withdraw_spl`: a SHRINCS signature over
//!    `program_id ‖ vault ‖ action ‖ nonce ‖ params` (SHRINCS ctx `enshrinc:v1`).
//! 2. `session_swap`: a session key (ed25519, rules set by a SHRINCS signature) swaps
//!    SOL <-> one token through a fixed router; the program checks the balances of the
//!    vault before and after, so everything the swap returns lands back in the vault.
//!    The only lamports that leave are the input amount and the platform fee
//!    (capped at `MAX_FEE_BPS`, paid to `Config.treasury`).
//!
//! The admin can only change `Config` (treasury, relayer, pause). Pause blocks
//! `create_vault` and `session_swap`; withdrawals never read `Config`.
//!
//! Stateful-leaf safety (see docs/SPIKE-0.md): a WOTS+C leaf is reserved and burned
//! on-chain when the signature buffer is opened, before the browser signs, so one leaf
//! can never sign two messages.
#![no_std]

pub mod state;

#[cfg(any(target_os = "solana", target_arch = "bpf"))]
mod processor;

pub use state::*;
