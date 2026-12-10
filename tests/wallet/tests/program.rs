//! `programs/enshrinc` (Pinocchio) on Mollusk (Agave 4.4 SVM).
//! Build first: `cargo build-sbf --arch v3` in programs/enshrinc and tests/mock_router.
//! Run: `cargo test --release -p wallet-tests --test program -- --nocapture --test-threads=1`.
//!
//! The mock router is loaded at the Jupiter v6 address and replays token ops given in its
//! instruction data, so one test can be an honest swap and the next a malicious router.

use enshrinc::{self as en, action, cfg_field, err, ix, rules, side};
use mollusk_svm::{
    program::{create_program_account_loader_v3, keyed_account_for_system_program},
    result::ProgramResult,
    Mollusk, MolluskContext,
};
use mollusk_svm_programs_token::token;
use sha2::{Digest, Sha256};
use shrincs_verify::{params::*, sign};
use solana_account::Account;
use solana_instruction::{AccountMeta, Instruction};
use solana_program_pack::Pack;
use solana_pubkey::Pubkey;
use spl_token_interface::state::{Account as TokenAccount, AccountState, Mint};
use std::collections::HashMap;

const PID: Pubkey = Pubkey::new_from_array([0x5a; 32]);
const SYSTEM: Pubkey = solana_pubkey::pubkey!("11111111111111111111111111111111");
const LOADER_V3: Pubkey = solana_pubkey::pubkey!("BPFLoaderUpgradeab1e11111111111111111111111");
const CHUNK: usize = 900;
const SOL: u64 = 1_000_000_000;

fn pk(b: [u8; 32]) -> Pubkey {
    Pubkey::new_from_array(b)
}
fn sha(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}
fn pda(seeds: &[&[u8]], prog: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(seeds, prog)
}
fn rent(len: usize) -> u64 {
    (len as u64 + 128) * 6960
}

struct Env {
    ctx: MolluskContext<HashMap<Pubkey, Account>>,
    admin: Pubkey,
    treasury: Pubkey,
    relayer: Pubkey,
    config: Pubkey,
}

type R = Result<(), String>;

impl Env {
    fn new() -> Env {
        let base = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
        let elf = std::fs::read(format!("{base}/programs/enshrinc/target/deploy/enshrinc.so")).expect("build programs/enshrinc first");
        let mock = std::fs::read(format!("{base}/tests/mock_router/target/deploy/mock_router.so")).expect("build tests/mock_router first");
        let mut m = Mollusk::default();
        m.add_program_with_loader_and_elf(&PID, &LOADER_V3, &elf);
        m.add_program_with_loader_and_elf(&pk(en::JUPITER_V6), &LOADER_V3, &mock);
        token::add_program(&mut m);
        m.compute_budget.compute_unit_limit = 1_400_000;
        m.sysvars.clock.unix_timestamp = 1_800_000_000;
        let mut store = HashMap::new();
        let (sk, sa) = keyed_account_for_system_program();
        store.insert(sk, sa);
        let (tk, ta) = token::keyed_account();
        store.insert(tk, ta);
        store.insert(PID, create_program_account_loader_v3(&PID));
        store.insert(pk(en::JUPITER_V6), create_program_account_loader_v3(&pk(en::JUPITER_V6)));
        store.insert(
            pk(en::WSOL_MINT),
            token::create_account_for_mint(Mint { mint_authority: None.into(), supply: 0, decimals: 9, is_initialized: true, freeze_authority: None.into() }),
        );
        let ctx = m.with_context(store);
        let e = Env {
            ctx,
            admin: Pubkey::new_unique(),
            treasury: Pubkey::new_unique(),
            relayer: Pubkey::new_unique(),
            config: pda(&[en::SEED_CONFIG], &PID).0,
        };
        e.fund(&pk(en::DEPLOYER), 10 * SOL);
        e.fund(&e.relayer, 100 * SOL);
        e.fund(&e.treasury, rent(0));
        e.fund(&e.admin, SOL);
        e.ok(&e.init_config_ix(&pk(en::DEPLOYER)), "init_config");
        e
    }
    fn fund(&self, k: &Pubkey, lamports: u64) {
        let mut st = self.ctx.account_store.borrow_mut();
        st.entry(*k).or_insert_with(|| Account { owner: SYSTEM, ..Default::default() }).lamports += lamports;
    }
    fn put(&self, k: &Pubkey, a: Account) {
        self.ctx.account_store.borrow_mut().insert(*k, a);
    }
    fn acc(&self, k: &Pubkey) -> Account {
        self.ctx.account_store.borrow().get(k).cloned().unwrap_or_default()
    }
    fn lamports(&self, k: &Pubkey) -> u64 {
        self.acc(k).lamports
    }
    fn tok(&self, k: &Pubkey) -> u64 {
        TokenAccount::unpack(&self.acc(k).data).unwrap().amount
    }
    fn run(&self, i: &Instruction) -> (R, u64) {
        let r = self.ctx.process_instruction(i);
        let res = match &r.program_result {
            ProgramResult::Success => Ok(()),
            e => Err(format!("{e:?}")),
        };
        (res, r.compute_units_consumed)
    }
    fn ok(&self, i: &Instruction, what: &str) -> u64 {
        let (r, cu) = self.run(i);
        r.unwrap_or_else(|e| panic!("{what}: {e}"));
        cu
    }
    fn set_time(&mut self, t: i64) {
        self.ctx.mollusk.sysvars.clock.unix_timestamp = t;
    }
    fn init_config_ix(&self, payer: &Pubkey) -> Instruction {
        let mut d = vec![ix::INIT_CONFIG];
        d.extend_from_slice(self.admin.as_ref());
        d.extend_from_slice(self.treasury.as_ref());
        d.extend_from_slice(self.relayer.as_ref());
        Instruction {
            program_id: PID,
            accounts: vec![AccountMeta::new(*payer, true), AccountMeta::new(self.config, false), AccountMeta::new_readonly(SYSTEM, false)],
            data: d,
        }
    }
    fn set_config_ix(&self, signer: &Pubkey, field: u8, v: [u8; 32]) -> Instruction {
        let mut d = vec![ix::SET_CONFIG, field];
        d.extend_from_slice(&v);
        Instruction { program_id: PID, accounts: vec![AccountMeta::new_readonly(*signer, true), AccountMeta::new(self.config, false)], data: d }
    }
    fn pause(&self, on: bool) {
        let mut v = [0u8; 32];
        v[0] = on as u8;
        self.ok(&self.set_config_ix(&self.admin, cfg_field::PAUSED, v), "pause");
    }
    fn mint(&self, decimals: u8) -> Pubkey {
        let m = Pubkey::new_unique();
        self.put(&m, token::create_account_for_mint(Mint { mint_authority: None.into(), supply: 1 << 50, decimals, is_initialized: true, freeze_authority: None.into() }));
        m
    }
    fn token_acc(&self, mint: &Pubkey, owner: &Pubkey, amount: u64) -> Pubkey {
        let k = Pubkey::new_unique();
        self.put(
            &k,
            token::create_account_for_token_account(TokenAccount {
                mint: *mint,
                owner: *owner,
                amount,
                delegate: None.into(),
                state: AccountState::Initialized,
                is_native: None.into(),
                delegated_amount: 0,
                close_authority: None.into(),
            }),
        );
        k
    }
    fn wsol_acc(&self, owner: &Pubkey, amount: u64) -> Pubkey {
        let k = Pubkey::new_unique();
        let r = rent(165);
        let mut a = token::create_account_for_token_account(TokenAccount {
            mint: pk(en::WSOL_MINT),
            owner: *owner,
            amount,
            delegate: None.into(),
            state: AccountState::Initialized,
            is_native: Some(r).into(),
            delegated_amount: 0,
            close_authority: None.into(),
        });
        a.lamports = r + amount;
        self.put(&k, a);
        k
    }
}

