//! Stealth on Mollusk: stealth_set / stealth_fund / stealth_collect / stealth_withdraw, and
//! session_swap from a sub-wallet under the vault's session key.
//!
//! Run: `cargo test --release -p wallet-tests --test stealth -- --nocapture --test-threads=1`.
#![allow(dead_code)]

include!("common/mod.rs");

fn sub_pda(vault: &Pubkey, i: u8) -> (Pubkey, u8) {
    pda(&[en::SEED_STEALTH, vault.as_ref(), &[i]], &PID)
}

struct St {
    sw: Swap,
    sub: Pubkey,
    wsol: (Pubkey, u8),
    tok: Pubkey,
}

impl St {
    fn new(e: &Env) -> St {
        let sw = Swap::new(e, &degen_rules(), None);
        let sub = sub_pda(&sw.w.vault, 0).0;
        let wsol = pda(&[en::SEED_WSOL, sub.as_ref()], &PID);
        let tok = e.token_acc(&sw.mint, &sub, 0);
        St { sw, sub, wsol, tok }
    }
    fn vault(&self) -> Pubkey {
        self.sw.w.vault
    }
    fn set_ix(&self, signer: &Pubkey, on: bool) -> Instruction {
        Instruction {
            program_id: PID,
            accounts: vec![AccountMeta::new_readonly(*signer, true), AccountMeta::new(self.vault(), false)],
            data: vec![ix::STEALTH_SET, on as u8],
        }
    }
    fn fund_ix(&self, e: &Env, signer: &Pubkey, i: u8, amount: u64) -> Instruction {
        let mut d = vec![ix::STEALTH_FUND, i];
        d.extend_from_slice(&amount.to_le_bytes());
        Instruction {
            program_id: PID,
            accounts: vec![
                AccountMeta::new(*signer, true),
                AccountMeta::new_readonly(e.config, false),
                AccountMeta::new(self.vault(), false),
                AccountMeta::new(sub_pda(&self.vault(), i).0, false),
                AccountMeta::new_readonly(SYSTEM, false),
            ],
            data: d,
        }
    }
    fn collect_ix(&self, e: &Env, signer: &Pubkey, sub: &Pubkey, close: bool) -> Instruction {
        Instruction {
            program_id: PID,
            accounts: vec![
                AccountMeta::new_readonly(*signer, true),
                AccountMeta::new_readonly(e.config, false),
                AccountMeta::new(self.vault(), false),
                AccountMeta::new(*sub, false),
            ],
            data: vec![ix::STEALTH_COLLECT, close as u8],
        }
    }
    fn collect_tok_ix(&self, e: &Env, signer: &Pubkey, from: &Pubkey, to: &Pubkey) -> Instruction {
        let mut i = self.collect_ix(e, signer, &self.sub, false);
        i.accounts.extend([
            AccountMeta::new(*from, false),
            AccountMeta::new_readonly(self.sw.mint, false),
            AccountMeta::new(*to, false),
            AccountMeta::new_readonly(pk(en::TOKEN_PROGRAM), false),
        ]);
        i
    }
    fn wd_sol_ix(&self, e: &Env, to: &Pubkey, amount: u64) -> Instruction {
        let mut d = vec![ix::STEALTH_WITHDRAW];
        d.extend_from_slice(&amount.to_le_bytes());
        Instruction {
            program_id: PID,
            accounts: vec![
                AccountMeta::new(self.vault(), false),
                AccountMeta::new(self.sw.w.sigbuf(&e.relayer), false),
                AccountMeta::new(e.relayer, false),
                AccountMeta::new(self.sub, false),
                AccountMeta::new(*to, false),
            ],
            data: d,
        }
    }
    fn wd_tok_ix(&self, e: &Env, from: &Pubkey, to: &Pubkey, amount: u64) -> Instruction {
        let mut d = vec![ix::STEALTH_WITHDRAW];
        d.extend_from_slice(&amount.to_le_bytes());
        Instruction {
            program_id: PID,
            accounts: vec![
                AccountMeta::new(self.vault(), false),
                AccountMeta::new(self.sw.w.sigbuf(&e.relayer), false),
                AccountMeta::new(e.relayer, false),
                AccountMeta::new(self.sub, false),
                AccountMeta::new(*from, false),
                AccountMeta::new_readonly(self.sw.mint, false),
                AccountMeta::new(*to, false),
                AccountMeta::new_readonly(pk(en::TOKEN_PROGRAM), false),
            ],
            data: d,
        }
    }
    fn sign_wd_sol(&self, e: &Env, to: &Pubkey, amount: u64) {
        self.sw.w.prepare(e, &e.relayer, action::STEALTH_WITHDRAW_SOL, &[self.sub.as_ref(), to.as_ref(), &amount.to_le_bytes()], None);
    }
    fn sign_wd_tok(&self, e: &Env, to: &Pubkey, amount: u64) {
        let p: [&[u8]; 4] = [self.sub.as_ref(), self.sw.mint.as_ref(), to.as_ref(), &amount.to_le_bytes()];
        self.sw.w.prepare(e, &e.relayer, action::STEALTH_WITHDRAW_SPL, &p, None);
    }
    /// The Swap fixture's instruction, re-pointed at sub-wallet 0: the vault's own session
    /// key signs, the vault's session account, the sub's temp wSOL PDA and token account.
    fn swap_ix(&self, e: &Env, a: SwapArgs, ops: &[u8]) -> Instruction {
        let mut i = self.sw.ix(e, a, ops, &[]);
        i.data[29] = self.wsol.1;
        i.accounts[3] = AccountMeta::new(self.sub, false);
        i.accounts[5] = AccountMeta::new(self.wsol.0, false);
        i.accounts[7] = AccountMeta::new(self.tok, false);
        i.accounts[13 + R_VAULT as usize] = AccountMeta::new(self.sub, false);
        i.accounts[13 + R_WSOL as usize] = AccountMeta::new(self.wsol.0, false);
        i.accounts[13 + R_VTOK as usize] = AccountMeta::new(self.tok, false);
        i
    }
    fn buy(&self, e: &Env, sol: u64, tokens: u64) -> (R, u64) {
        e.run(&self.swap_ix(e, buy(sol, tokens), &self.sw.buy_ops(sol, tokens)))
    }
    fn sell(&self, e: &Env, tokens: u64, sol: u64) -> (R, u64) {
        e.run(&self.swap_ix(e, sell(tokens, sol), &self.sw.sell_ops(tokens, sol)))
    }
}

