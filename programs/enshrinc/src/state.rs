//! Account layouts, instruction tags, signed-message format. Shared by the program,
//! the tests and (mirrored in TypeScript) the clients. All integers little-endian.
use shrincs_verify::hash::sha256v;

/// SHRINCS `ctx` (domain separation) for every Enshrinc signature.
pub const DOMAIN: &[u8] = b"enshrinc:v1";
/// SHRINCS spec revision this program verifies (BIP draft v0.2.0 @ shrincs-bip 4a01ad5).
pub const SCHEME_SHRINCS_V0_2_0: u8 = 1;
pub const MAX_SIG_LEN: u32 = 5777;
/// `SigBuffer.leaf` value for buffers without a stateful reservation.
pub const NO_LEAF: u64 = u64::MAX;
/// Hard cap on the platform fee per swap (1%). The admin cannot raise it.
pub const MAX_FEE_BPS: u16 = 100;
/// Max mints in a session key allow-list.
pub const MAX_MINTS: usize = 8;
pub const DAY: i64 = 86_400;

// ---- well-known program ids (base58 decoded at compile time) ----
pub const SYSTEM_PROGRAM: [u8; 32] = [0; 32];
pub const TOKEN_PROGRAM: [u8; 32] = b58("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const TOKEN_2022_PROGRAM: [u8; 32] = b58("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
pub const WSOL_MINT: [u8; 32] = b58("So11111111111111111111111111111111111111112");
pub const JUPITER_V6: [u8; 32] = b58("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
pub const PUMP_FUN: [u8; 32] = b58("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
pub const PUMP_SWAP: [u8; 32] = b58("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
/// Only this key may initialise `Config` (prevents front-running the init after deploy).
pub const DEPLOYER: [u8; 32] = b58("HSuSvbmU1YwhAi425n625s4dtKdvKCEgaNaoNKGspsVN");

// ---- routes (session key rule bitmask) ----
pub const ROUTE_JUPITER: u8 = 1;
pub const ROUTE_PUMP_FUN: u8 = 2;
pub const ROUTE_PUMP_SWAP: u8 = 4;
pub const ROUTES_ALL: u8 = 7;

pub const fn route_program(route: u8) -> Option<[u8; 32]> {
    match route {
        ROUTE_JUPITER => Some(JUPITER_V6),
        ROUTE_PUMP_FUN => Some(PUMP_FUN),
        ROUTE_PUMP_SWAP => Some(PUMP_SWAP),
        _ => None,
    }
}

// ---- instruction tags (first byte of instruction data) ----
pub mod ix {
    pub const INIT_CONFIG: u8 = 0;
    pub const SET_CONFIG: u8 = 1;
    pub const CREATE_VAULT: u8 = 2;
    pub const OPEN_SIG_BUFFER: u8 = 3;
    pub const WRITE_SIG_BUFFER: u8 = 4;
    pub const CLOSE_SIG_BUFFER: u8 = 5;
    pub const WITHDRAW_SOL: u8 = 6;
    pub const WITHDRAW_SPL: u8 = 7;
    pub const CREATE_SESSION: u8 = 8;
    pub const UPDATE_SESSION: u8 = 9;
    pub const REVOKE_SESSION: u8 = 10;
    pub const REVOKE_SESSION_GUARDIAN: u8 = 11;
    pub const SESSION_SWAP: u8 = 12;
}

/// `SetConfig` field selector.
pub mod cfg_field {
    pub const ADMIN: u8 = 0;
    pub const TREASURY: u8 = 1;
    pub const RELAYER: u8 = 2;
    pub const PAUSED: u8 = 3;
}

// ---- SHRINCS-signed action codes (part of the signed message) ----
pub mod action {
    pub const WITHDRAW_SOL: u8 = 1;
    pub const WITHDRAW_SPL: u8 = 2;
    pub const CREATE_SESSION: u8 = 3;
    pub const UPDATE_SESSION: u8 = 4;
    pub const REVOKE_SESSION: u8 = 5;
}

pub mod side {
    /// SOL -> token
    pub const BUY: u8 = 0;
    /// token -> SOL
    pub const SELL: u8 = 1;
}

// ---- account discriminators ----
pub const DISC_CONFIG: u8 = 1;
pub const DISC_VAULT: u8 = 2;
pub const DISC_SIGBUF: u8 = 3;
pub const DISC_SESSION: u8 = 4;

// ---- PDA seeds ----
pub const SEED_CONFIG: &[u8] = b"config";
pub const SEED_VAULT: &[u8] = b"vault";
pub const SEED_SIGBUF: &[u8] = b"sigbuf";
pub const SEED_SESSION: &[u8] = b"session";
pub const SEED_WSOL: &[u8] = b"wsol";

/// Config: [disc, bump, paused, _pad5] admin(8..40) treasury(40..72) relayer(72..104)
pub mod config {
    pub const LEN: usize = 128;
    pub const BUMP: usize = 1;
    pub const PAUSED: usize = 2;
    pub const ADMIN: usize = 8;
    pub const TREASURY: usize = 40;
    pub const RELAYER: usize = 72;
}

/// Vault: [disc, bump, scheme, sf_shape, sf_depth, _pad3] nonce(8) next_leaf(16) id(24..56)
/// shrincs_pubkey(56..104) guardian(104..136)
pub mod vault {
    pub const LEN: usize = 144;
    pub const BUMP: usize = 1;
    pub const SCHEME: usize = 2;
    pub const SF_SHAPE: usize = 3;
    pub const SF_DEPTH: usize = 4;
    pub const NONCE: usize = 8;
    pub const NEXT_LEAF: usize = 16;
    pub const ID: usize = 24;
    pub const PUBKEY: usize = 56;
    pub const GUARDIAN: usize = 104;
}

/// SigBuffer: [disc, bump, _pad2, sig_len u32] leaf(8) vault(16..48) authority(48..80)
/// msg_hash(80..112) then the signature bytes.
pub mod sigbuf {
    pub const HDR: usize = 112;
    pub const BUMP: usize = 1;
    pub const SIG_LEN: usize = 4;
    pub const LEAF: usize = 8;
    pub const VAULT: usize = 16;
    pub const AUTHORITY: usize = 48;
    pub const MSG_HASH: usize = 80;
}

/// Session key: [disc, bump] then rules(2..2+RULES_MAX) as signed, then state.
pub mod session {
    use super::rules;
    pub const BUMP: usize = 1;
    pub const RULES: usize = 2;
    pub const VAULT: usize = RULES + rules::MAX_LEN; // 287
    pub const KEY: usize = VAULT + 32;
    pub const RENT_PAYER: usize = KEY + 32;
    pub const DAY: usize = RENT_PAYER + 32; // u64 day index (unix / 86400)
    pub const SPENT_TODAY: usize = DAY + 8;
    pub const VOLUME: usize = SPENT_TODAY + 8;
    pub const TRADES: usize = VOLUME + 8;
    pub const LEN: usize = TRADES + 8;
}

/// Session key rules, exactly as signed by SHRINCS and stored on-chain:
/// mode u8 (0 = allow-list, 1 = any token), routes u8 (bitmask), max_slippage_bps u16,
/// n_mints u8, per_trade_lamports u64, daily_lamports u64, expires_at i64, mints[n] (32 each).
pub mod rules {
    pub const MODE: usize = 0;
    pub const ROUTES: usize = 1;
    pub const MAX_SLIPPAGE_BPS: usize = 2;
    pub const N_MINTS: usize = 4;
    pub const PER_TRADE: usize = 5;
    pub const DAILY: usize = 13;
    pub const EXPIRES_AT: usize = 21;
    pub const MINTS: usize = 29;
    pub const MAX_LEN: usize = MINTS + 32 * super::MAX_MINTS;
    pub const MODE_ALLOWLIST: u8 = 0;
    pub const MODE_ANY: u8 = 1;
    pub const fn len(n_mints: usize) -> usize {
        MINTS + 32 * n_mints
    }
}

/// SPL Token / Token-2022 account base layout.
pub mod token_acc {
    pub const LEN: usize = 165;
    pub const MINT: usize = 0;
    pub const OWNER: usize = 32;
    pub const AMOUNT: usize = 64;
    pub const DELEGATE_TAG: usize = 72;
    pub const STATE: usize = 108;
    pub const CLOSE_AUTH_TAG: usize = 129;
}

/// Custom error codes (`ProgramError::Custom`).
pub mod err {
    pub const BAD_INSTRUCTION: u32 = 1;
    pub const BAD_ACCOUNT: u32 = 2;
    pub const NOT_SIGNER: u32 = 3;
    pub const UNAUTHORIZED: u32 = 4;
    pub const PAUSED: u32 = 5;
    pub const BAD_STRUCTURE: u32 = 6;
    pub const BAD_SIG_LEN: u32 = 7;
    pub const GUARDIAN_REQUIRED: u32 = 8;
    pub const LEAF_USED: u32 = 9;
    pub const LEAF_OUT_OF_RANGE: u32 = 10;
    pub const LEAF_NOT_RESERVED: u32 = 11;
    pub const BAD_OFFSET: u32 = 12;
    pub const BUFFER_MISMATCH: u32 = 13;
    pub const MESSAGE_MISMATCH: u32 = 14;
    pub const BAD_SIGNATURE: u32 = 15;
    pub const INSUFFICIENT_FUNDS: u32 = 16;
    pub const BAD_MINT: u32 = 17;
    pub const BAD_TOKEN_PROGRAM: u32 = 18;
    pub const UNSUPPORTED_SCHEME: u32 = 19;
    pub const BAD_RULES: u32 = 20;
    pub const SESSION_EXPIRED: u32 = 21;
    pub const ROUTE_NOT_ALLOWED: u32 = 22;
    pub const TOKEN_NOT_ALLOWED: u32 = 23;
    pub const PER_TRADE_LIMIT: u32 = 24;
    pub const DAILY_LIMIT: u32 = 25;
    pub const SLIPPAGE: u32 = 26;
    pub const FEE_TOO_HIGH: u32 = 27;
    pub const FOREIGN_VAULT_ACCOUNT: u32 = 28;
    pub const OVERSPENT: u32 = 29;
    pub const TOKEN_ACCOUNT_TAMPERED: u32 = 30;
    pub const BAD_PDA: u32 = 31;
    pub const MATH: u32 = 32;
}

/// Vault id = sha256("enshrinc:vault:v1" ‖ pubkey ‖ guardian ‖ shape ‖ depth). Binding all
/// four into the PDA means nobody can pre-create a user's vault with another guardian.
pub fn vault_id(pk: &[u8; 48], guardian: &[u8; 32], shape: u8, depth: u8) -> [u8; 32] {
    sha256v(&[b"enshrinc:vault:v1", pk, guardian, &[shape, depth]])
}

/// Longest `params` of any action: session key + full rules.
pub const MAX_PARAMS: usize = 32 + rules::MAX_LEN;
pub const MSG_HDR: usize = 32 + 32 + 1 + 8;

/// Write the exact bytes a SHRINCS key signs for an action into `out`; returns its length.
/// `program_id ‖ vault ‖ action ‖ nonce(u64 LE) ‖ params`
pub fn action_message(
    out: &mut [u8; MSG_HDR + MAX_PARAMS],
    program_id: &[u8; 32],
    vault: &[u8; 32],
    action: u8,
    nonce: u64,
    params: &[&[u8]],
) -> Option<usize> {
    out[..32].copy_from_slice(program_id);
    out[32..64].copy_from_slice(vault);
    out[64] = action;
    out[65..73].copy_from_slice(&nonce.to_le_bytes());
    let mut n = MSG_HDR;
    for p in params {
        let end = n.checked_add(p.len())?;
        if end > out.len() {
            return None;
        }
        out[n..end].copy_from_slice(p);
        n = end;
    }
    Some(n)
}

/// Validate a rules blob; returns its exact length.
pub fn check_rules(r: &[u8]) -> Option<usize> {
    if r.len() < rules::MINTS {
        return None;
    }
    let mode = r[rules::MODE];
    let routes = r[rules::ROUTES];
    let slip = u16::from_le_bytes([r[2], r[3]]);
    let n = r[rules::N_MINTS] as usize;
    let len = rules::len(n);
    let ok = mode <= rules::MODE_ANY
        && routes != 0
        && routes & !ROUTES_ALL == 0
        && slip <= 10_000
        && n <= MAX_MINTS
        && (mode == rules::MODE_ANY || n > 0)
        && r.len() == len;
    if ok {
        Some(len)
    } else {
        None
    }
}

#[inline(always)]
pub fn rd_u64(d: &[u8], o: usize) -> u64 {
    let mut b = [0u8; 8];
    b.copy_from_slice(&d[o..o + 8]);
    u64::from_le_bytes(b)
}

#[inline(always)]
pub fn rd_32(d: &[u8], o: usize) -> &[u8; 32] {
    d[o..o + 32].try_into().unwrap()
}

// ---- compile-time base58 ----
const fn b58(s: &str) -> [u8; 32] {
    const ALPHA: &[u8] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let s = s.as_bytes();
    let mut out = [0u8; 32];
    let mut i = 0;
    while i < s.len() {
        let mut v = 0usize;
        let mut found = false;
        let mut j = 0;
        while j < 58 {
            if ALPHA[j] == s[i] {
                v = j;
                found = true;
            }
            j += 1;
        }
        assert!(found, "bad base58");
        let mut carry = v;
        let mut k = 32;
        while k > 0 {
            k -= 1;
            carry += out[k] as usize * 58;
            out[k] = (carry & 0xff) as u8;
            carry >>= 8;
        }
        assert!(carry == 0, "base58 overflow");
        i += 1;
    }
    out
}

#[cfg(test)]
mod t {
    use super::*;
    #[test]
    fn b58_known() {
        assert_eq!(SYSTEM_PROGRAM, b58("11111111111111111111111111111111"));
        assert_eq!(TOKEN_PROGRAM[0], 6); // 06ddf6e1...
        assert_eq!(WSOL_MINT[0], 6);
        assert_eq!(WSOL_MINT[1], 0x9b);
    }
}