fn expect_err(r: (R, u64), code: u32, what: &str) {
    let e = r.0.expect_err(&format!("{what}: expected failure"));
    assert!(e.contains(&format!("Custom({code})")), "{what}: expected Custom({code}), got {e}");
    println!("  rejected as expected: {what} -> {code}");
}
fn expect_fail(r: (R, u64), what: &str) {
    let e = r.0.expect_err(&format!("{what}: expected failure"));
    println!("  rejected as expected: {what} -> {e}");
}

struct Wallet {
    sk: [u8; 82],
    pubkey: [u8; 48],
    guardian: Pubkey,
    vault: Pubkey,
}

impl Wallet {
    fn new(e: &Env, seed_byte: u8, shape: u8, depth: u8) -> Wallet {
        let (sk, pubkey) = sign::keygen(&[seed_byte; 48], shape, depth).unwrap();
        let guardian = Pubkey::new_unique();
        e.fund(&guardian, SOL);
        let id = en::vault_id(&pubkey, &guardian.to_bytes(), shape, depth);
        let vault = pda(&[en::SEED_VAULT, &id], &PID).0;
        let w = Wallet { sk, pubkey, guardian, vault };
        let cu = e.ok(&w.create_ix(e, shape, depth), "create_vault");
        println!("create_vault: {cu} CU");
        w
    }
    fn create_ix(&self, e: &Env, shape: u8, depth: u8) -> Instruction {
        let mut d = vec![ix::CREATE_VAULT];
        d.extend_from_slice(&self.pubkey);
        d.extend_from_slice(&[shape, depth]);
        Instruction {
            program_id: PID,
            accounts: vec![
                AccountMeta::new(e.relayer, true),
                AccountMeta::new(self.vault, false),
                AccountMeta::new_readonly(self.guardian, false),
                AccountMeta::new_readonly(e.config, false),
                AccountMeta::new_readonly(SYSTEM, false),
            ],
            data: d,
        }
    }
    fn data(&self, e: &Env) -> Vec<u8> {
        e.acc(&self.vault).data
    }
    fn nonce(&self, e: &Env) -> u64 {
        en::rd_u64(&self.data(e), en::vault::NONCE)
    }
    fn next_leaf(&self, e: &Env) -> u64 {
        en::rd_u64(&self.data(e), en::vault::NEXT_LEAF)
    }
    fn sigbuf(&self, authority: &Pubkey) -> Pubkey {
        pda(&[en::SEED_SIGBUF, self.vault.as_ref(), authority.as_ref()], &PID).0
    }
    fn msg(&self, act: u8, nonce: u64, params: &[&[u8]]) -> Vec<u8> {
        let mut m = [0u8; en::MSG_HDR + en::MAX_PARAMS];
        let n = en::action_message(&mut m, &PID.to_bytes(), &self.vault.to_bytes(), act, nonce, params).unwrap();
        m[..n].to_vec()
    }
    fn open_ix(&self, authority: &Pubkey, msg_hash: [u8; 32], sig_len: u32, leaf: Option<u64>, guardian: Option<Pubkey>) -> Instruction {
        let mut d = vec![ix::OPEN_SIG_BUFFER];
        d.extend_from_slice(&msg_hash);
        d.extend_from_slice(&sig_len.to_le_bytes());
        d.push(leaf.is_some() as u8);
        d.extend_from_slice(&leaf.unwrap_or(0).to_le_bytes());
        let mut accounts = vec![
            AccountMeta::new(*authority, true),
            AccountMeta::new(self.vault, false),
            AccountMeta::new(self.sigbuf(authority), false),
            AccountMeta::new_readonly(SYSTEM, false),
        ];
        if let Some(g) = guardian {
            accounts.push(AccountMeta::new_readonly(g, true));
        }
        Instruction { program_id: PID, accounts, data: d }
    }
    fn write_ixs(&self, authority: &Pubkey, sig: &[u8]) -> Vec<Instruction> {
        sig.chunks(CHUNK)
            .enumerate()
            .map(|(i, ch)| {
                let mut d = vec![ix::WRITE_SIG_BUFFER];
                d.extend_from_slice(&((i * CHUNK) as u32).to_le_bytes());
                d.extend_from_slice(ch);
                Instruction {
                    program_id: PID,
                    accounts: vec![AccountMeta::new_readonly(*authority, true), AccountMeta::new(self.sigbuf(authority), false)],
                    data: d,
                }
            })
            .collect()
    }
    /// Reserve (stateful) → sign in "browser" → upload. Signs with `signer_sk` (to test foreign keys).
    fn prepare_with(&self, e: &Env, signer_sk: &[u8; 82], authority: &Pubkey, act: u8, params: &[&[u8]], leaf: Option<u64>) {
        let msg = self.msg(act, self.nonce(e), params);
        let sig = sign::sign(&msg, en::DOMAIN, signer_sk, leaf, None).unwrap();
        e.ok(&self.open_ix(authority, sha(&[&msg]), sig.len() as u32, leaf, leaf.map(|_| self.guardian)), "open_sig_buffer");
        for w in self.write_ixs(authority, &sig) {
            e.ok(&w, "write_sig_buffer");
        }
    }
    fn prepare(&self, e: &Env, authority: &Pubkey, act: u8, params: &[&[u8]], leaf: Option<u64>) {
        self.prepare_with(e, &self.sk.clone(), authority, act, params, leaf)
    }
    fn withdraw_sol_ix(&self, authority: &Pubkey, to: &Pubkey, amount: u64) -> Instruction {
        let mut d = vec![ix::WITHDRAW_SOL];
        d.extend_from_slice(&amount.to_le_bytes());
        Instruction {
            program_id: PID,
            accounts: vec![
                AccountMeta::new(self.vault, false),
                AccountMeta::new(self.sigbuf(authority), false),
                AccountMeta::new(*authority, false),
                AccountMeta::new(*to, false),
            ],
            data: d,
        }
    }
    fn withdraw_sol(&self, e: &Env, to: &Pubkey, amount: u64, leaf: Option<u64>) -> (R, u64) {
        self.prepare(e, &e.relayer, action::WITHDRAW_SOL, &[to.as_ref(), &amount.to_le_bytes()], leaf);
        e.run(&self.withdraw_sol_ix(&e.relayer, to, amount))
    }
    fn withdraw_spl_ix(&self, authority: &Pubkey, from: &Pubkey, mint: &Pubkey, to: &Pubkey, amount: u64) -> Instruction {
        let mut d = vec![ix::WITHDRAW_SPL];
        d.extend_from_slice(&amount.to_le_bytes());
        Instruction {
            program_id: PID,
            accounts: vec![
                AccountMeta::new(self.vault, false),
                AccountMeta::new(self.sigbuf(authority), false),
                AccountMeta::new(*authority, false),
                AccountMeta::new(*from, false),
                AccountMeta::new_readonly(*mint, false),
                AccountMeta::new(*to, false),
                AccountMeta::new_readonly(pk(en::TOKEN_PROGRAM), false),
            ],
            data: d,
        }
    }
    fn session(&self, key: &Pubkey) -> Pubkey {
        pda(&[en::SEED_SESSION, self.vault.as_ref(), key.as_ref()], &PID).0
    }
    fn create_session_ix(&self, authority: &Pubkey, key: &Pubkey, r: &[u8]) -> Instruction {
        let mut d = vec![ix::CREATE_SESSION];
        d.extend_from_slice(key.as_ref());
        d.extend_from_slice(r);
        Instruction {
            program_id: PID,
            accounts: vec![
                AccountMeta::new(self.vault, false),
                AccountMeta::new(self.sigbuf(authority), false),
                AccountMeta::new(*authority, true),
                AccountMeta::new(self.session(key), false),
                AccountMeta::new_readonly(SYSTEM, false),
            ],
            data: d,
        }
    }
    fn create_session(&self, e: &Env, key: &Pubkey, r: &[u8]) {
        let mut p = key.to_bytes().to_vec();
        p.extend_from_slice(r);
        self.prepare(e, &e.relayer, action::CREATE_SESSION, &[&p], None);
        let cu = e.ok(&self.create_session_ix(&e.relayer, key, r), "create_session");
        println!("create_session: {cu} CU");
    }
    fn update_session_ix(&self, authority: &Pubkey, key: &Pubkey, r: &[u8]) -> Instruction {
        let mut d = vec![ix::UPDATE_SESSION];
        d.extend_from_slice(r);
        Instruction {
            program_id: PID,
            accounts: vec![
                AccountMeta::new(self.vault, false),
                AccountMeta::new(self.sigbuf(authority), false),
                AccountMeta::new(*authority, false),
                AccountMeta::new(self.session(key), false),
            ],
            data: d,
        }
    }
    fn revoke_guardian_ix(&self, signer: &Pubkey, key: &Pubkey, dest: &Pubkey) -> Instruction {
        Instruction {
            program_id: PID,
            accounts: vec![
                AccountMeta::new_readonly(*signer, true),
                AccountMeta::new_readonly(self.vault, false),
                AccountMeta::new(self.session(key), false),
                AccountMeta::new(*dest, false),
            ],
            data: vec![ix::REVOKE_SESSION_GUARDIAN],
        }
    }
    fn revoke_ix(&self, authority: &Pubkey, key: &Pubkey, dest: &Pubkey) -> Instruction {
        Instruction {
            program_id: PID,
            accounts: vec![
                AccountMeta::new(self.vault, false),
                AccountMeta::new(self.sigbuf(authority), false),
                AccountMeta::new(*authority, false),
                AccountMeta::new(self.session(key), false),
                AccountMeta::new(*dest, false),
            ],
            data: vec![ix::REVOKE_SESSION],
        }
    }
}

