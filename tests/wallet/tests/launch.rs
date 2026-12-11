//! Enshrinc Launch on Mollusk: launch_create / launch_tighten / launch_claim / launch_admin /
//! buyback_burn, and the launch rules inside session_swap and withdraw_spl.
//! The mock router stands in for pump.fun (create_v2, collect_creator_fee, curve buys) and
//! PumpSwap; tests/wallet/tests/fork.rs runs the same flows against the real pump programs.
//!
//! Run: `cargo test --release -p wallet-tests --test launch -- --nocapture --test-threads=1`.
#![allow(dead_code)]

include!("common/mod.rs");

const BB_BPS: u16 = 3_000;
/// What the mock "pump create_v2" charges the payer (stands in for mint/curve rent).
const CREATE_COST: u64 = 20_000_000;

fn lcfg() -> Pubkey {
    pda(&[en::SEED_LAUNCH_CFG], &PID).0
}
fn buyback() -> Pubkey {
    pda(&[en::SEED_BUYBACK], &PID).0
}
fn launch_pda(mint: &Pubkey) -> Pubkey {
    pda(&[en::SEED_LAUNCH, mint.as_ref()], &PID).0
}

fn admin_ix(e: &Env, signer: &Pubkey, bps: u16, mint: &Pubkey) -> Instruction {
    let mut d = vec![ix::LAUNCH_ADMIN];
    d.extend(bps.to_le_bytes());
    d.extend(mint.to_bytes());
    Instruction {
        program_id: PID,
        accounts: vec![
            AccountMeta::new(*signer, true),
            AccountMeta::new_readonly(e.config, false),
            AccountMeta::new(lcfg(), false),
            AccountMeta::new(buyback(), false),
            AccountMeta::new_readonly(SYSTEM, false),
        ],
        data: d,
    }
}

fn curve_acc(creator: &Pubkey, mayhem: bool, vq: u64, vt: u64) -> Account {
    let mut d = vec![0u8; 206];
    d[..8].copy_from_slice(&en::pump::CURVE_DISC);
    d[en::pump::VIRTUAL_TOKEN..en::pump::VIRTUAL_TOKEN + 8].copy_from_slice(&vt.to_le_bytes());
    d[en::pump::VIRTUAL_QUOTE..en::pump::VIRTUAL_QUOTE + 8].copy_from_slice(&vq.to_le_bytes());
    d[en::pump_create::CREATOR..en::pump_create::CREATOR + 32].copy_from_slice(creator.as_ref());
    d[en::pump_create::MAYHEM] = mayhem as u8;
    Account { lamports: 10 * SOL, data: d, owner: pk(en::PUMP_FUN), executable: false, rent_epoch: 0 }
}

/// A dev: vault + pump-capable session key + the coin they are about to launch.
struct Dev {
    sw: Swap,
    curve: Pubkey,
    sink: Pubkey,
}

#[derive(Clone, Copy)]
struct LaunchArgs {
    budget: u64,
    sell_bps: u16,
    no_withdraw: u8,
    spend: u64,
}

const LA: LaunchArgs = LaunchArgs { budget: SOL / 10, sell_bps: 100, no_withdraw: 1, spend: CREATE_COST };

impl Dev {
    fn new(e: &Env) -> Dev {
        let r = rules_blob(rules::MODE_ANY, en::ROUTES_ALL, 500, SOL, 3 * SOL, NOW + 86_400 * 7, &[]);
        let sw = Swap::new(e, &r, None);
        let curve = Pubkey::new_unique();
        e.put(&curve, curve_acc(&sw.w.vault, false, 30 * SOL, 1_073_000_000_000_000));
        Dev { sw, curve, sink: Pubkey::new_unique() }
    }
    fn launch(&self) -> Pubkey {
        launch_pda(&self.sw.mint)
    }
    fn create_ix(&self, e: &Env, a: LaunchArgs) -> Instruction {
        self.create_ix_with(e, a, |_| {})
    }
    fn create_ix_with(&self, e: &Env, a: LaunchArgs, f: impl FnOnce(&mut Vec<AccountMeta>)) -> Instruction {
        let sw = &self.sw;
        let mut d = vec![ix::LAUNCH_CREATE, sw.wsol.1];
        d.extend(a.budget.to_le_bytes());
        d.extend(a.sell_bps.to_le_bytes());
        d.push(a.no_withdraw);
        d.extend(en::pump_create::DISC);
        d.extend([5, 5, 3]); // mock: system transfer payer -> sink (the "rent" pump takes)
        d.extend(a.spend.to_le_bytes());
        let r = || AccountMeta::new_readonly(Pubkey::new_unique(), false);
        let mut create = vec![
            AccountMeta::new(sw.mint, false),
            r(),
            AccountMeta::new(self.curve, false),
            AccountMeta::new(self.sink, false),
            r(),
            AccountMeta::new(sw.wsol.0, false),
            AccountMeta::new_readonly(SYSTEM, false),
        ];
        while create.len() < 16 {
            create.push(r());
        }
        f(&mut create);
        let mut accounts = vec![
            AccountMeta::new_readonly(sw.key, true),
            AccountMeta::new(e.relayer, true),
            AccountMeta::new_readonly(e.config, false),
            AccountMeta::new(sw.w.vault, false),
            AccountMeta::new(sw.w.session(&sw.key), false),
            AccountMeta::new(sw.wsol.0, false),
            AccountMeta::new(self.launch(), false),
            AccountMeta::new_readonly(lcfg(), false),
            AccountMeta::new_readonly(SYSTEM, false),
            AccountMeta::new_readonly(pk(en::PUMP_FUN), false),
        ];
        accounts.extend(create);
        Instruction { program_id: PID, accounts, data: d }
    }
    fn tighten_ix(&self, signer: &Pubkey, bps: u16, lock: u8) -> Instruction {
        let mut d = vec![ix::LAUNCH_TIGHTEN];
        d.extend(bps.to_le_bytes());
        d.push(lock);
        Instruction {
            program_id: PID,
            accounts: vec![AccountMeta::new_readonly(*signer, true), AccountMeta::new_readonly(self.sw.w.vault, false), AccountMeta::new(self.launch(), false)],
            data: d,
        }
    }
    /// Jupiter-mock sell with the launch PDA at index 13.
    fn sell_ix(&self, e: &Env, tokens: u64, sol: u64, launch: Pubkey) -> Instruction {
        self.sw.ix_custom(e, sell(tokens, sol), &self.sw.sell_ops(tokens, sol), &[], |a| a.insert(13, AccountMeta::new(launch, false)))
    }
    fn set_tokens(&self, e: &Env, amount: u64) {
        let mut a = e.acc(&self.sw.vtok);
        a.data[64..72].copy_from_slice(&amount.to_le_bytes());
        e.put(&self.sw.vtok, a);
    }
    fn supply(&self, e: &Env) -> u64 {
        en::rd_u64(&e.acc(&self.sw.mint).data, 36)
    }
}

