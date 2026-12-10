// Shared Mollusk harness, textually included by program.rs and fork.rs.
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
        // The mock also stands in for pump.fun / PumpSwap (fork.rs swaps in the real ones).
        for r in [en::JUPITER_V6, en::PUMP_FUN, en::PUMP_SWAP] {
            m.add_program_with_loader_and_elf(&pk(r), &LOADER_V3, &mock);
        }
        token::add_program(&mut m);
        m.compute_budget.compute_unit_limit = 1_400_000;
        m.sysvars.clock.unix_timestamp = 1_800_000_000;
        let mut store = HashMap::new();
        let (sk, sa) = keyed_account_for_system_program();
        store.insert(sk, sa);
        let (tk, ta) = token::keyed_account();
        store.insert(tk, ta);
        store.insert(PID, create_program_account_loader_v3(&PID));
        for r in [en::JUPITER_V6, en::PUMP_FUN, en::PUMP_SWAP] {
            store.insert(pk(r), create_program_account_loader_v3(&pk(r)));
        }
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
        // raw amount: also works for Token-2022 accounts with extensions
        en::rd_u64(&self.acc(k).data, en::token_acc::AMOUNT)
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