fn rules_blob(mode: u8, routes: u8, slip: u16, per_trade: u64, daily: u64, expires: i64, mints: &[Pubkey]) -> Vec<u8> {
    let mut r = vec![mode, routes];
    r.extend_from_slice(&slip.to_le_bytes());
    r.push(mints.len() as u8);
    r.extend_from_slice(&per_trade.to_le_bytes());
    r.extend_from_slice(&daily.to_le_bytes());
    r.extend_from_slice(&expires.to_le_bytes());
    for m in mints {
        r.extend_from_slice(m.as_ref());
    }
    r
}

// ---------------------------------------------------------------------------
// Swap fixture: a vault with SOL + a token account, a session key, a mock pool.
// ---------------------------------------------------------------------------

struct Swap {
    w: Wallet,
    key: Pubkey,
    mint: Pubkey,
    vtok: Pubkey,
    pool_wsol: Pubkey,
    pool_tok: Pubkey,
    pool_auth: (Pubkey, u8),
    thief: Pubkey,
    thief_tok: Pubkey,
    wsol: (Pubkey, u8),
}

#[derive(Clone, Copy)]
struct SwapArgs {
    side: u8,
    route: u8,
    fee_bps: u16,
    amount_in: u64,
    min_out: u64,
    quote_out: u64,
}

const T_ROUTE: usize = 0; // route account indexes for the mock router ops
const R_TP: u8 = 0;
const R_VAULT: u8 = 1;
const R_WSOL: u8 = 2;
const R_VTOK: u8 = 3;
const R_POOL_WSOL: u8 = 4;
const R_POOL_TOK: u8 = 5;
const R_POOL_AUTH: u8 = 6;
const R_THIEF: u8 = 7;
const R_THIEF_TOK: u8 = 8;

fn op_transfer(from: u8, to: u8, auth: u8, amount: u64, pda_bump: Option<u8>) -> Vec<u8> {
    let mut v = vec![1, from, to, auth];
    v.extend_from_slice(&amount.to_le_bytes());
    v.push(pda_bump.is_some() as u8);
    v.push(pda_bump.unwrap_or(0));
    v
}