fn close_buf(w: &Wallet, authority: &Pubkey) -> Instruction {
    Instruction {
        program_id: PID,
        accounts: vec![AccountMeta::new(*authority, true), AccountMeta::new(w.sigbuf(authority), false)],
        data: vec![ix::CLOSE_SIG_BUFFER],
    }
}

/// Stealth on, 3 SOL in sub-wallet 0.
fn setup() -> (Env, St) {
    let e = Env::new();
    let s = St::new(&e);
    e.ok(&s.set_ix(&s.sw.w.guardian, true), "stealth_set on");
    let cu = e.ok(&s.fund_ix(&e, &e.relayer, 0, 3 * SOL), "stealth_fund (create)");
    println!("stealth_fund creating the sub-wallet: {cu} CU");
    (e, s)
}

#[test]
fn switch_only_by_guardian_and_fund_only_when_on() {
    let e = Env::new();
    let s = St::new(&e);
    expect_err(e.run(&s.fund_ix(&e, &e.relayer, 0, SOL)), err::STEALTH_OFF, "fund with Stealth off");
    expect_err(e.run(&s.set_ix(&s.sw.thief, true)), err::UNAUTHORIZED, "stranger switches Stealth on");
    expect_err(e.run(&s.set_ix(&e.relayer, true)), err::UNAUTHORIZED, "relayer switches Stealth on");
    let mut i = s.set_ix(&s.sw.w.guardian, true);
    i.accounts[0].is_signer = false;
    expect_err(e.run(&i), err::NOT_SIGNER, "guardian did not sign");
    let cu = e.ok(&s.set_ix(&s.sw.w.guardian, true), "guardian switches on");
    println!("stealth_set: {cu} CU");
    assert_eq!(s.sw.w.data(&e)[en::vault::STEALTH], 1);
    let v0 = e.lamports(&s.vault());
    e.ok(&s.fund_ix(&e, &e.relayer, 0, 2 * SOL), "fund");
    assert_eq!(v0 - e.lamports(&s.vault()), 2 * SOL + rent(en::stealth::LEN), "the vault pays amount + rent");
    let d = e.acc(&s.sub).data;
    assert_eq!((d[0], d[en::stealth::INDEX], d.len()), (en::DISC_STEALTH, 0, en::stealth::LEN));
    assert_eq!(&d[en::stealth::VAULT..en::stealth::VAULT + 32], s.vault().as_ref());
    assert_eq!(e.acc(&s.sub).owner, PID);
    let cu = e.ok(&s.fund_ix(&e, &e.relayer, 0, SOL), "top up");
    println!("stealth_fund top-up: {cu} CU");
    assert_eq!(e.lamports(&s.sub), 3 * SOL + rent(en::stealth::LEN));
    e.ok(&s.set_ix(&s.sw.w.guardian, false), "guardian switches off");
    expect_err(e.run(&s.fund_ix(&e, &e.relayer, 0, SOL)), err::STEALTH_OFF, "fund after switching off");
    // gathering back still works with Stealth off
    e.ok(&s.collect_ix(&e, &e.relayer, &s.sub, false), "collect with Stealth off");
    assert_eq!(e.lamports(&s.sub), rent(en::stealth::LEN));
}

