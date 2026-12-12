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

/// Direct routes (pump.fun curve, PumpSwap): the program reads the venue's reserves before
/// the swap and rejects an execution worse than constant-product from those reserves,
/// less at most `VENUE_FEE_CAP_BPS` venue fees, less the key's max slippage.
/// 125 bps = the highest pump.fun fee tier for SOL-paired coins on both venues
/// (curve 95 protocol + 30 creator; PumpSwap 2 LP + 93 protocol + 30 creator).
/// If pump raises fees above this, direct trades fail closed (Jupiter still works).
pub const VENUE_FEE_CAP_BPS: u64 = 125;

/// pump.fun bonding curve: trade instructions accepted on `ROUTE_PUMP_FUN` (v3, 17 accounts:
/// 1 base_mint, 2 quote_mint, 5 bonding_curve, 8 user), and the `BondingCurve` layout.
pub mod pump {
    pub const BUY_V3: [u8; 8] = [7, 5, 29, 196, 245, 23, 101, 80];
    pub const BUY_EXACT_QUOTE_IN_V3: [u8; 8] = [225, 247, 80, 30, 213, 179, 132, 136];
    pub const SELL_V3: [u8; 8] = [28, 146, 222, 119, 38, 196, 105, 213];
    pub const N_ACCOUNTS: usize = 17;
    pub const A_BASE_MINT: usize = 1;
    pub const A_QUOTE_MINT: usize = 2;
    pub const A_CURVE: usize = 5;
    pub const A_USER: usize = 8;
    pub const CURVE_DISC: [u8; 8] = [23, 183, 248, 55, 96, 216, 172, 96];
    pub const VIRTUAL_TOKEN: usize = 8;
    pub const VIRTUAL_QUOTE: usize = 16;
    pub const COMPLETE: usize = 48;
    /// `Pubkey::default()` for SOL-paired coins.
    pub const QUOTE_MINT: usize = 83;
}