impl Swap {
    fn new(e: &Env, r: &[u8], mint: Option<Pubkey>) -> Swap {
        let w = Wallet::new(e, 0x51, FXMSS_SHAPE_BALANCED, 4);
        e.fund(&w.vault, 10 * SOL);
        let mint = mint.unwrap_or_else(|| e.mint(6));
        let key = Pubkey::new_unique();
        w.create_session(e, &key, r);
        let vtok = e.token_acc(&mint, &w.vault, 0);
        let pool_auth = pda(&[b"pool"], &pk(en::JUPITER_V6));
        let pool_wsol = e.wsol_acc(&pool_auth.0, 1000 * SOL);
        let pool_tok = e.token_acc(&mint, &pool_auth.0, 1 << 40);
        let thief = Pubkey::new_unique();
        e.fund(&thief, SOL);
        let thief_tok = e.token_acc(&mint, &thief, 0);
        let wsol = pda(&[en::SEED_WSOL, w.vault.as_ref()], &PID);
        Swap { w, key, mint, vtok, pool_wsol, pool_tok, pool_auth, thief, thief_tok, wsol }
    }
    fn route_accounts(&self, extra: &[AccountMeta]) -> Vec<AccountMeta> {
        let mut v = vec![
            AccountMeta::new_readonly(pk(en::TOKEN_PROGRAM), false),
            AccountMeta::new(self.w.vault, false),
            AccountMeta::new(self.wsol.0, false),
            AccountMeta::new(self.vtok, false),
            AccountMeta::new(self.pool_wsol, false),
            AccountMeta::new(self.pool_tok, false),
            AccountMeta::new_readonly(self.pool_auth.0, false),
            AccountMeta::new(self.thief, false),
            AccountMeta::new(self.thief_tok, false),
        ];
        v.extend_from_slice(extra);
        v
    }
    fn ix(&self, e: &Env, a: SwapArgs, ops: &[u8], extra: &[AccountMeta]) -> Instruction {
        self.ix_custom(e, a, ops, extra, |_| {})
    }
    fn ix_custom(&self, e: &Env, a: SwapArgs, ops: &[u8], extra: &[AccountMeta], f: impl FnOnce(&mut Vec<AccountMeta>)) -> Instruction {
        let mut d = vec![ix::SESSION_SWAP, a.side, a.route];
        d.extend_from_slice(&a.fee_bps.to_le_bytes());
        d.extend_from_slice(&a.amount_in.to_le_bytes());
        d.extend_from_slice(&a.min_out.to_le_bytes());
        d.extend_from_slice(&a.quote_out.to_le_bytes());
        d.push(self.wsol.1);
        d.extend_from_slice(ops);
        let mut accounts = vec![
            AccountMeta::new_readonly(self.key, true),
            AccountMeta::new(e.relayer, true),
            AccountMeta::new_readonly(e.config, false),
            AccountMeta::new(self.w.vault, false),
            AccountMeta::new(self.w.session(&self.key), false),
            AccountMeta::new(self.wsol.0, false),
            AccountMeta::new_readonly(pk(en::WSOL_MINT), false),
            AccountMeta::new(self.vtok, false),
            AccountMeta::new_readonly(self.mint, false),
            AccountMeta::new(e.treasury, false),
            AccountMeta::new_readonly(pk(en::TOKEN_PROGRAM), false),
            AccountMeta::new_readonly(SYSTEM, false),
            AccountMeta::new_readonly(pk(en::route_program(a.route).unwrap_or(en::JUPITER_V6)), false),
        ];
        accounts.extend(self.route_accounts(extra));
        f(&mut accounts);
        Instruction { program_id: PID, accounts, data: d }
    }
    /// Honest buy: `sol` from the vault's wSOL to the pool, `tokens` back to the vault.
    fn buy_ops(&self, sol: u64, tokens: u64) -> Vec<u8> {
        let mut o = op_transfer(R_WSOL, R_POOL_WSOL, R_VAULT, sol, None);
        o.extend(op_transfer(R_POOL_TOK, R_VTOK, R_POOL_AUTH, tokens, Some(self.pool_auth.1)));
        o
    }
    fn sell_ops(&self, tokens: u64, sol: u64) -> Vec<u8> {
        let mut o = op_transfer(R_VTOK, R_POOL_TOK, R_VAULT, tokens, None);
        o.extend(op_transfer(R_POOL_WSOL, R_WSOL, R_POOL_AUTH, sol, Some(self.pool_auth.1)));
        o
    }
}

fn buy(amount_in: u64, min_out: u64) -> SwapArgs {
    SwapArgs { side: side::BUY, route: en::ROUTE_JUPITER, fee_bps: 100, amount_in, min_out, quote_out: min_out }
}
fn sell(amount_in: u64, min_out: u64) -> SwapArgs {
    SwapArgs { side: side::SELL, route: en::ROUTE_JUPITER, fee_bps: 100, amount_in, min_out, quote_out: min_out }
}

const NOW: i64 = 1_800_000_000;

fn degen_rules() -> Vec<u8> {
    rules_blob(rules::MODE_ANY, en::ROUTES_ALL, 500, 2 * SOL, 3 * SOL, NOW + 86_400 * 7, &[])
}

// ===========================================================================
// Tests
// ===========================================================================

#[test]
fn program_size() {
    let len = std::fs::metadata(concat!(env!("CARGO_MANIFEST_DIR"), "/../../programs/enshrinc/target/deploy/enshrinc.so")).unwrap().len();
    println!("enshrinc.so = {len} bytes");
    assert!(len <= 150 * 1024, "program over the 150 KB budget");
}

#[test]
fn config_admin_only() {
    let e = Env::new();
    // second init (even by the deployer) fails; a stranger can't init
    expect_fail(e.run(&e.init_config_ix(&pk(en::DEPLOYER))), "init_config twice");
    let stranger = Pubkey::new_unique();
    e.fund(&stranger, SOL);
    expect_err(e.run(&e.init_config_ix(&stranger)), err::UNAUTHORIZED, "init_config by non-deployer");
    // only admin may change config
    expect_err(e.run(&e.set_config_ix(&stranger, cfg_field::PAUSED, [1; 32])), err::UNAUTHORIZED, "pause by stranger");
    e.ok(&e.set_config_ix(&e.admin, cfg_field::TREASURY, e.treasury.to_bytes()), "admin sets treasury");
    let mut ns = e.set_config_ix(&e.admin, cfg_field::PAUSED, [1; 32]);
    ns.accounts[0].is_signer = false;
    expect_err(e.run(&ns), err::NOT_SIGNER, "admin without signature");
}