#[test]
fn fund_checks() {
    let (e, s) = setup();
    expect_err(e.run(&s.fund_ix(&e, &s.sw.thief, 1, SOL)), err::UNAUTHORIZED, "fund signed by a stranger");
    expect_err(e.run(&s.fund_ix(&e, &s.sw.key, 1, SOL)), err::UNAUTHORIZED, "fund signed by the session key");
    expect_fail(e.run(&s.fund_ix(&e, &e.relayer, 1, 100 * SOL)), "more than the vault holds");
    let all = e.lamports(&s.vault()) - rent(en::vault::LEN);
    expect_err(e.run(&s.fund_ix(&e, &e.relayer, 0, all + 1)), err::INSUFFICIENT_FUNDS, "below the vault's rent");
    // a sub-wallet of another vault, or a wrong PDA
    let other = Wallet::new(&e, 0x52, FXMSS_SHAPE_BALANCED, 4);
    e.fund(&other.vault, 5 * SOL);
    let mut i = s.fund_ix(&e, &e.relayer, 0, SOL);
    i.accounts[2] = AccountMeta::new(other.vault, false);
    expect_err(e.run(&i), err::STEALTH_OFF, "other vault (Stealth off) into my sub-wallet");
    let mut i = s.fund_ix(&e, &e.relayer, 1, SOL);
    i.accounts[3] = AccountMeta::new(sub_pda(&other.vault, 1).0, false);
    expect_err(e.run(&i), err::BAD_PDA, "my vault into another vault's sub-wallet PDA");
    let mut i = s.fund_ix(&e, &e.relayer, 1, SOL);
    i.accounts[3] = AccountMeta::new(s.sw.thief, false);
    expect_err(e.run(&i), err::BAD_PDA, "fund into a plain address");
    // paused: no funding
    e.pause(true);
    expect_err(e.run(&s.fund_ix(&e, &e.relayer, 0, SOL)), err::PAUSED, "fund while paused");
    e.pause(false);
    // a pre-funded PDA still becomes a sub-wallet (griefing doesn't block it)
    let p = sub_pda(&s.vault(), 5).0;
    e.fund(&p, 1_000);
    e.ok(&s.fund_ix(&e, &e.relayer, 5, SOL), "fund a pre-funded PDA");
    assert_eq!(e.acc(&p).owner, PID);
    assert_eq!(e.lamports(&p), SOL + rent(en::stealth::LEN).max(1_000));
}