/// PumpSwap: v1 (`buy`, `buy_exact_quote_in`, `sell`) and v2 trades share the first nine
/// accounts: 0 pool, 1 user, 3 base_mint, 4 quote_mint, 5 user_base, 6 user_quote,
/// 7 pool_base_token_account, 8 pool_quote_token_account.
pub mod amm {
    pub const BUY: [u8; 8] = [102, 6, 61, 18, 1, 218, 235, 234];
    pub const BUY_EXACT_QUOTE_IN: [u8; 8] = [198, 46, 21, 82, 180, 217, 232, 112];
    pub const SELL: [u8; 8] = [51, 230, 133, 164, 1, 127, 131, 173];
    pub const BUY_V2: [u8; 8] = [184, 23, 238, 97, 103, 197, 211, 61];
    pub const BUY_EXACT_QUOTE_IN_V2: [u8; 8] = [194, 171, 28, 70, 104, 77, 91, 47];
    pub const SELL_V2: [u8; 8] = [93, 246, 130, 60, 231, 233, 64, 178];
    pub const MIN_ACCOUNTS: usize = 17;
    pub const A_POOL: usize = 0;
    pub const A_USER: usize = 1;
    pub const A_BASE_MINT: usize = 3;
    pub const A_QUOTE_MINT: usize = 4;
    pub const A_POOL_BASE: usize = 7;
    pub const A_POOL_QUOTE: usize = 8;
    pub const POOL_DISC: [u8; 8] = [241, 154, 109, 4, 17, 177, 109, 188];
    pub const BASE_MINT: usize = 43;
    pub const QUOTE_MINT: usize = 75;
    pub const POOL_BASE: usize = 139;
    pub const POOL_QUOTE: usize = 171;
    /// i128, signed; pools written before the field existed are shorter (read as 0).
    /// Effective quote reserves = pool_quote_token_account.amount + this.
    pub const VIRTUAL_QUOTE: usize = 245;
}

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
    // Enshrinc Launch
    pub const LAUNCH_CREATE: u8 = 13;
    pub const LAUNCH_TIGHTEN: u8 = 14;
    pub const LAUNCH_CLAIM: u8 = 15;
    pub const LAUNCH_ADMIN: u8 = 16;
    pub const BUYBACK_BURN: u8 = 17;
    // Lend your bag
    pub const MANDATE_CREATE: u8 = 18;
    pub const MANDATE_SETTLE: u8 = 19;
    pub const MANDATE_CLOSE: u8 = 20;
    pub const MANDATE_SWEEP: u8 = 21;
    // Stealth
    pub const STEALTH_SET: u8 = 22;
    pub const STEALTH_FUND: u8 = 23;
    pub const STEALTH_COLLECT: u8 = 24;
    pub const STEALTH_WITHDRAW: u8 = 25;
    // Inheritance (dead man's switch)
    pub const INHERIT_SET: u8 = 26;
    pub const INHERIT_CANCEL: u8 = 27;
    pub const INHERIT_ALIVE: u8 = 28;
    pub const INHERIT_PING: u8 = 29;
    pub const INHERIT_CLAIM: u8 = 30;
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
    pub const CREATE_MANDATE: u8 = 6;
    /// params: sub_wallet, recipient, amount u64
    pub const STEALTH_WITHDRAW_SOL: u8 = 7;
    /// params: sub_wallet, mint, destination, amount u64
    pub const STEALTH_WITHDRAW_SPL: u8 = 8;
    /// params: the plan blob (`inherit::P_*`): heir, days u16, mode u8, n u8, mints[n]
    pub const INHERIT_SET: u8 = 9;
    /// params: none
    pub const INHERIT_CANCEL: u8 = 10;
    /// params: none ("I'm alive")
    pub const INHERIT_ALIVE: u8 = 11;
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
pub const DISC_LAUNCH: u8 = 5;
pub const DISC_LAUNCH_CFG: u8 = 6;
pub const DISC_MANDATE: u8 = 7;
pub const DISC_STEALTH: u8 = 8;
pub const DISC_INHERIT: u8 = 9;