#[test]
fn withdraw_sol_paths_and_cu() {
    let e = Env::new();
    let to = Pubkey::new_unique();
    e.fund(&to, rent(0));
    let w = Wallet::new(&e, 0x11, FXMSS_SHAPE_BALANCED, 12);
    e.fund(&w.vault, 5 * SOL);
    for leaf in [0u64, 1, 4095] {
        let before = e.lamports(&to);
        let (r, cu) = w.withdraw_sol(&e, &to, 1_000_000, Some(leaf));
        r.unwrap_or_else(|x| panic!("stateful leaf {leaf}: {x}"));
        assert_eq!(e.lamports(&to), before + 1_000_000);
        assert_eq!(w.next_leaf(&e), leaf + 1);
        println!("withdraw_sol stateful BXMSS-12 leaf #{leaf}: {cu} CU");
    }
    let (r, cu) = w.withdraw_sol(&e, &to, 7, None);
    r.expect("stateless");
    println!("withdraw_sol stateless: {cu} CU");
    assert_eq!(w.nonce(&e), 4);
    // can't go below rent
    let all = e.lamports(&w.vault);
    expect_err(w.withdraw_sol(&e, &to, all, None), err::INSUFFICIENT_FUNDS, "withdraw below rent");
}

#[test]
fn withdraw_works_while_paused() {
    let e = Env::new();
    let w = Wallet::new(&e, 0x12, FXMSS_SHAPE_BALANCED, 4);
    e.fund(&w.vault, SOL);
    e.pause(true);
    let to = Pubkey::new_unique();
    e.fund(&to, rent(0));
    w.withdraw_sol(&e, &to, 1000, Some(0)).0.expect("SHRINCS withdraw must work while paused");
    // and new vaults are blocked
    let (sk, pubkey) = sign::keygen(&[0x99; 48], FXMSS_SHAPE_BALANCED, 4).unwrap();
    let _ = sk;
    let g = Pubkey::new_unique();
    let id = en::vault_id(&pubkey, &g.to_bytes(), FXMSS_SHAPE_BALANCED, 4);
    let w2 = Wallet { sk, pubkey, guardian: g, vault: pda(&[en::SEED_VAULT, &id], &PID).0 };
    expect_err(e.run(&w2.create_ix(&e, FXMSS_SHAPE_BALANCED, 4)), err::PAUSED, "create_vault while paused");
    e.pause(false);
    e.ok(&w2.create_ix(&e, FXMSS_SHAPE_BALANCED, 4), "create_vault after unpause");
}

#[test]
fn withdraw_attacks() {
    let e = Env::new();
    let w = Wallet::new(&e, 0x13, FXMSS_SHAPE_BALANCED, 4);
    e.fund(&w.vault, 2 * SOL);
    let to = Pubkey::new_unique();
    let thief = Pubkey::new_unique();
    e.fund(&to, rent(0));
    e.fund(&thief, SOL);
    let amt = 100_000u64;
    let p = |r: &Pubkey, a: u64| [r.to_bytes().to_vec(), a.to_le_bytes().to_vec()].concat();

    // 1. no signature at all: empty buffer
    let msg = w.msg(action::WITHDRAW_SOL, w.nonce(&e), &[&p(&thief, amt)]);
    e.ok(&w.open_ix(&thief, sha(&[&msg]), 5777, None, None), "open");
    expect_err(e.run(&w.withdraw_sol_ix(&thief, &thief, amt)), err::BAD_SIGNATURE, "withdraw with empty buffer");
    e.ok(&close_buf_ix(&w, &thief), "close buf");

    // 2. foreign key signs
    let (other_sk, _) = sign::keygen(&[0x77; 48], FXMSS_SHAPE_BALANCED, 4).unwrap();
    w.prepare_with(&e, &other_sk, &thief, action::WITHDRAW_SOL, &[&p(&thief, amt)], None);
    expect_err(e.run(&w.withdraw_sol_ix(&thief, &thief, amt)), err::BAD_SIGNATURE, "foreign SHRINCS key");
    e.ok(&close_buf_ix(&w, &thief), "close buf");

    // 3. owner signs to `to`, attacker swaps recipient / amount
    w.prepare(&e, &e.relayer, action::WITHDRAW_SOL, &[&p(&to, amt)], Some(0));
    expect_err(e.run(&w.withdraw_sol_ix(&e.relayer, &thief, amt)), err::MESSAGE_MISMATCH, "recipient swapped");
    expect_err(e.run(&w.withdraw_sol_ix(&e.relayer, &to, amt * 10)), err::MESSAGE_MISMATCH, "amount changed");
    e.ok(&w.withdraw_sol_ix(&e.relayer, &to, amt), "honest withdraw");

    // 4. replay: same signature again (old nonce) -> message differs
    let old_msg = w.msg(action::WITHDRAW_SOL, 0, &[&p(&to, amt)]);
    let sig = sign::sign(&old_msg, en::DOMAIN, &w.sk, Some(0), None).unwrap();
    e.ok(&w.open_ix(&e.relayer, sha(&[&old_msg]), sig.len() as u32, None, None), "open replay");
    for x in w.write_ixs(&e.relayer, &sig) {
        e.ok(&x, "write");
    }
    expect_err(e.run(&w.withdraw_sol_ix(&e.relayer, &to, amt)), err::MESSAGE_MISMATCH, "replay of old signature");
    e.ok(&close_buf_ix(&w, &e.relayer), "close");

    // 5. stateful leaf reuse / without reservation / reservation without guardian
    let cur = w.msg(action::WITHDRAW_SOL, w.nonce(&e), &[&p(&to, amt)]);
    expect_err(e.run(&w.open_ix(&e.relayer, sha(&[&cur]), 725, Some(0), Some(w.guardian))), err::LEAF_USED, "reserve burned leaf");
    expect_err(e.run(&w.open_ix(&e.relayer, sha(&[&cur]), 725, Some(5), None)), err::GUARDIAN_REQUIRED, "reserve without guardian");
    let sig = sign::sign(&cur, en::DOMAIN, &w.sk, Some(3), None).unwrap();
    e.ok(&w.open_ix(&e.relayer, sha(&[&cur]), sig.len() as u32, None, None), "open without reservation");
    for x in w.write_ixs(&e.relayer, &sig) {
        e.ok(&x, "write");
    }
    expect_err(e.run(&w.withdraw_sol_ix(&e.relayer, &to, amt)), err::LEAF_NOT_RESERVED, "stateful sig on unreserved buffer");
    e.ok(&close_buf_ix(&w, &e.relayer), "close");

    // 6. corrupted signature
    let cur = w.msg(action::WITHDRAW_SOL, w.nonce(&e), &[&p(&to, amt)]);
    let mut sig = sign::sign(&cur, en::DOMAIN, &w.sk, None, None).unwrap();
    sig[100] ^= 1;
    e.ok(&w.open_ix(&e.relayer, sha(&[&cur]), sig.len() as u32, None, None), "open");
    for x in w.write_ixs(&e.relayer, &sig) {
        e.ok(&x, "write");
    }
    expect_err(e.run(&w.withdraw_sol_ix(&e.relayer, &to, amt)), err::BAD_SIGNATURE, "corrupted signature");
    // 7. thief writes into someone else's buffer
    let mut wx = w.write_ixs(&e.relayer, &[0u8; 10]).remove(0);
    wx.accounts[0] = AccountMeta::new_readonly(thief, true);
    expect_err(e.run(&wx), err::BUFFER_MISMATCH, "write into foreign buffer");
    e.ok(&close_buf_ix(&w, &e.relayer), "close");

    // 8. a signature for a different action can't be used as a withdrawal
    let key = Pubkey::new_unique();
    let r = degen_rules();
    let cs = [key.to_bytes().to_vec(), r.clone()].concat();
    w.prepare(&e, &e.relayer, action::CREATE_SESSION, &[&cs], None);
    expect_err(e.run(&w.withdraw_sol_ix(&e.relayer, &to, amt)), err::MESSAGE_MISMATCH, "session signature used as withdraw");
}