#[test]
fn trades_from_the_sub_wallet_under_the_vaults_key() {
    let (e, s) = setup();
    let v0 = e.lamports(&s.vault());
    let (r, cu) = s.buy(&e, SOL, 1_000_000);
    r.unwrap();
    println!("session_swap buy from a sub-wallet: {cu} CU");
    assert_eq!(e.tok(&s.tok), 1_000_000);
    assert_eq!(e.tok(&s.sw.vtok), 0, "the vault's own token account is untouched");
    assert_eq!(e.lamports(&s.vault()), v0, "the vault itself is not in the trade");
    assert_eq!(e.lamports(&s.sub), 3 * SOL - SOL - SOL / 100 + rent(en::stealth::LEN));
    // the vault's session state counts the trade (one set of limits for all addresses)
    let sd = e.acc(&s.sw.w.session(&s.sw.key)).data;
    assert_eq!(en::rd_u64(&sd, en::session::SPENT_TODAY), SOL);
    assert_eq!(en::rd_u64(&sd, en::session::TRADES), 1);
    let (r, cu) = s.sell(&e, 1_000_000, 2 * SOL);
    r.unwrap();
    println!("session_swap sell from a sub-wallet: {cu} CU");
    assert_eq!(e.tok(&s.tok), 0);
    // the vault's limits apply to the sub-wallet: per-trade 2 SOL, daily 3 SOL
    e.ok(&s.fund_ix(&e, &e.relayer, 0, 3 * SOL), "top up");
    expect_err(s.buy(&e, 2 * SOL + 1, 10), err::PER_TRADE_LIMIT, "over the per-trade limit");
    s.buy(&e, 2 * SOL, 10).0.unwrap();
    expect_err(s.buy(&e, 1, 10), err::DAILY_LIMIT, "daily limit shared with the vault");
    e.pause(true);
    expect_err(s.sell(&e, 10, 1), err::PAUSED, "trading from a sub-wallet while paused");
    e.pause(false);
}

#[test]
fn sub_wallet_trades_are_locked_like_the_vault() {
    let (e, s) = setup();
    // another vault's session key on my sub-wallet
    let other = Wallet::new(&e, 0x52, FXMSS_SHAPE_BALANCED, 4);
    e.fund(&other.vault, 5 * SOL);
    let okey = Pubkey::new_unique();
    other.create_session(&e, &okey, &degen_rules());
    let mut i = s.swap_ix(&e, buy(SOL / 10, 10), &s.sw.buy_ops(SOL / 10, 10));
    i.accounts[0] = AccountMeta::new_readonly(okey, true);
    i.accounts[4] = AccountMeta::new(other.session(&okey), false);
    expect_err(e.run(&i), err::BAD_ACCOUNT, "another vault's key on my sub-wallet");
    // a stranger's key with my session account
    let mut i = s.swap_ix(&e, buy(SOL / 10, 10), &s.sw.buy_ops(SOL / 10, 10));
    i.accounts[0] = AccountMeta::new_readonly(s.sw.thief, true);
    expect_err(e.run(&i), err::UNAUTHORIZED, "stranger's key");
    // the router sends the bought tokens / the sale proceeds to the thief
    let mut ops = op_transfer(R_WSOL, R_POOL_WSOL, R_VAULT, SOL, None);
    ops.extend(op_transfer(R_POOL_TOK, R_THIEF_TOK, R_POOL_AUTH, 1_000, Some(s.sw.pool_auth.1)));
    expect_err(e.run(&s.swap_ix(&e, buy(SOL, 1_000), &ops)), err::SLIPPAGE, "tokens bought for the thief");
    s.buy(&e, SOL / 2, 1_000).0.unwrap();
    let ops = op_transfer(R_VTOK, R_THIEF_TOK, R_VAULT, 1_000, None);
    expect_err(e.run(&s.swap_ix(&e, sell(1_000, 1), &ops)), err::SLIPPAGE, "tokens out for nothing");
    let ops = op_transfer(R_VAULT, R_THIEF, R_VAULT, SOL / 2, None);
    expect_fail(e.run(&s.swap_ix(&e, sell(1_000, 1), &ops)), "sub-wallet SOL straight to the thief");
    // the vault handed to the router from a sub-wallet trade
    let mut i = s.swap_ix(&e, buy(SOL / 10, 10), &s.sw.buy_ops(SOL / 10, 10));
    i.accounts.push(AccountMeta::new(s.vault(), false));
    expect_err(e.run(&i), err::FOREIGN_VAULT_ACCOUNT, "vault handed to the router");
    // SHRINCS-only actions never accept a sub-wallet as the vault
    let to = Pubkey::new_unique();
    s.sw.w.prepare(&e, &e.relayer, action::WITHDRAW_SOL, &[to.as_ref(), &SOL.to_le_bytes()], None);
    let mut i = s.sw.w.withdraw_sol_ix(&e.relayer, &to, SOL);
    i.accounts[0] = AccountMeta::new(s.sub, false);
    expect_err(e.run(&i), err::BAD_ACCOUNT, "withdraw_sol with a sub-wallet as the vault");
    e.ok(&close_buf(&s.sw.w, &e.relayer), "close buffer");
    let mut i = s.sw.w.revoke_guardian_ix(&s.sw.w.guardian, &s.sw.key, &e.relayer);
    i.accounts[1] = AccountMeta::new_readonly(s.sub, false);
    expect_err(e.run(&i), err::BAD_ACCOUNT, "guardian revoke via a sub-wallet");
}