// ---- PDA seeds ----
pub const SEED_CONFIG: &[u8] = b"config";
pub const SEED_VAULT: &[u8] = b"vault";
pub const SEED_SIGBUF: &[u8] = b"sigbuf";
pub const SEED_SESSION: &[u8] = b"session";
pub const SEED_WSOL: &[u8] = b"wsol";
pub const SEED_LAUNCH: &[u8] = b"launch";
pub const SEED_LAUNCH_CFG: &[u8] = b"launch_cfg";
pub const SEED_BUYBACK: &[u8] = b"buyback";
pub const SEED_BUYBACK_WSOL: &[u8] = b"buyback_wsol";
pub const SEED_MANDATE: &[u8] = b"mandate";
pub const SEED_STEALTH: &[u8] = b"stealth";
pub const SEED_INHERIT: &[u8] = b"inherit";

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
/// shrincs_pubkey(56..104) guardian(104..136) launches u8 (136) buyback_cap_bps u16 (138..140)
/// stealth u8 (140)
pub mod vault {
    pub const LEN: usize = 144;
    /// 1 = the owner switched Stealth on (guardian-signed): the relayer may move the vault's
    /// SOL into its own sub-wallets. Collecting back and withdrawing never depend on it.
    pub const STEALTH: usize = 140;
    /// 1 once the vault has launched a coin through Enshrinc Launch: from then on its
    /// `session_swap` and `withdraw_spl` carry the mint's launch PDA (see `launch`).
    pub const LAUNCHES: usize = 136;
    /// Highest buyback share the dev agreed to at launch (min over the vault's launches).
    pub const BUYBACK_CAP: usize = 138;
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

// ---------------- Enshrinc Launch ----------------

/// pump.fun `create_v2` (Token-2022 coin): accounts 0 mint (s,w), 2 bonding_curve, 5 user (payer).
pub mod pump_create {
    pub const DISC: [u8; 8] = [214, 144, 76, 236, 95, 139, 49, 180];
    pub const N_ACCOUNTS: usize = 16;
    pub const A_MINT: usize = 0;
    pub const A_CURVE: usize = 2;
    pub const A_USER: usize = 5;
    /// `BondingCurve.creator` and `is_mayhem_mode` offsets.
    pub const CREATOR: usize = 49;
    pub const MAYHEM: usize = 81;
    /// pump.fun `collect_creator_fee`: creator (w, s), creator_vault (w), system, event_authority, program.
    pub const COLLECT_FEE: [u8; 8] = [20, 22, 86, 123, 198, 28, 219, 132];
}

/// Hard cap on the share of a dev's creator fees that buys back $ENSHRINC (50%). The admin
/// sets the live share below it; a vault never pays more than it agreed to at launch.
pub const MAX_BUYBACK_BPS: u16 = 5_000;
/// Worst execution `buyback_burn` accepts vs the venue's reserve price.
pub const BUYBACK_SLIP_BPS: u16 = 300;

/// Launch: one per coin launched through Enshrinc, PDA ["launch", mint]. The dev's rules
/// bind only the launching vault and can only be tightened.
/// [disc, bump, no_withdraw, _pad, sell_bps u16, _pad2] vault(8..40) mint(40..72)
/// created_at i64 (72) day u64 (80) out_today u64 (88) out_total u64 (96)
pub mod launch {
    pub const LEN: usize = 104;
    pub const BUMP: usize = 1;
    pub const NO_WITHDRAW: usize = 2;
    pub const SELL_BPS: usize = 4;
    pub const VAULT: usize = 8;
    pub const MINT: usize = 40;
    pub const CREATED_AT: usize = 72;
    pub const DAY: usize = 80;
    pub const OUT_TODAY: usize = 88;
    pub const OUT_TOTAL: usize = 96;
}

/// Launch config, PDA ["launch_cfg"], admin-managed.
/// [disc, bump, buyback_bump, _pad, buyback_bps u16, _pad2] enshrinc_mint(8..40)
pub mod launch_cfg {
    pub const LEN: usize = 48;
    pub const BUMP: usize = 1;
    pub const BUYBACK_BUMP: usize = 2;
    pub const BPS: usize = 4;
    /// $ENSHRINC mint: zero until set, then fixed forever. Buyback SOL accrues meanwhile.
    pub const MINT: usize = 8;
}

/// Limit on what the launching vault may move out of its coin per UTC day, as bps of the
/// mint's current supply. Sells through `session_swap` and (if allowed) withdrawals share it.
pub fn launch_limit(supply: u64, sell_bps: u16) -> u64 {
    ((supply as u128 * sell_bps.min(10_000) as u128) / 10_000) as u64
}

// ---------------- Lend your bag ----------------

/// Most a mandate can give the trader: 50% of the profit above the high-water mark.
pub const MAX_SHARE_BPS: u16 = 5_000;
/// Open positions (mints) a mandate may hold at once.
pub const MAX_POSITIONS: usize = 8;

/// Mandate, PDA ["mandate", vault, trader_key]: a separate trading account funded from the
/// vault (amount + rent; rent payer = the vault). It starts with the session key layout (so `session_swap` runs on it unchanged:
/// rules, vault, key, rent payer, day, spent today, volume, trades), then:
/// payout(32) share_bps u16, closed u8, n_pos u8, _pad4, hwm u64, deposit u64, paid u64,
/// created_at i64, positions [MAX_POSITIONS][32].
/// Equity = lamports - rent. The trader's share is paid only when no position is open.
pub mod mandate {
    use super::session;
    pub const PAYOUT: usize = session::LEN; // 415
    pub const SHARE_BPS: usize = PAYOUT + 32;
    pub const CLOSED: usize = SHARE_BPS + 2;
    pub const N_POS: usize = CLOSED + 1;
    pub const HWM: usize = N_POS + 5;
    pub const DEPOSIT: usize = HWM + 8;
    pub const PAID: usize = DEPOSIT + 8;
    pub const CREATED_AT: usize = PAID + 8;
    pub const POS: usize = CREATED_AT + 8;
    pub const LEN: usize = POS + 32 * super::MAX_POSITIONS;
    /// Signed `params` of `CREATE_MANDATE`: key, payout, amount u64, share u16, then rules.
    pub const P_RULES: usize = 32 + 32 + 8 + 2;
}

/// Trader's share of `equity` above `hwm` (0 when not above).
pub fn mandate_due(equity: u64, hwm: u64, share_bps: u16) -> u64 {
    ((equity.saturating_sub(hwm) as u128 * share_bps.min(MAX_SHARE_BPS) as u128) / 10_000) as u64
}

// ---------------- Stealth ----------------

/// Stealth sub-wallet, PDA ["stealth", vault, index u8]: a trading account of the vault that
/// the vault's session keys trade from, so trades don't all come from one address.
/// Money gets in only from its vault (inside the program) and out only to its vault or by a
/// SHRINCS signature of the vault's key. [disc, bump, index, _pad5] vault(8..40)
pub mod stealth {
    pub const LEN: usize = 40;
    pub const BUMP: usize = 1;
    pub const INDEX: usize = 2;
    pub const VAULT: usize = 8;
}

// ---------------- Inheritance (dead man's switch) ----------------

/// Inactivity window bounds, days.
pub const INHERIT_MIN_DAYS: u16 = 30;
pub const INHERIT_MAX_DAYS: u16 = 365;

/// Inheritance plan, PDA ["inherit", vault], set by a SHRINCS signature of the vault's key.
/// [disc, bump, mode, n, executing, _pad, days u16] vault(8..40) heir(40..72)
/// last_active i64 (72) seen_nonce u64 (80) created_at i64 (88) assets[MAX_MINTS][32] (96..352)
///
/// Activity = the vault's SHRINCS nonce moving (only a verified SHRINCS signature moves it;
/// session keys and the guardian never do). `seen_nonce` is the nonce at `last_active`: when
/// `inherit_ping` / `inherit_claim` find a newer nonce they set `last_active = now` instead of
/// paying out. After `last_active + days` anyone may run `inherit_claim`; the first claim
/// sets `executing` and from then on the plan can't be changed or cancelled.
pub mod inherit {
    pub const LEN: usize = 96 + 32 * super::MAX_MINTS;
    pub const BUMP: usize = 1;
    pub const MODE: usize = 2;
    pub const N: usize = 3;
    pub const EXECUTING: usize = 4;
    pub const DAYS: usize = 6;
    pub const VAULT: usize = 8;
    pub const HEIR: usize = 40;
    pub const LAST_ACTIVE: usize = 72;
    pub const SEEN_NONCE: usize = 80;
    pub const CREATED_AT: usize = 88;
    pub const ASSETS: usize = 96;
    /// Everything: SOL and every token of the vault (and of its Stealth sub-wallets).
    pub const MODE_ALL: u8 = 0;
    /// Only the listed assets; native SOL is listed as the wSOL mint.
    pub const MODE_LIST: u8 = 1;
    /// Signed plan blob: heir(32) days u16 mode u8 n u8 assets[n].
    pub const P_DAYS: usize = 32;
    pub const P_MODE: usize = 34;
    pub const P_N: usize = 35;
    pub const P_ASSETS: usize = 36;
    pub const fn p_len(n: usize) -> usize {
        P_ASSETS + 32 * n
    }
    /// `inherit_claim` kind byte.
    pub const CLAIM_SOL: u8 = 0;
    pub const CLAIM_TOKEN: u8 = 1;
}

/// Validate a signed plan blob; returns its exact length.
pub fn check_inherit_plan(p: &[u8]) -> Option<usize> {
    if p.len() < inherit::P_ASSETS {
        return None;
    }
    let days = u16::from_le_bytes([p[inherit::P_DAYS], p[inherit::P_DAYS + 1]]);
    let (mode, n) = (p[inherit::P_MODE], p[inherit::P_N] as usize);
    let len = inherit::p_len(n);
    let ok = (INHERIT_MIN_DAYS..=INHERIT_MAX_DAYS).contains(&days)
        && p[..32] != [0u8; 32]
        && n <= MAX_MINTS
        && ((mode == inherit::MODE_ALL && n == 0) || (mode == inherit::MODE_LIST && n > 0))
        && p.len() == len;
    if ok {
        Some(len)
    } else {
        None
    }
}

/// Unix time from which `inherit_claim` pays out.
pub fn inherit_due_at(last_active: i64, days: u16) -> i64 {
    last_active.saturating_add(days as i64 * DAY)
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
    /// Direct route: unknown instruction, wrong venue account or unsupported pool/curve.
    pub const BAD_ROUTE: u32 = 33;
    /// Launch rules: token withdrawals are locked for this coin.
    pub const LAUNCH_LOCKED: u32 = 34;
    /// Launch rules: daily sell/withdraw limit reached.
    pub const LAUNCH_LIMIT: u32 = 35;
    /// Launch rules can only be tightened.
    pub const LAUNCH_LOOSEN: u32 = 36;
    /// Launch: the coin's creator isn't the vault (or the create instruction is wrong).
    pub const LAUNCH_BAD_COIN: u32 = 37;
    /// Mandate: positions are open (the trader's share is paid only from realized profit).
    pub const MANDATE_OPEN: u32 = 38;
    /// Mandate: no room for another open position.
    pub const MANDATE_FULL: u32 = 39;
    /// Mandate: closed (or, for a sweep, still open).
    pub const MANDATE_CLOSED: u32 = 40;
    /// Stealth is not switched on for this vault.
    pub const STEALTH_OFF: u32 = 41;
    /// Inheritance: the inactivity window hasn't passed yet.
    pub const INHERIT_NOT_DUE: u32 = 42;
    /// Inheritance: the plan is being executed (claims started), it can't change any more.
    pub const INHERIT_EXECUTING: u32 = 43;
    /// Inheritance: this asset isn't part of the plan.
    pub const INHERIT_ASSET: u32 = 44;
}

/// Vault id = sha256("enshrinc:vault:v1" ‖ pubkey ‖ guardian ‖ shape ‖ depth). Binding all
/// four into the PDA means nobody can pre-create a user's vault with another guardian.
pub fn vault_id(pk: &[u8; 48], guardian: &[u8; 32], shape: u8, depth: u8) -> [u8; 32] {
    sha256v(&[b"enshrinc:vault:v1", pk, guardian, &[shape, depth]])
}

/// Longest `params` of any action: a mandate (session key, payout, amount, share, full rules).
pub const MAX_PARAMS: usize = 32 + 32 + 8 + 2 + rules::MAX_LEN;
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

/// Direct-route reference output from the venue's pre-trade reserves: constant product
/// with the worst-case venue fee (`VENUE_FEE_CAP_BPS`, charged on top of the input for buys
/// and off the output for sells, as pump does). BUY: `amount_in` lamports -> tokens;
/// SELL: `amount_in` tokens -> lamports. Two lamports of slack absorb pump's fee rounding
/// (fees are rounded up), so an honest fill at the current price is never below this.
/// Relayers quote with the same function.
pub fn venue_ideal_out(sd: u8, sol_res: u64, tok_res: u64, amount_in: u64) -> u64 {
    let (sr, tr, a) = (sol_res as u128, tok_res as u128, amount_in as u128);
    let cap = VENUE_FEE_CAP_BPS as u128;
    if sd == side::BUY {
        let x = (a * 10_000 / (10_000 + cap)).saturating_sub(2);
        (tr * x / (sr + x).max(1)) as u64
    } else {
        let gross = sr * a / (tr + a).max(1);
        ((gross * (10_000 - cap) / 10_000) as u64).saturating_sub(2)
    }
}

/// Direct-route price rule. `sol_res`/`tok_res`: venue reserves read before the swap;
/// `sol_amt`/`tok_amt`: what actually moved in the vault (BUY: SOL spent, tokens received;
/// SELL: SOL received before the platform fee, tokens sold). The fill must be within the
/// key's max slippage of `venue_ideal_out` (one base unit of rounding tolerated).
pub fn venue_price_ok(sd: u8, sol_res: u64, tok_res: u64, sol_amt: u64, tok_amt: u64, slip_bps: u16) -> bool {
    if sol_res == 0 || tok_res == 0 {
        return false;
    }
    let keep = 10_000 - slip_bps.min(10_000) as u128;
    let (input, out) = if sd == side::BUY { (sol_amt, tok_amt) } else { (tok_amt, sol_amt) };
    let ideal = venue_ideal_out(sd, sol_res, tok_res, input) as u128;
    (out as u128 + 1) * 10_000 >= ideal * keep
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
    #[test]
    fn venue_price() {
        // 30 SOL / 1.073e15 token virtual reserves (fresh pump.fun curve), buy 1 SOL.
        let (sr, tr) = (30_000_000_000u64, 1_073_000_000_000_000u64);
        // pump's own math for 1 SOL in: fees (rounded up) on top, the rest into the curve
        let net = 1_000_000_000u128 - (1_000_000_000u128 * 125).div_ceil(10_125);
        let fair = (tr as u128 * net / (sr as u128 + net)) as u64;
        assert!(venue_ideal_out(side::BUY, sr, tr, 1_000_000_000) <= fair);
        assert!(venue_price_ok(side::BUY, sr, tr, 1_000_000_000, fair, 0));
        assert!(!venue_price_ok(side::BUY, sr, tr, 1_000_000_000, fair * 99 / 100, 50));
        assert!(venue_price_ok(side::BUY, sr, tr, 1_000_000_000, fair * 99 / 100, 100));
        // sell the same tokens back
        let gross = (sr as u128 * fair as u128 / (tr as u128 + fair as u128)) as u64;
        let out = gross - (gross * 125).div_ceil(10_000);
        assert!(venue_price_ok(side::SELL, sr, tr, out, fair, 0));
        assert!(!venue_price_ok(side::SELL, sr, tr, out / 2, fair, 4_000));
        assert!(venue_price_ok(side::SELL, sr, tr, out / 2, fair, 5_000));
        assert!(!venue_price_ok(side::BUY, 0, tr, 1, 1, 10_000));
    }
    #[test]
    fn inherit_plan_blob() {
        let mut p = [0u8; 36 + 64];
        p[0] = 7;
        p[32..34].copy_from_slice(&30u16.to_le_bytes());
        assert_eq!(check_inherit_plan(&p[..36]), Some(36));
        p[32..34].copy_from_slice(&29u16.to_le_bytes());
        assert_eq!(check_inherit_plan(&p[..36]), None);
        p[32..34].copy_from_slice(&366u16.to_le_bytes());
        assert_eq!(check_inherit_plan(&p[..36]), None);
        p[32..34].copy_from_slice(&365u16.to_le_bytes());
        p[34] = inherit::MODE_LIST;
        assert_eq!(check_inherit_plan(&p[..36]), None);
        p[35] = 2;
        assert_eq!(check_inherit_plan(&p), Some(100));
        assert_eq!(check_inherit_plan(&p[..68]), None);
        p[0] = 0;
        assert_eq!(check_inherit_plan(&p), None);
        assert_eq!(inherit_due_at(1_000, 30), 1_000 + 30 * DAY);
    }
}