fn close_buf_ix(w: &Wallet, authority: &Pubkey) -> Instruction {
    Instruction {
        program_id: PID,
        accounts: vec![AccountMeta::new(*authority, true), AccountMeta::new(w.sigbuf(authority), false)],
        data: vec![ix::CLOSE_SIG_BUFFER],
    }
}

#[test]
fn withdraw_spl() {
    let e = Env::new();
    let w = Wallet::new(&e, 0x14, FXMSS_SHAPE_BALANCED, 4);
    e.fund(&w.vault, SOL);
    let mint = e.mint(6);
    let from = e.token_acc(&mint, &w.vault, 1_000_000);
    let to = e.token_acc(&mint, &Pubkey::new_unique(), 0);
    let thief = e.token_acc(&mint, &Pubkey::new_unique(), 0);
    let amt = 250_000u64;
    w.prepare(&e, &e.relayer, action::WITHDRAW_SPL, &[mint.as_ref(), to.as_ref(), &amt.to_le_bytes()], None);
    expect_err(e.run(&w.withdraw_spl_ix(&e.relayer, &from, &mint, &thief, amt)), err::MESSAGE_MISMATCH, "spl destination swapped");
    let cu = e.ok(&w.withdraw_spl_ix(&e.relayer, &from, &mint, &to, amt), "withdraw_spl");
    println!("withdraw_spl stateless: {cu} CU");
    assert_eq!(e.tok(&to), amt);
    assert_eq!(e.tok(&from), 1_000_000 - amt);
}

#[test]
fn session_lifecycle() {
    let e = Env::new();
    let w = Wallet::new(&e, 0x15, FXMSS_SHAPE_BALANCED, 4);
    e.fund(&w.vault, SOL);
    let key = Pubkey::new_unique();
    let r = degen_rules();
    // bad rules rejected
    let bad = rules_blob(rules::MODE_ALLOWLIST, en::ROUTE_JUPITER, 100, SOL, SOL, NOW + 100, &[]);
    let cs = [key.to_bytes().to_vec(), bad.clone()].concat();
    w.prepare(&e, &e.relayer, action::CREATE_SESSION, &[&cs], None);
    expect_err(e.run(&w.create_session_ix(&e.relayer, &key, &bad)), err::BAD_RULES, "allow-list with no mints");
    e.ok(&close_buf_ix(&w, &e.relayer), "close");
    // signature for other rules than submitted
    let cs = [key.to_bytes().to_vec(), r.clone()].concat();
    w.prepare(&e, &e.relayer, action::CREATE_SESSION, &[&cs], None);
    let looser = rules_blob(rules::MODE_ANY, en::ROUTES_ALL, 10_000, 100 * SOL, 100 * SOL, NOW + 999_999, &[]);
    expect_err(e.run(&w.create_session_ix(&e.relayer, &key, &looser)), err::MESSAGE_MISMATCH, "create session with other rules than signed");
    e.ok(&w.create_session_ix(&e.relayer, &key, &r), "create_session");
    let s = e.acc(&w.session(&key)).data;
    assert_eq!(&s[en::session::RULES..en::session::RULES + r.len()], &r[..]);

    // update requires SHRINCS: a foreign key can't
    let tighter = rules_blob(rules::MODE_ANY, en::ROUTE_JUPITER, 100, SOL / 10, SOL / 2, NOW + 3600, &[]);
    let (other_sk, _) = sign::keygen(&[0x78; 48], FXMSS_SHAPE_BALANCED, 4).unwrap();
    w.prepare_with(&e, &other_sk, &e.relayer, action::UPDATE_SESSION, &[key.as_ref(), &tighter], None);
    expect_err(e.run(&w.update_session_ix(&e.relayer, &key, &tighter)), err::BAD_SIGNATURE, "update with foreign key");
    e.ok(&close_buf_ix(&w, &e.relayer), "close");
    w.prepare(&e, &e.relayer, action::UPDATE_SESSION, &[key.as_ref(), &tighter], None);
    e.ok(&w.update_session_ix(&e.relayer, &key, &tighter), "update_session");
    assert_eq!(&e.acc(&w.session(&key)).data[en::session::RULES..en::session::RULES + tighter.len()], &tighter[..]);

    // revoke: random signer can't, guardian can
    let rando = Pubkey::new_unique();
    expect_err(e.run(&w.revoke_guardian_ix(&rando, &key, &e.relayer)), err::UNAUTHORIZED, "revoke by stranger");
    expect_err(e.run(&w.revoke_guardian_ix(&w.guardian, &key, &rando)), err::BAD_ACCOUNT, "revoke rent to stranger");
    let before = e.lamports(&e.relayer);
    e.ok(&w.revoke_guardian_ix(&w.guardian, &key, &e.relayer), "guardian revoke");
    assert!(e.lamports(&e.relayer) > before);
    assert_eq!(e.lamports(&w.session(&key)), 0);

    // SHRINCS revoke
    let key2 = Pubkey::new_unique();
    w.create_session(&e, &key2, &r);
    w.prepare(&e, &e.relayer, action::REVOKE_SESSION, &[key2.as_ref()], None);
    e.ok(&w.revoke_ix(&e.relayer, &key2, &e.relayer), "SHRINCS revoke");
    assert_eq!(e.lamports(&w.session(&key2)), 0);
}