fn setup() -> (Env, Dev) {
    let e = Env::new();
    e.ok(&admin_ix(&e, &e.admin, BB_BPS, &Pubkey::default()), "launch_admin init");
    let dev = Dev::new(&e);
    (e, dev)
}

fn launch_data(e: &Env, d: &Dev) -> Vec<u8> {
    e.acc(&d.launch()).data
}

#[test]
fn launch_create_happy_path() {
    let (e, d) = setup();
    let v0 = e.lamports(&d.sw.w.vault);
    let r0 = e.lamports(&e.relayer);
    let cu = e.ok(&d.create_ix(&e, LA), "launch_create");
    println!("launch_create: {cu} CU");
    let l = launch_data(&e, &d);
    assert_eq!(l[0], en::DISC_LAUNCH);
    assert_eq!(&l[en::launch::VAULT..en::launch::VAULT + 32], d.sw.w.vault.as_ref());
    assert_eq!(&l[en::launch::MINT..en::launch::MINT + 32], d.sw.mint.as_ref());
    assert_eq!(u16::from_le_bytes([l[4], l[5]]), 100);
    assert_eq!(l[en::launch::NO_WITHDRAW], 1);
    assert_eq!(en::rd_u64(&l, en::launch::CREATED_AT) as i64, NOW);
    let v = d.sw.w.data(&e);
    assert_eq!(v[en::vault::LAUNCHES], 1);
    assert_eq!(u16::from_le_bytes([v[138], v[139]]), BB_BPS);
    // the vault paid pump's cost + the launch record rent, nothing else; the relayer nothing
    let spent = v0 - e.lamports(&d.sw.w.vault);
    assert_eq!(spent, CREATE_COST + rent(en::launch::LEN));
    assert_eq!(e.lamports(&e.relayer), r0);
    assert_eq!(e.lamports(&d.sw.wsol.0), 0, "temp payer PDA emptied");
    let s = e.acc(&d.sw.w.session(&d.sw.key)).data;
    assert_eq!(en::rd_u64(&s, en::session::SPENT_TODAY), spent, "launch cost counts against the key's daily limit");
    // the same coin can't be launched twice
    expect_fail(e.run(&d.create_ix(&e, LA)), "second launch of the same mint");
}