/// Core rule: nothing leaves a sub-wallet except back to its vault or by a SHRINCS
/// signature of the vault's key, and pause never blocks it.
#[test]
fn withdraw_from_sub_wallet_only_by_shrincs_and_never_paused() {
    let (e, s) = setup();
    s.buy(&e, SOL, 5_000).0.unwrap();
    let to = Pubkey::new_unique();
    e.fund(&to, rent(0));
    let to_tok = e.token_acc(&s.sw.mint, &to, 0);
    // no signature, a signature over other terms, a foreign key, a plain-withdraw signature
    expect_fail(e.run(&s.wd_sol_ix(&e, &to, SOL / 2)), "no SHRINCS signature");
    s.sign_wd_sol(&e, &to, SOL / 2);
    expect_err(e.run(&s.wd_sol_ix(&e, &s.sw.thief, SOL / 2)), err::MESSAGE_MISMATCH, "recipient swapped after signing");
    expect_err(e.run(&s.wd_sol_ix(&e, &to, SOL)), err::MESSAGE_MISMATCH, "amount raised after signing");
    e.ok(&close_buf(&s.sw.w, &e.relayer), "close buffer");
    let (other, _) = sign::keygen(&[0x77; 48], FXMSS_SHAPE_BALANCED, 4).unwrap();
    let amt = (SOL / 2).to_le_bytes();
    s.sw.w.prepare_with(&e, &other, &e.relayer, action::STEALTH_WITHDRAW_SOL, &[s.sub.as_ref(), to.as_ref(), &amt], None);
    expect_err(e.run(&s.wd_sol_ix(&e, &to, SOL / 2)), err::BAD_SIGNATURE, "foreign SHRINCS key");
    e.ok(&close_buf(&s.sw.w, &e.relayer), "close buffer");
    s.sw.w.prepare(&e, &e.relayer, action::WITHDRAW_SOL, &[to.as_ref(), &amt], None);
    expect_err(e.run(&s.wd_sol_ix(&e, &to, SOL / 2)), err::MESSAGE_MISMATCH, "a vault-withdraw signature used on a sub-wallet");
    e.ok(&close_buf(&s.sw.w, &e.relayer), "close buffer");
    // a signature for sub-wallet 0 used on sub-wallet 1
    e.ok(&s.fund_ix(&e, &e.relayer, 1, SOL), "fund sub 1");
    s.sign_wd_sol(&e, &to, SOL / 2);
    let mut i = s.wd_sol_ix(&e, &to, SOL / 2);
    i.accounts[3] = AccountMeta::new(sub_pda(&s.vault(), 1).0, false);
    expect_err(e.run(&i), err::MESSAGE_MISMATCH, "signature for another sub-wallet");
    // the guardian, the relayer, the session key: none of them can send it out
    let mut i = s.collect_ix(&e, &s.sw.w.guardian, &s.sub, false);
    i.accounts[2] = AccountMeta::new(s.sw.thief, false);
    expect_fail(e.run(&i), "guardian collects into a non-vault");
    let other_w = Wallet::new(&e, 0x53, FXMSS_SHAPE_BALANCED, 4);
    let mut i = s.collect_ix(&e, &e.relayer, &s.sub, true);
    i.accounts[2] = AccountMeta::new(other_w.vault, false);
    expect_err(e.run(&i), err::BAD_ACCOUNT, "relayer collects into another vault");
    // honest SHRINCS withdrawal works while paused
    e.pause(true);
    let (t0, s0) = (e.lamports(&to), e.lamports(&s.sub));
    let (r, cu) = e.run(&s.wd_sol_ix(&e, &to, SOL / 2));
    r.unwrap();
    println!("stealth_withdraw SOL (paused): {cu} CU");
    assert_eq!(e.lamports(&to) - t0, SOL / 2);
    assert_eq!(s0 - e.lamports(&s.sub), SOL / 2);
    // never below the sub-wallet's rent
    let all = e.lamports(&s.sub) - rent(en::stealth::LEN);
    s.sign_wd_sol(&e, &to, all + 1);
    expect_err(e.run(&s.wd_sol_ix(&e, &to, all + 1)), err::INSUFFICIENT_FUNDS, "below the sub-wallet's rent");
    e.ok(&close_buf(&s.sw.w, &e.relayer), "close buffer");
    // tokens: SHRINCS only, to the signed destination, works while paused
    s.sign_wd_tok(&e, &to_tok, 2_000);
    expect_err(e.run(&s.wd_tok_ix(&e, &s.tok, &s.sw.thief_tok, 2_000)), err::MESSAGE_MISMATCH, "token destination swapped");
    let (r, cu) = e.run(&s.wd_tok_ix(&e, &s.tok, &to_tok, 2_000));
    r.unwrap();
    println!("stealth_withdraw tokens (paused): {cu} CU");
    assert_eq!((e.tok(&to_tok), e.tok(&s.tok)), (2_000, 3_000));
    e.pause(false);
}