#[test]
fn session_key_cannot_withdraw_or_manage() {
    let e = Env::new();
    let sw = Swap::new(&e, &degen_rules(), None);
    let w = &sw.w;
    // The session key as signer/authority of every SHRINCS instruction: no signature -> rejected.
    e.fund(&sw.key, SOL); // even if the thief funds it
    let msg = w.msg(action::WITHDRAW_SOL, w.nonce(&e), &[sw.thief.as_ref(), &SOL.to_le_bytes()]);
    e.ok(&w.open_ix(&sw.key, sha(&[&msg]), 5777, None, None), "open by session key");
    expect_err(e.run(&w.withdraw_sol_ix(&sw.key, &sw.thief, SOL)), err::BAD_SIGNATURE, "session key withdraws SOL");
    expect_err(e.run(&w.create_session_ix(&sw.key, &Pubkey::new_unique(), &degen_rules())), err::MESSAGE_MISMATCH, "session key creates a key");
    expect_err(e.run(&w.update_session_ix(&sw.key, &sw.key, &degen_rules())), err::MESSAGE_MISMATCH, "session key changes rules");
    expect_err(e.run(&w.withdraw_spl_ix(&sw.key, &sw.vtok, &sw.mint, &sw.thief_tok, 1)), err::MESSAGE_MISMATCH, "session key withdraws SPL");
    expect_err(e.run(&w.revoke_guardian_ix(&sw.key, &sw.key, &e.relayer)), err::UNAUTHORIZED, "session key as guardian");
    // a "swap" whose route sends the output to the thief is rejected
    let ops = {
        let mut o = op_transfer(R_WSOL, R_POOL_WSOL, R_VAULT, SOL, None);
        o.extend(op_transfer(R_POOL_TOK, R_THIEF_TOK, R_POOL_AUTH, 1_000_000, Some(sw.pool_auth.1)));
        o
    };
    expect_err(e.run(&sw.ix(&e, buy(SOL, 1), &ops, &[])), err::SLIPPAGE, "swap output routed to thief");
    // relayer / admin have no instruction that moves vault funds; config changes don't touch vaults
    let v0 = e.lamports(&w.vault);
    e.ok(&e.set_config_ix(&e.admin, cfg_field::TREASURY, sw.thief.to_bytes()), "admin moves treasury");
    assert_eq!(e.lamports(&w.vault), v0);
}

#[test]
fn swap_buy_and_sell_honest() {
    let e = Env::new();
    let sw = Swap::new(&e, &degen_rules(), None);
    let v0 = e.lamports(&sw.w.vault);
    let t0 = e.lamports(&e.treasury);
    let r0 = e.lamports(&e.relayer);
    let amount = SOL;
    let cu = e.ok(&sw.ix(&e, buy(amount, 5_000_000), &sw.buy_ops(amount, 5_000_000), &[]), "buy");
    println!("session_swap buy: {cu} CU");
    let fee = amount / 100;
    assert_eq!(e.lamports(&sw.w.vault), v0 - amount - fee, "vault paid amount + fee");
    assert_eq!(e.tok(&sw.vtok), 5_000_000, "tokens landed in the vault");
    assert_eq!(e.lamports(&e.treasury), t0 + fee, "fee to treasury");
    assert_eq!(e.lamports(&e.relayer), r0, "relayer got its temp rent back");
    assert_eq!(e.lamports(&sw.wsol.0), 0, "temp wSOL closed");
    let s = e.acc(&sw.w.session(&sw.key)).data;
    assert_eq!(en::rd_u64(&s, en::session::SPENT_TODAY), amount);

    // partial fill: router takes less than amount_in, the rest comes back
    let v1 = e.lamports(&sw.w.vault);
    e.ok(&sw.ix(&e, buy(SOL / 2, 1_000), &sw.buy_ops(SOL / 4, 1_000), &[]), "partial buy");
    assert_eq!(e.lamports(&sw.w.vault), v1 - SOL / 4 - SOL / 400, "unused wSOL returned, fee on what was spent");

    // sell
    let v2 = e.lamports(&sw.w.vault);
    let t2 = e.lamports(&e.treasury);
    let cu = e.ok(&sw.ix(&e, sell(4_000_000, SOL / 2), &sw.sell_ops(4_000_000, SOL / 2), &[]), "sell");
    println!("session_swap sell: {cu} CU");
    let fee = SOL / 2 / 100;
    assert_eq!(e.lamports(&sw.w.vault), v2 + SOL / 2 - fee);
    assert_eq!(e.lamports(&e.treasury), t2 + fee);
    assert_eq!(e.tok(&sw.vtok), 1_001_000);
    assert_eq!(e.lamports(&e.relayer), r0);
}

#[test]
fn swap_rules_enforced() {
    let mut e = Env::new();
    let listed = e.mint(6);
    let r = rules_blob(rules::MODE_ALLOWLIST, en::ROUTE_JUPITER, 300, SOL, SOL + SOL / 2, NOW + 86_400 * 3, &[listed]);
    let sw = Swap::new(&e, &r, Some(listed));
    let ops = sw.buy_ops(SOL, 1000);

    // wrong relayer (thief pays fees himself)
    let thief_relayer = sw.thief;
    let i = sw.ix_custom(&e, buy(SOL, 1000), &ops, &[], |a| a[1] = AccountMeta::new(thief_relayer, true));
    expect_err(e.run(&i), err::UNAUTHORIZED, "swap without our relayer");
    // session key didn't sign
    let i = sw.ix_custom(&e, buy(SOL, 1000), &ops, &[], |a| a[0].is_signer = false);
    expect_err(e.run(&i), err::NOT_SIGNER, "session key not signer");
    // a different (random) key
    let i = sw.ix_custom(&e, buy(SOL, 1000), &ops, &[], |a| a[0] = AccountMeta::new_readonly(Pubkey::new_unique(), true));
    expect_err(e.run(&i), err::UNAUTHORIZED, "unknown session key");
    // over per-trade limit
    expect_err(e.run(&sw.ix(&e, buy(SOL + 1, 1000), &sw.buy_ops(SOL + 1, 1000), &[])), err::PER_TRADE_LIMIT, "over per-trade limit");
    // fee above hard cap
    let mut a = buy(SOL, 1000);
    a.fee_bps = 101;
    expect_err(e.run(&sw.ix(&e, a, &ops, &[])), err::FEE_TOO_HIGH, "fee above 1% cap");
    // route not allowed (pump.fun) by the rules
    let mut a = buy(SOL, 1000);
    a.route = en::ROUTE_PUMP_FUN;
    expect_err(e.run(&sw.ix(&e, a, &ops, &[])), err::ROUTE_NOT_ALLOWED, "route not in rules");
    // router program substituted
    let i = sw.ix_custom(&e, buy(SOL, 1000), &ops, &[], |a| a[12] = AccountMeta::new_readonly(pk(en::PUMP_FUN), false));
    expect_err(e.run(&i), err::ROUTE_NOT_ALLOWED, "router program substituted");
    // slippage beyond the key's limit (min_out < quote * (1 - 3%))
    let mut a = buy(SOL, 1000);
    a.quote_out = 2000;
    expect_err(e.run(&sw.ix(&e, a, &ops, &[])), err::SLIPPAGE, "slippage tolerance above the key's max");
    // got less than min_out
    expect_err(e.run(&sw.ix(&e, buy(SOL, 1001), &ops, &[])), err::SLIPPAGE, "output below min_out");
    // token not in the list
    let other = e.mint(6);
    let other_tok = e.token_acc(&other, &sw.w.vault, 0);
    let i = sw.ix_custom(&e, buy(SOL, 1000), &ops, &[], |a| {
        a[7] = AccountMeta::new(other_tok, false);
        a[8] = AccountMeta::new_readonly(other, false);
    });
    expect_err(e.run(&i), err::TOKEN_NOT_ALLOWED, "token not in allow-list");
    // daily limit: 1 SOL ok, next 1 SOL exceeds 1.5 SOL/day
    e.ok(&sw.ix(&e, buy(SOL, 1000), &ops, &[]), "first buy");
    expect_err(e.run(&sw.ix(&e, buy(SOL, 1000), &ops, &[])), err::DAILY_LIMIT, "over daily limit");
    // next day the limit resets
    e.set_time(NOW + 86_400);
    e.ok(&sw.ix(&e, buy(SOL, 1000), &ops, &[]), "next day buy");
    // expired
    e.set_time(NOW + 86_400 * 3);
    expect_err(e.run(&sw.ix(&e, buy(SOL / 10, 1), &sw.buy_ops(SOL / 10, 1), &[])), err::SESSION_EXPIRED, "expired key");
    e.set_time(NOW);
    // paused
    e.pause(true);
    expect_err(e.run(&sw.ix(&e, buy(SOL / 10, 1), &sw.buy_ops(SOL / 10, 1), &[])), err::PAUSED, "swap while paused");
    e.pause(false);
    // revoked key can't trade
    e.ok(&sw.w.revoke_guardian_ix(&sw.w.guardian, &sw.key, &e.relayer), "revoke");
    expect_fail(e.run(&sw.ix(&e, buy(SOL / 10, 1), &sw.buy_ops(SOL / 10, 1), &[])), "swap with revoked key");
}