#[test]
fn launch_create_checks() {
    let (e, d) = setup();
    let other = Pubkey::new_unique();
    expect_err(e.run(&d.create_ix(&e, LaunchArgs { sell_bps: 10_001, ..LA })), err::BAD_RULES, "sell limit over 100%");
    expect_err(e.run(&d.create_ix(&e, LaunchArgs { no_withdraw: 2, ..LA })), err::BAD_RULES, "bad lock flag");
    expect_err(e.run(&d.create_ix(&e, LaunchArgs { budget: 2 * SOL, ..LA })), err::PER_TRADE_LIMIT, "budget over the key's per-trade limit");
    expect_fail(e.run(&d.create_ix(&e, LaunchArgs { spend: SOL / 5, ..LA })), "pump takes more than the budget");
    // coin whose creator is someone else / mayhem mode
    e.put(&d.curve, curve_acc(&other, false, 1, 1));
    expect_err(e.run(&d.create_ix(&e, LA)), err::LAUNCH_BAD_COIN, "creator is not the vault");
    e.put(&d.curve, curve_acc(&d.sw.w.vault, true, 1, 1));
    expect_err(e.run(&d.create_ix(&e, LA)), err::LAUNCH_BAD_COIN, "mayhem-mode coin");
    let mut fake = curve_acc(&d.sw.w.vault, false, 1, 1);
    fake.owner = other;
    e.put(&d.curve, fake);
    expect_err(e.run(&d.create_ix(&e, LA)), err::LAUNCH_BAD_COIN, "curve not owned by pump.fun");
    e.put(&d.curve, curve_acc(&d.sw.w.vault, false, 1, 1));
    // instruction shape
    let mut i = d.create_ix(&e, LA);
    i.data[13] ^= 1;
    expect_err(e.run(&i), err::LAUNCH_BAD_COIN, "not create_v2");
    expect_err(e.run(&d.create_ix_with(&e, LA, |c| c.push(AccountMeta::new_readonly(SYSTEM, false)))), err::LAUNCH_BAD_COIN, "17 create accounts");
    expect_err(e.run(&d.create_ix_with(&e, LA, |c| c[5] = AccountMeta::new(e.relayer, false))), err::LAUNCH_BAD_COIN, "relayer as pump payer");
    expect_err(e.run(&d.create_ix_with(&e, LA, |c| c[4] = AccountMeta::new(d.sw.w.vault, false))), err::FOREIGN_VAULT_ACCOUNT, "vault handed to pump");
    expect_err(e.run(&d.create_ix_with(&e, LA, |c| c[4] = AccountMeta::new(d.sw.w.session(&d.sw.key), false))), err::FOREIGN_VAULT_ACCOUNT, "program account handed to pump");
    let mut i = d.create_ix(&e, LA);
    i.accounts[6] = AccountMeta::new(launch_pda(&other), false);
    expect_err(e.run(&i), err::BAD_PDA, "launch PDA of another mint");
    // signers / keys
    let mut i = d.create_ix(&e, LA);
    i.accounts[1] = AccountMeta::new(d.sw.thief, true);
    expect_err(e.run(&i), err::UNAUTHORIZED, "not the relayer");
    let mut i = d.create_ix(&e, LA);
    i.accounts[0].is_signer = false;
    expect_err(e.run(&i), err::NOT_SIGNER, "session key did not sign");
    let mut i = d.create_ix(&e, LA);
    i.accounts[9] = AccountMeta::new_readonly(pk(en::JUPITER_V6), false);
    expect_err(e.run(&i), err::ROUTE_NOT_ALLOWED, "router is not pump.fun");
    e.pause(true);
    expect_err(e.run(&d.create_ix(&e, LA)), err::PAUSED, "paused");
    e.pause(false);
    // a key without the pump.fun route
    let r = rules_blob(rules::MODE_ANY, en::ROUTE_JUPITER, 500, SOL, 3 * SOL, NOW + 86_400, &[]);
    let k2 = Pubkey::new_unique();
    d.sw.w.create_session(&e, &k2, &r);
    let mut i = d.create_ix(&e, LA);
    i.accounts[0] = AccountMeta::new_readonly(k2, true);
    i.accounts[4] = AccountMeta::new(d.sw.w.session(&k2), false);
    expect_err(e.run(&i), err::ROUTE_NOT_ALLOWED, "key without pump.fun route");
    // launch config missing
    let e2 = Env::new();
    let d2 = Dev::new(&e2);
    expect_err(e2.run(&d2.create_ix(&e2, LA)), err::BAD_ACCOUNT, "no launch config yet");
    e.ok(&d.create_ix(&e, LA), "launch after all rejections");
}

#[test]
fn sell_limit_per_day() {
    let (mut e, d) = setup();
    e.ok(&d.create_ix(&e, LaunchArgs { no_withdraw: 0, ..LA }), "launch");
    let supply = d.supply(&e);
    let limit = supply / 100; // 1% of supply per day
    d.set_tokens(&e, limit * 3);
    // the vault is now a launch vault: swaps must carry the launch PDA
    let plain = d.sw.ix(&e, sell(limit / 2, SOL / 100), &d.sw.sell_ops(limit / 2, SOL / 100), &[]);
    expect_fail(e.run(&plain), "sell without the launch PDA");
    expect_err(e.run(&d.sell_ix(&e, limit / 2, SOL / 100, Pubkey::new_unique())), err::BAD_PDA, "sell with a fake launch account");
    expect_err(e.run(&d.sell_ix(&e, limit / 2, SOL / 100, launch_pda(&Pubkey::new_unique()))), err::BAD_PDA, "sell with another mint's launch PDA");
    let cu = e.ok(&d.sell_ix(&e, limit / 2, SOL / 100, d.launch()), "sell 0.5% of supply");
    println!("session_swap sell with launch rules: {cu} CU");
    e.ok(&d.sell_ix(&e, limit / 2, SOL / 100, d.launch()), "sell another 0.5%");
    expect_err(e.run(&d.sell_ix(&e, 1, 1, d.launch())), err::LAUNCH_LIMIT, "one token over the daily limit");
    let l = launch_data(&e, &d);
    assert_eq!(en::rd_u64(&l, en::launch::OUT_TODAY), limit);
    assert_eq!(en::rd_u64(&l, en::launch::OUT_TOTAL), limit);
    // next UTC day: the limit resets
    e.set_time(NOW + 86_400);
    e.ok(&d.sell_ix(&e, limit, SOL / 100, d.launch()), "sell 1% the next day");
    expect_err(e.run(&d.sell_ix(&e, 1, 1, d.launch())), err::LAUNCH_LIMIT, "over the limit again");
    assert_eq!(en::rd_u64(&launch_data(&e, &d), en::launch::OUT_TOTAL), 2 * limit);
    // buys are not limited (they carry the PDA too)
    let b = d.sw.ix_custom(&e, buy(SOL / 10, 1000), &d.sw.buy_ops(SOL / 10, 1000), &[], |a| a.insert(13, AccountMeta::new(d.launch(), false)));
    e.ok(&b, "buy of the launched coin");
}