#[test]
fn collect_back_to_the_vault() {
    let (e, s) = setup();
    s.buy(&e, SOL, 7_000).0.unwrap();
    expect_err(e.run(&s.collect_ix(&e, &s.sw.thief, &s.sub, false)), err::UNAUTHORIZED, "stranger collects");
    expect_err(e.run(&s.collect_ix(&e, &s.sw.key, &s.sub, false)), err::UNAUTHORIZED, "session key collects");
    let vt = s.sw.vtok;
    expect_err(e.run(&s.collect_tok_ix(&e, &e.relayer, &s.tok, &s.sw.thief_tok)), err::TOKEN_ACCOUNT_TAMPERED, "tokens collected to the thief");
    // works while paused, by the relayer or the guardian
    e.pause(true);
    let v0 = e.lamports(&s.vault());
    let cu = e.ok(&s.collect_tok_ix(&e, &e.relayer, &s.tok, &vt), "collect tokens");
    println!("stealth_collect tokens: {cu} CU");
    assert_eq!(e.tok(&vt), 7_000, "tokens are back in the vault");
    assert_eq!(e.lamports(&s.tok), 0, "sub-wallet token account closed");
    assert_eq!(e.lamports(&s.vault()) - v0, rent(165), "its rent to the vault");
    let sub_sol = e.lamports(&s.sub) - rent(en::stealth::LEN);
    let v1 = e.lamports(&s.vault());
    let cu = e.ok(&s.collect_ix(&e, &s.sw.w.guardian, &s.sub, false), "guardian collects SOL");
    println!("stealth_collect SOL: {cu} CU");
    assert_eq!(e.lamports(&s.vault()) - v1, sub_sol);
    assert_eq!(e.lamports(&s.sub), rent(en::stealth::LEN));
    let v2 = e.lamports(&s.vault());
    e.ok(&s.collect_ix(&e, &e.relayer, &s.sub, true), "close the sub-wallet");
    assert_eq!(e.lamports(&s.vault()) - v2, rent(en::stealth::LEN));
    assert_eq!(e.lamports(&s.sub), 0);
    e.pause(false);
    // the same index can be used again
    e.ok(&s.fund_ix(&e, &e.relayer, 0, SOL), "re-create sub-wallet 0");
    assert_eq!(e.acc(&s.sub).owner, PID);
}

#[test]
fn print_sizes() {
    println!("sub-wallet: {} bytes, rent {} lamports (Mollusk rent)", en::stealth::LEN, rent(en::stealth::LEN));
}