#[test]
fn malicious_router_rejected() {
    let e = Env::new();
    let sw = Swap::new(&e, &degen_rules(), None);
    // give the vault tokens to steal + a second (foreign) vault token account
    let fill = sw.buy_ops(SOL, 10_000_000);
    e.ok(&sw.ix(&e, buy(SOL, 1), &fill, &[]), "fill vault");
    let other_mint = e.mint(6);
    let other_vtok = e.token_acc(&other_mint, &sw.w.vault, 777);

    // 1. sell more tokens than amount_in
    let ops = sw.sell_ops(10_000_000, SOL);
    expect_err(e.run(&sw.ix(&e, sell(1_000, 1), &ops, &[])), err::OVERSPENT, "router takes more tokens than amount_in");
    // 2. sell where tokens go to the thief and SOL doesn't come back
    let ops = op_transfer(R_VTOK, R_THIEF_TOK, R_VAULT, 1_000, None);
    expect_err(e.run(&sw.ix(&e, sell(1_000, 1), &ops, &[])), err::SLIPPAGE, "sell output never returns");
    // 3. approve a delegate on the vault's token account
    let mut ops = vec![2, R_VTOK, R_THIEF, R_VAULT];
    ops.extend_from_slice(&u64::MAX.to_le_bytes());
    ops.extend(sw.buy_ops(SOL / 10, 10));
    expect_err(e.run(&sw.ix(&e, buy(SOL / 10, 1), &ops, &[])), err::TOKEN_ACCOUNT_TAMPERED, "router approves a delegate");
    // 4. change owner of the vault's token account
    let mut ops = vec![3, R_VTOK, R_VAULT, R_THIEF];
    ops.extend(sw.buy_ops(SOL / 10, 10));
    expect_err(e.run(&sw.ix(&e, buy(SOL / 10, 1), &ops, &[])), err::TOKEN_ACCOUNT_TAMPERED, "router steals token account ownership");
    // 5. another vault token account smuggled into the route
    let extra = [AccountMeta::new(other_vtok, false)];
    let ops = op_transfer(9, R_THIEF_TOK, R_VAULT, 777, None);
    expect_err(e.run(&sw.ix(&e, buy(SOL / 10, 1), &ops, &extra)), err::FOREIGN_VAULT_ACCOUNT, "foreign vault token account in route");
    // 6. our own state accounts / the relayer handed to the router
    let extra = [AccountMeta::new(sw.w.session(&sw.key), false)];
    expect_err(e.run(&sw.ix(&e, buy(SOL / 10, 1), &sw.buy_ops(SOL / 10, 10), &extra)), err::FOREIGN_VAULT_ACCOUNT, "session account in route");
    let extra = [AccountMeta::new(e.relayer, true)];
    expect_err(e.run(&sw.ix(&e, buy(SOL / 10, 1), &sw.buy_ops(SOL / 10, 10), &extra)), err::FOREIGN_VAULT_ACCOUNT, "relayer in route");
    // 7. buy that spends more SOL than amount_in: impossible, the temp wSOL only holds amount_in
    let ops = sw.buy_ops(SOL / 10 + 1, 10);
    expect_fail(e.run(&sw.ix(&e, buy(SOL / 10, 1), &ops, &[])), "router takes more SOL than amount_in");
    // 8. router closes the vault's token account
    let mut ops = sw.sell_ops(10_000_000, SOL);
    ops.extend([4, R_VTOK, R_THIEF, R_VAULT]);
    expect_fail(e.run(&sw.ix(&e, sell(10_000_000, 1), &ops, &[])), "router closes vault token account");
    assert_eq!(e.tok(&sw.vtok), 10_000_000, "vault tokens untouched after all attacks");
    assert_eq!(e.tok(&other_vtok), 777);
}

#[test]
fn prefunded_pda_griefing() {
    // Someone sends lamports to a vault / sigbuf / wSOL PDA before it exists: creation still works.
    let e = Env::new();
    let (sk, pubkey) = sign::keygen(&[0x61; 48], FXMSS_SHAPE_BALANCED, 4).unwrap();
    let g = Pubkey::new_unique();
    let id = en::vault_id(&pubkey, &g.to_bytes(), FXMSS_SHAPE_BALANCED, 4);
    let w = Wallet { sk, pubkey, guardian: g, vault: pda(&[en::SEED_VAULT, &id], &PID).0 };
    e.fund(&w.vault, 12345);
    e.ok(&w.create_ix(&e, FXMSS_SHAPE_BALANCED, 4), "create prefunded vault");
    e.fund(&w.vault, SOL);
    e.fund(&w.sigbuf(&e.relayer), 1);
    let to = Pubkey::new_unique();
    e.fund(&to, rent(0));
    w.withdraw_sol(&e, &to, 10, None).0.expect("withdraw with prefunded sigbuf");
}