#[test]
fn other_tokens_and_other_holders_unaffected() {
    let (e, d) = setup();
    e.ok(&d.create_ix(&e, LaunchArgs { sell_bps: 0, ..LA }), "launch with sells fully locked");
    d.set_tokens(&e, 1_000);
    expect_err(e.run(&d.sell_ix(&e, 1, 1, d.launch())), err::LAUNCH_LIMIT, "0% limit: no sells at all");
    // another token in the same vault: pass that mint's (empty) launch PDA, no limit
    let m2 = e.mint(6);
    let v2 = e.token_acc(&m2, &d.sw.w.vault, 1 << 40);
    let p2 = e.token_acc(&m2, &d.sw.pool_auth.0, 0);
    let mut i = d.sw.ix_custom(&e, sell(1 << 39, SOL / 100), &d.sw.sell_ops(1 << 39, SOL / 100), &[], |a| a.insert(13, AccountMeta::new(launch_pda(&m2), false)));
    i.accounts[7] = AccountMeta::new(v2, false);
    i.accounts[8] = AccountMeta::new_readonly(m2, false);
    i.accounts[14 + R_VTOK as usize] = AccountMeta::new(v2, false);
    i.accounts[14 + R_POOL_TOK as usize] = AccountMeta::new(p2, false);
    e.ok(&i, "sell another token from the launch vault");
    i.accounts[13] = AccountMeta::new(d.launch(), false);
    expect_err(e.run(&i), err::BAD_PDA, "another token with the launched coin's PDA");
    // a holder that is not the launching vault trades the coin freely (no launch PDA needed)
    let r = rules_blob(rules::MODE_ANY, en::ROUTES_ALL, 500, SOL, 3 * SOL, NOW + 86_400, &[]);
    let holder = Swap::new(&e, &r, Some(d.sw.mint));
    let mut a = e.acc(&holder.vtok);
    a.data[64..72].copy_from_slice(&1_000_000u64.to_le_bytes());
    e.put(&holder.vtok, a);
    e.ok(&holder.ix(&e, sell(1_000_000, SOL / 100), &holder.sell_ops(1_000_000, SOL / 100), &[]), "a buyer of the coin sells without limits");
}

fn wd_ix(e: &Env, d: &Dev, to: &Pubkey, amount: u64, la: Option<Pubkey>) -> Instruction {
    let mut i = d.sw.w.withdraw_spl_ix(&e.relayer, &d.sw.vtok, &d.sw.mint, to, amount);
    if let Some(la) = la {
        i.accounts.push(AccountMeta::new(la, false));
    }
    i
}
fn prep_wd(e: &Env, d: &Dev, to: &Pubkey, amount: u64) {
    d.sw.w.prepare(e, &e.relayer, action::WITHDRAW_SPL, &[d.sw.mint.as_ref(), to.as_ref(), &amount.to_le_bytes()], None);
}

#[test]
fn withdraw_locked() {
    let (e, d) = setup();
    e.ok(&d.create_ix(&e, LA), "launch with token withdrawals locked");
    d.set_tokens(&e, 1_000_000);
    let to = e.token_acc(&d.sw.mint, &Pubkey::new_unique(), 0);
    prep_wd(&e, &d, &to, 10);
    expect_fail(e.run(&wd_ix(&e, &d, &to, 10, None)), "SHRINCS withdrawal without the launch PDA");
    expect_err(e.run(&wd_ix(&e, &d, &to, 10, Some(Pubkey::new_unique()))), err::BAD_PDA, "SHRINCS withdrawal with a fake launch account");
    expect_err(e.run(&wd_ix(&e, &d, &to, 10, Some(d.launch()))), err::LAUNCH_LOCKED, "SHRINCS withdrawal of a locked coin");
    assert_eq!(e.tok(&to), 0);
    let close = Instruction {
        program_id: PID,
        accounts: vec![AccountMeta::new(e.relayer, true), AccountMeta::new(d.sw.w.sigbuf(&e.relayer), false)],
        data: vec![ix::CLOSE_SIG_BUFFER],
    };
    e.ok(&close, "drop the unused signature buffer");
    // SOL is never locked (and withdrawals still work while paused)
    e.pause(true);
    let dest = Pubkey::new_unique();
    let (r, _) = d.sw.w.withdraw_sol(&e, &dest, SOL, None);
    r.expect("SOL withdrawal from a launch vault while paused");
    assert_eq!(e.lamports(&dest), SOL);
    e.pause(false);
    // another token from the same vault: its own (empty) launch PDA, no limit
    let m2 = e.mint(6);
    let from2 = e.token_acc(&m2, &d.sw.w.vault, 500);
    let to2 = e.token_acc(&m2, &Pubkey::new_unique(), 0);
    d.sw.w.prepare(&e, &e.relayer, action::WITHDRAW_SPL, &[m2.as_ref(), to2.as_ref(), &500u64.to_le_bytes()], None);
    let mut i = d.sw.w.withdraw_spl_ix(&e.relayer, &from2, &m2, &to2, 500);
    i.accounts.push(AccountMeta::new(launch_pda(&m2), false));
    e.ok(&i, "withdraw another token");
    assert_eq!(e.tok(&to2), 500);
}

#[test]
fn withdraw_counts_against_the_daily_limit() {
    let (e, d) = setup();
    e.ok(&d.create_ix(&e, LaunchArgs { no_withdraw: 0, ..LA }), "launch, withdrawals allowed");
    let limit = d.supply(&e) / 100;
    d.set_tokens(&e, limit * 2);
    let to = e.token_acc(&d.sw.mint, &Pubkey::new_unique(), 0);
    prep_wd(&e, &d, &to, limit / 2);
    let cu = e.ok(&wd_ix(&e, &d, &to, limit / 2, Some(d.launch())), "withdraw half the daily limit");
    println!("withdraw_spl with launch rules: {cu} CU");
    e.ok(&d.sell_ix(&e, limit / 2, SOL / 100, d.launch()), "sell the other half");
    prep_wd(&e, &d, &to, 1);
    expect_err(e.run(&wd_ix(&e, &d, &to, 1, Some(d.launch()))), err::LAUNCH_LIMIT, "withdraw over the shared limit");
    assert_eq!(en::rd_u64(&launch_data(&e, &d), en::launch::OUT_TODAY), limit);
}

#[test]
fn tighten_only() {
    let (e, d) = setup();
    e.ok(&d.create_ix(&e, LaunchArgs { sell_bps: 200, no_withdraw: 0, ..LA }), "launch 2%/day, withdrawals allowed");
    let g = d.sw.w.guardian;
    expect_err(e.run(&d.tighten_ix(&g, 201, 0)), err::LAUNCH_LOOSEN, "raise the limit");
    expect_err(e.run(&d.tighten_ix(&d.sw.thief, 100, 1)), err::UNAUTHORIZED, "stranger tightens");
    expect_err(e.run(&d.tighten_ix(&g, 100, 2)), err::BAD_RULES, "bad lock flag");
    let mut i = d.tighten_ix(&g, 100, 1);
    i.accounts[0].is_signer = false;
    expect_err(e.run(&i), err::NOT_SIGNER, "guardian did not sign");
    let cu = e.ok(&d.tighten_ix(&g, 100, 0), "lower to 1%");
    println!("launch_tighten: {cu} CU");
    e.ok(&d.tighten_ix(&g, 100, 1), "lock withdrawals");
    expect_err(e.run(&d.tighten_ix(&g, 100, 0)), err::LAUNCH_LOOSEN, "unlock withdrawals");
    expect_err(e.run(&d.tighten_ix(&g, 150, 1)), err::LAUNCH_LOOSEN, "raise again");
    let l = launch_data(&e, &d);
    assert_eq!((u16::from_le_bytes([l[4], l[5]]), l[en::launch::NO_WITHDRAW]), (100, 1));
    // a launch of another vault can't be tightened through this vault's guardian
    let d2 = Dev::new(&e);
    e.ok(&d2.create_ix(&e, LA), "second dev launches");
    let mut i = d.tighten_ix(&g, 0, 1);
    i.accounts[2] = AccountMeta::new(d2.launch(), false);
    expect_err(e.run(&i), err::BAD_ACCOUNT, "tighten another dev's launch");
}

fn claim_ix(e: &Env, vault: &Pubkey, cv: &Pubkey) -> Instruction {
    let _ = e;
    Instruction {
        program_id: PID,
        accounts: vec![
            AccountMeta::new(*vault, false),
            AccountMeta::new_readonly(lcfg(), false),
            AccountMeta::new(buyback(), false),
            AccountMeta::new(*cv, false),
            AccountMeta::new_readonly(SYSTEM, false),
            AccountMeta::new_readonly(Pubkey::new_unique(), false),
            AccountMeta::new_readonly(pk(en::PUMP_FUN), false),
        ],
        data: vec![ix::LAUNCH_CLAIM],
    }
}
fn fund_creator_vault(e: &Env, fees: u64) -> Pubkey {
    let cv = Pubkey::new_unique();
    e.put(&cv, Account { lamports: 890_880 + fees, data: vec![], owner: pk(en::PUMP_FUN), executable: false, rent_epoch: 0 });
    cv
}

#[test]
fn claim_splits_creator_fees() {
    let (e, d) = setup();
    e.ok(&d.create_ix(&e, LA), "launch");
    let vault = d.sw.w.vault;
    let (v0, b0) = (e.lamports(&vault), e.lamports(&buyback()));
    let cv = fund_creator_vault(&e, SOL);
    let cu = e.ok(&claim_ix(&e, &vault, &cv), "claim 1 SOL of creator fees");
    println!("launch_claim: {cu} CU");
    assert_eq!(e.lamports(&buyback()) - b0, SOL * 3 / 10, "30% to buyback");
    assert_eq!(e.lamports(&vault) - v0, SOL * 7 / 10, "70% to the dev's vault");
    // admin lowers the share: applies at once
    e.ok(&admin_ix(&e, &e.admin, 1_000, &Pubkey::default()), "admin: 10%");
    let b1 = e.lamports(&buyback());
    let cv = fund_creator_vault(&e, SOL);
    e.ok(&claim_ix(&e, &vault, &cv), "claim at 10%");
    assert_eq!(e.lamports(&buyback()) - b1, SOL / 10);
    // admin raises it above what this dev agreed to at launch: the dev still pays 30%
    e.ok(&admin_ix(&e, &e.admin, 5_000, &Pubkey::default()), "admin: 50%");
    let b2 = e.lamports(&buyback());
    let cv = fund_creator_vault(&e, SOL);
    e.ok(&claim_ix(&e, &vault, &cv), "claim after the share was raised");
    assert_eq!(e.lamports(&buyback()) - b2, SOL * 3 / 10, "capped at the launch-time share");
    // a dev launching now agrees to 50%
    let d2 = Dev::new(&e);
    e.ok(&d2.create_ix(&e, LA), "launch at 50%");
    let b3 = e.lamports(&buyback());
    let cv = fund_creator_vault(&e, SOL);
    e.ok(&claim_ix(&e, &d2.sw.w.vault, &cv), "claim at 50%");
    assert_eq!(e.lamports(&buyback()) - b3, SOL / 2);
    // a vault that never launched through Enshrinc: everything to the vault
    let plain = Wallet::new(&e, 0x33, FXMSS_SHAPE_BALANCED, 4);
    let (p0, b4) = (e.lamports(&plain.vault), e.lamports(&buyback()));
    let cv = fund_creator_vault(&e, SOL);
    e.ok(&claim_ix(&e, &plain.vault, &cv), "claim for a non-launch vault");
    assert_eq!((e.lamports(&plain.vault) - p0, e.lamports(&buyback()) - b4), (SOL, 0));
    // wrong program / buyback account
    let cv = fund_creator_vault(&e, SOL);
    let mut i = claim_ix(&e, &vault, &cv);
    i.accounts[6] = AccountMeta::new_readonly(pk(en::JUPITER_V6), false);
    expect_err(e.run(&i), err::BAD_ROUTE, "claim through another program");
    let mut i = claim_ix(&e, &vault, &cv);
    i.accounts[2] = AccountMeta::new(d.sw.thief, false);
    expect_err(e.run(&i), err::BAD_PDA, "buyback share to a thief");
}

#[test]
fn launch_admin_rules() {
    let e = Env::new();
    let stranger = Pubkey::new_unique();
    e.fund(&stranger, SOL);
    expect_err(e.run(&admin_ix(&e, &stranger, 100, &Pubkey::default())), err::UNAUTHORIZED, "stranger inits launch config");
    expect_err(e.run(&admin_ix(&e, &e.admin, 5_001, &Pubkey::default())), err::BAD_RULES, "share over the 50% cap");
    let cu = e.ok(&admin_ix(&e, &e.admin, BB_BPS, &Pubkey::default()), "init");
    println!("launch_admin: {cu} CU");
    let c = e.acc(&lcfg()).data;
    assert_eq!((c[0], u16::from_le_bytes([c[4], c[5]])), (en::DISC_LAUNCH_CFG, BB_BPS));
    assert_eq!(&c[8..40], &[0u8; 32], "CA empty: buyback SOL accrues");
    assert_eq!(e.lamports(&buyback()), rent(0), "buyback PDA rent-exempt");
    let ca = Pubkey::new_unique();
    e.ok(&admin_ix(&e, &e.admin, BB_BPS, &ca), "set $ENSHRINC CA");
    e.ok(&admin_ix(&e, &e.admin, 2_000, &Pubkey::default()), "change share, keep CA");
    e.ok(&admin_ix(&e, &e.admin, 2_000, &ca), "same CA again");
    expect_err(e.run(&admin_ix(&e, &e.admin, 2_000, &Pubkey::new_unique())), err::UNAUTHORIZED, "change the CA");
    let c = e.acc(&lcfg()).data;
    assert_eq!((&c[8..40], u16::from_le_bytes([c[4], c[5]])), (ca.as_ref(), 2_000));
}

// ---------------------------------------------------------------------------
// buyback_burn on the curve mock / PumpSwap mock
// ---------------------------------------------------------------------------

struct Bb {
    mint: Pubkey,
    bt: Pubkey,
    curve: Pubkey,
    curve_tok: Pubkey,
    auth: (Pubkey, u8),
    bw: (Pubkey, u8),
}
const BB_SOL_RES: u64 = 30 * SOL;
const BB_TOK_RES: u64 = 1_073_000_000_000_000;

impl Bb {
    fn new(e: &Env, with_ca: bool) -> Bb {
        let mint = e.mint(6);
        if with_ca {
            e.ok(&admin_ix(e, &e.admin, BB_BPS, &mint), "set CA");
        }
        e.fund(&buyback(), 5 * SOL);
        let bt = e.token_acc(&mint, &buyback(), 0);
        let auth = pda(&[b"pool"], &pk(en::PUMP_FUN));
        let curve_tok = e.token_acc(&mint, &auth.0, 1 << 50);
        let curve = Pubkey::new_unique();
        let mut c = curve_acc(&Pubkey::new_unique(), false, BB_SOL_RES, BB_TOK_RES);
        c.data[en::pump::QUOTE_MINT..en::pump::QUOTE_MINT + 32].fill(0);
        e.put(&curve, c);
        Bb { mint, bt, curve, curve_tok, auth, bw: pda(&[en::SEED_BUYBACK_WSOL], &PID) }
    }
    fn curve_route(&self) -> Vec<AccountMeta> {
        let tp = pk(en::TOKEN_PROGRAM);
        let r = || AccountMeta::new_readonly(Pubkey::new_unique(), false);
        vec![
            r(),
            AccountMeta::new_readonly(self.mint, false),
            AccountMeta::new_readonly(pk(en::WSOL_MINT), false),
            AccountMeta::new_readonly(tp, false),
            AccountMeta::new_readonly(tp, false),
            AccountMeta::new(self.curve, false),
            AccountMeta::new(self.curve_tok, false),
            r(),
            AccountMeta::new(buyback(), false),
            AccountMeta::new(self.bt, false),
            r(),
            r(),
            r(),
            r(),
            AccountMeta::new_readonly(SYSTEM, false),
            r(),
            AccountMeta::new_readonly(self.auth.0, false),
        ]
    }
    fn curve_ops(&self, sol: u64, tokens: u64) -> Vec<u8> {
        let mut o = en::pump::BUY_EXACT_QUOTE_IN_V3.to_vec();
        o.extend([5, 8, 5]);
        o.extend(sol.to_le_bytes());
        o.extend(op_transfer(6, 9, 16, tokens, Some(self.auth.1)));
        o
    }
    fn ix(&self, e: &Env, signer: &Pubkey, route: u8, amount: u64, min_out: u64, ops: Vec<u8>, ra: Vec<AccountMeta>) -> Instruction {
        let mut d = vec![ix::BUYBACK_BURN, route];
        d.extend(amount.to_le_bytes());
        d.extend(min_out.to_le_bytes());
        d.push(self.bw.1);
        d.extend(ops);
        let tp = pk(en::TOKEN_PROGRAM);
        let mut accounts = vec![
            AccountMeta::new(*signer, true),
            AccountMeta::new_readonly(e.config, false),
            AccountMeta::new_readonly(lcfg(), false),
            AccountMeta::new(buyback(), false),
            AccountMeta::new(self.bw.0, false),
            AccountMeta::new_readonly(pk(en::WSOL_MINT), false),
            AccountMeta::new(self.bt, false),
            AccountMeta::new(self.mint, false),
            AccountMeta::new_readonly(tp, false),
            AccountMeta::new_readonly(tp, false),
            AccountMeta::new_readonly(SYSTEM, false),
            AccountMeta::new_readonly(pk(en::route_program(route).unwrap()), false),
        ];
        accounts.extend(ra);
        Instruction { program_id: PID, accounts, data: d }
    }
}

fn fair(sol: u64) -> u64 {
    en::venue_ideal_out(side::BUY, BB_SOL_RES, BB_TOK_RES, sol)
}

#[test]
fn buyback_burn_on_curve() {
    let e = Env::new();
    e.ok(&admin_ix(&e, &e.admin, BB_BPS, &Pubkey::default()), "init");
    let b = Bb::new(&e, false);
    let amt = SOL;
    let ok = |b: &Bb, sol: u64, tokens: u64| b.ix(&e, &e.relayer, en::ROUTE_PUMP_FUN, sol, 1, b.curve_ops(sol, tokens), b.curve_route());
    expect_err(e.run(&ok(&b, amt, fair(amt))), err::BAD_MINT, "CA not set yet: SOL accrues");
    e.ok(&admin_ix(&e, &e.admin, BB_BPS, &b.mint), "set CA");
    let mut i = ok(&b, amt, fair(amt));
    i.accounts[0].is_signer = false;
    expect_err(e.run(&i), err::NOT_SIGNER, "relayer did not sign");
    let mut i = ok(&b, amt, fair(amt));
    i.accounts[0] = AccountMeta::new(e.admin, true);
    expect_err(e.run(&i), err::UNAUTHORIZED, "admin is not the relayer");
    expect_err(e.run(&ok(&b, amt, fair(amt) * 96 / 100)), err::SLIPPAGE, "fill 4% under the curve price");
    expect_err(e.run(&ok(&b, 6 * SOL, fair(6 * SOL))), err::INSUFFICIENT_FUNDS, "more than the buyback holds");
    let mut i = ok(&b, amt, fair(amt));
    i.accounts[12 + 8] = AccountMeta::new(e.relayer, false);
    expect_err(e.run(&i), err::FOREIGN_VAULT_ACCOUNT, "relayer handed to the router");
    let s0 = en::rd_u64(&e.acc(&b.mint).data, 36);
    let b0 = e.lamports(&buyback());
    let cu = e.ok(&ok(&b, amt, fair(amt)), "buyback on the curve");
    println!("buyback_burn (curve): {cu} CU");
    assert_eq!(b0 - e.lamports(&buyback()), amt);
    assert_eq!(e.tok(&b.bt), 0, "bought tokens burned");
    assert_eq!(s0 - en::rd_u64(&e.acc(&b.mint).data, 36), fair(amt), "supply reduced by the burn");
    // never below rent
    let left = e.lamports(&buyback()) - rent(0);
    expect_err(e.run(&ok(&b, left + 1, fair(left))), err::INSUFFICIENT_FUNDS, "dip into the PDA's rent");
}

#[test]
fn buyback_burn_on_pumpswap() {
    let e = Env::new();
    e.ok(&admin_ix(&e, &e.admin, BB_BPS, &Pubkey::default()), "init");
    let b = Bb::new(&e, true);
    let auth = pda(&[b"pool"], &pk(en::PUMP_SWAP));
    let pool_wsol = e.wsol_acc(&auth.0, 1000 * SOL);
    let pool_tok = e.token_acc(&b.mint, &auth.0, 1 << 40);
    let pool = Pubkey::new_unique();
    let mut pd = vec![0u8; 300];
    pd[..8].copy_from_slice(&en::amm::POOL_DISC);
    pd[en::amm::BASE_MINT..en::amm::BASE_MINT + 32].copy_from_slice(b.mint.as_ref());
    pd[en::amm::QUOTE_MINT..en::amm::QUOTE_MINT + 32].copy_from_slice(&en::WSOL_MINT);
    pd[en::amm::POOL_BASE..en::amm::POOL_BASE + 32].copy_from_slice(pool_tok.as_ref());
    pd[en::amm::POOL_QUOTE..en::amm::POOL_QUOTE + 32].copy_from_slice(pool_wsol.as_ref());
    e.put(&pool, Account { lamports: rent(300), data: pd, owner: pk(en::PUMP_SWAP), executable: false, rent_epoch: 0 });
    let tp = pk(en::TOKEN_PROGRAM);
    let mut ra = vec![
        AccountMeta::new(pool, false),
        AccountMeta::new(buyback(), false),
        AccountMeta::new_readonly(Pubkey::new_unique(), false),
        AccountMeta::new_readonly(b.mint, false),
        AccountMeta::new_readonly(pk(en::WSOL_MINT), false),
        AccountMeta::new(b.bt, false),
        AccountMeta::new(b.bw.0, false),
        AccountMeta::new(pool_tok, false),
        AccountMeta::new(pool_wsol, false),
        AccountMeta::new_readonly(tp, false),
        AccountMeta::new_readonly(tp, false),
        AccountMeta::new_readonly(SYSTEM, false),
        AccountMeta::new_readonly(auth.0, false),
    ];
    while ra.len() < 17 {
        ra.push(AccountMeta::new_readonly(Pubkey::new_unique(), false));
    }
    let amt = SOL / 2;
    let f = en::venue_ideal_out(side::BUY, 1000 * SOL, 1 << 40, amt);
    let ops = |tokens: u64| {
        let mut o = en::amm::BUY_EXACT_QUOTE_IN_V2.to_vec();
        o.extend(op_transfer(6, 8, 1, amt, None));
        o.extend(op_transfer(7, 5, 12, tokens, Some(auth.1)));
        o
    };
    expect_err(e.run(&b.ix(&e, &e.relayer, en::ROUTE_PUMP_SWAP, amt, 1, ops(f * 95 / 100), ra.clone())), err::SLIPPAGE, "PumpSwap fill 5% under the pool price");
    let (b0, r0) = (e.lamports(&buyback()), e.lamports(&e.relayer));
    let cu = e.ok(&b.ix(&e, &e.relayer, en::ROUTE_PUMP_SWAP, amt, 1, ops(f), ra.clone()), "buyback on PumpSwap");
    println!("buyback_burn (PumpSwap): {cu} CU");
    assert_eq!(b0 - e.lamports(&buyback()), amt, "only the input left the buyback PDA (temp wSOL rent came back)");
    assert_eq!(e.lamports(&e.relayer), r0);
    assert_eq!(e.lamports(&b.bw.0), 0);
    assert_eq!(e.tok(&b.bt), 0);
    // Jupiter is not a buyback route
    let i = b.ix(&e, &e.relayer, en::ROUTE_JUPITER, amt, 1, ops(f), ra);
    expect_err(e.run(&i), err::ROUTE_NOT_ALLOWED, "buyback through Jupiter");
}
