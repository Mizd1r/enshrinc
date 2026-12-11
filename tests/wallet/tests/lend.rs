//! Lend your bag on Mollusk: mandate_create / mandate_settle / mandate_close / mandate_sweep,
//! and session_swap running on a mandate (the trader's trading account).
//!
//! Run: `cargo test --release -p wallet-tests --test lend -- --nocapture --test-threads=1`.
#![allow(dead_code)]

include!("common/mod.rs");

const SHARE: u16 = 2_000; // 20%
const AMOUNT: u64 = 2 * SOL;

fn mandate_pda(vault: &Pubkey, key: &Pubkey) -> (Pubkey, u8) {
    pda(&[en::SEED_MANDATE, vault.as_ref(), key.as_ref()], &PID)
}

/// Owner (vault + pool from the Swap fixture) lending `AMOUNT` to a trader.
struct Lend {
    sw: Swap,
    trader: Pubkey,
    payout: Pubkey,
    md: Pubkey,
    wsol: (Pubkey, u8),
    tok: Pubkey,
}

fn trader_rules(expires: i64) -> Vec<u8> {
    rules_blob(rules::MODE_ANY, en::ROUTES_ALL, 500, SOL, 10 * SOL, expires, &[])
}

fn create_params(key: &Pubkey, payout: &Pubkey, amount: u64, share: u16, r: &[u8]) -> Vec<u8> {
    let mut p = key.to_bytes().to_vec();
    p.extend(payout.to_bytes());
    p.extend(amount.to_le_bytes());
    p.extend(share.to_le_bytes());
    p.extend_from_slice(r);
    p
}

impl Lend {
    fn new(e: &Env) -> Lend {
        let sw = Swap::new(e, &degen_rules(), None);
        let trader = Pubkey::new_unique();
        let payout = Pubkey::new_unique();
        e.fund(&payout, SOL);
        let (md, _) = mandate_pda(&sw.w.vault, &trader);
        let wsol = pda(&[en::SEED_WSOL, md.as_ref()], &PID);
        let tok = e.token_acc(&sw.mint, &md, 0);
        Lend { sw, trader, payout, md, wsol, tok }
    }
    fn create_ix(&self, authority: &Pubkey, p: &[u8]) -> Instruction {
        let mut d = vec![ix::MANDATE_CREATE];
        d.extend_from_slice(p);
        Instruction {
            program_id: PID,
            accounts: vec![
                AccountMeta::new(self.sw.w.vault, false),
                AccountMeta::new(self.sw.w.sigbuf(authority), false),
                AccountMeta::new(*authority, true),
                AccountMeta::new(self.md, false),
                AccountMeta::new_readonly(SYSTEM, false),
            ],
            data: d,
        }
    }
    /// SHRINCS-sign and submit a mandate.
    fn create_with(&self, e: &Env, amount: u64, share: u16, r: &[u8]) -> (R, u64) {
        let p = create_params(&self.trader, &self.payout, amount, share, r);
        self.sw.w.prepare(e, &e.relayer, action::CREATE_MANDATE, &[&p], None);
        e.run(&self.create_ix(&e.relayer, &p))
    }
    fn data(&self, e: &Env) -> Vec<u8> {
        e.acc(&self.md).data
    }
    fn u64(&self, e: &Env, o: usize) -> u64 {
        en::rd_u64(&self.data(e), o)
    }
    fn equity(&self, e: &Env) -> u64 {
        e.lamports(&self.md) - rent(en::mandate::LEN)
    }
    /// The Swap fixture's instruction, re-pointed at the mandate: trader key signs, the
    /// mandate is the trading account and its own session, its temp wSOL PDA and token account.
    fn swap_ix(&self, e: &Env, a: SwapArgs, ops: &[u8]) -> Instruction {
        let mut i = self.sw.ix(e, a, ops, &[]);
        i.data[29] = self.wsol.1;
        i.accounts[0] = AccountMeta::new_readonly(self.trader, true);
        i.accounts[3] = AccountMeta::new(self.md, false);
        i.accounts[4] = AccountMeta::new(self.md, false);
        i.accounts[5] = AccountMeta::new(self.wsol.0, false);
        i.accounts[7] = AccountMeta::new(self.tok, false);
        i.accounts[13 + R_VAULT as usize] = AccountMeta::new(self.md, false);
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
    fn settle_ix(&self, e: &Env) -> Instruction {
        Instruction {
            program_id: PID,
            accounts: vec![AccountMeta::new(self.md, false), AccountMeta::new(self.payout, false), AccountMeta::new_readonly(e.config, false)],
            data: vec![ix::MANDATE_SETTLE],
        }
    }
    fn close_ix(&self, e: &Env, signer: &Pubkey, is_signer: bool) -> Instruction {
        Instruction {
            program_id: PID,
            accounts: vec![
                AccountMeta::new_readonly(*signer, is_signer),
                AccountMeta::new(self.sw.w.vault, false),
                AccountMeta::new(self.md, false),
                AccountMeta::new(self.payout, false),
            ],
            data: vec![ix::MANDATE_CLOSE],
        }
    }
    fn sweep_ix(&self, e: &Env, from: &Pubkey, mint: &Pubkey, to: &Pubkey) -> Instruction {
        Instruction {
            program_id: PID,
            accounts: vec![
                AccountMeta::new(self.md, false),
                AccountMeta::new(self.sw.w.vault, false),
                AccountMeta::new(*from, false),
                AccountMeta::new_readonly(*mint, false),
                AccountMeta::new(*to, false),
                AccountMeta::new_readonly(pk(en::TOKEN_PROGRAM), false),
            ],
            data: vec![ix::MANDATE_SWEEP],
        }
    }
}

fn setup() -> (Env, Lend) {
    let e = Env::new();
    let l = Lend::new(&e);
    let (r, cu) = l.create_with(&e, AMOUNT, SHARE, &trader_rules(NOW + 86_400 * 30));
    r.unwrap_or_else(|x| panic!("mandate_create: {x}"));
    println!("mandate_create: {cu} CU");
    (e, l)
}

#[test]
fn mandate_create_moves_funds_and_records_terms() {
    let e = Env::new();
    let l = Lend::new(&e);
    let v0 = e.lamports(&l.sw.w.vault);
    let n0 = l.sw.w.nonce(&e);
    let (r, cu) = l.create_with(&e, AMOUNT, SHARE, &trader_rules(NOW + 86_400 * 30));
    r.unwrap();
    println!("mandate_create: {cu} CU");
    assert_eq!(v0 - e.lamports(&l.sw.w.vault), AMOUNT + rent(en::mandate::LEN), "the vault funds amount + rent");
    assert_eq!(l.sw.w.nonce(&e), n0 + 1);
    let d = l.data(&e);
    assert_eq!(d[0], en::DISC_MANDATE);
    assert_eq!(d.len(), en::mandate::LEN);
    assert_eq!(&d[en::session::VAULT..en::session::VAULT + 32], l.sw.w.vault.as_ref());
    assert_eq!(&d[en::session::KEY..en::session::KEY + 32], l.trader.as_ref());
    assert_eq!(&d[en::mandate::PAYOUT..en::mandate::PAYOUT + 32], l.payout.as_ref());
    assert_eq!(u16::from_le_bytes([d[en::mandate::SHARE_BPS], d[en::mandate::SHARE_BPS + 1]]), SHARE);
    assert_eq!(en::rd_u64(&d, en::mandate::HWM), AMOUNT);
    assert_eq!(en::rd_u64(&d, en::mandate::DEPOSIT), AMOUNT);
    assert_eq!(en::rd_u64(&d, en::mandate::CREATED_AT) as i64, NOW);
    assert_eq!(&d[en::session::RENT_PAYER..en::session::RENT_PAYER + 32], l.sw.w.vault.as_ref());
    assert_eq!(l.equity(&e), AMOUNT);
    println!("mandate rent: {} lamports ({} bytes)", rent(en::mandate::LEN), en::mandate::LEN);
}

#[test]
fn mandate_create_checks() {
    let e = Env::new();
    let l = Lend::new(&e);
    let r = trader_rules(NOW + 86_400);
    let cb = || e.ok(&close_buf(&l.sw.w, &e.relayer), "close buffer");
    expect_err(l.create_with(&e, AMOUNT, en::MAX_SHARE_BPS + 1, &r), err::BAD_RULES, "share over 50%");
    cb();
    expect_err(l.create_with(&e, 0, SHARE, &r), err::BAD_RULES, "zero amount");
    cb();
    expect_fail(l.create_with(&e, 100 * SOL, SHARE, &r), "more than the vault holds");
    cb();
    let mut bad = r.clone();
    bad[1] = 0;
    expect_err(l.create_with(&e, AMOUNT, SHARE, &bad), err::BAD_RULES, "no routes");
    cb();
    // terms that differ from what SHRINCS signed
    let p = create_params(&l.trader, &l.payout, AMOUNT, SHARE, &r);
    l.sw.w.prepare(&e, &e.relayer, action::CREATE_MANDATE, &[&p], None);
    let evil = create_params(&l.trader, &l.sw.thief, AMOUNT, SHARE, &r);
    expect_err(e.run(&l.create_ix(&e.relayer, &evil)), err::MESSAGE_MISMATCH, "payout swapped after signing");
    let more = create_params(&l.trader, &l.payout, AMOUNT, en::MAX_SHARE_BPS, &r);
    expect_err(e.run(&l.create_ix(&e.relayer, &more)), err::MESSAGE_MISMATCH, "share raised after signing");
    e.ok(&close_buf(&l.sw.w, &e.relayer), "close buffer");
    // signed by another SHRINCS key
    let (other, _) = sign::keygen(&[0x77; 48], FXMSS_SHAPE_BALANCED, 4).unwrap();
    l.sw.w.prepare_with(&e, &other, &e.relayer, action::CREATE_MANDATE, &[&p], None);
    expect_err(e.run(&l.create_ix(&e.relayer, &p)), err::BAD_SIGNATURE, "foreign SHRINCS key");
    e.ok(&close_buf(&l.sw.w, &e.relayer), "close buffer");
    // signed as another action (a session key with the same bytes can't become a mandate)
    l.sw.w.prepare(&e, &e.relayer, action::CREATE_SESSION, &[&p], None);
    expect_err(e.run(&l.create_ix(&e.relayer, &p)), err::MESSAGE_MISMATCH, "create_session signature");
    e.ok(&close_buf(&l.sw.w, &e.relayer), "close buffer");
    // payout = the mandate itself
    let self_pay = create_params(&l.trader, &l.md, AMOUNT, SHARE, &r);
    l.sw.w.prepare(&e, &e.relayer, action::CREATE_MANDATE, &[&self_pay], None);
    expect_err(e.run(&l.create_ix(&e.relayer, &self_pay)), err::BAD_ACCOUNT, "payout is the mandate");
    e.ok(&close_buf(&l.sw.w, &e.relayer), "close buffer");
    // wrong PDA
    l.sw.w.prepare(&e, &e.relayer, action::CREATE_MANDATE, &[&p], None);
    let mut i = l.create_ix(&e.relayer, &p);
    i.accounts[3] = AccountMeta::new(mandate_pda(&l.sw.w.vault, &Pubkey::new_unique()).0, false);
    expect_err(e.run(&i), err::BAD_PDA, "mandate PDA of another key");
    e.ok(&l.create_ix(&e.relayer, &p), "honest mandate after all rejections");
    expect_fail(l.create_with(&e, AMOUNT, SHARE, &r), "same trader key twice");
}

fn close_buf(w: &Wallet, authority: &Pubkey) -> Instruction {
    Instruction {
        program_id: PID,
        accounts: vec![AccountMeta::new(*authority, true), AccountMeta::new(w.sigbuf(authority), false)],
        data: vec![ix::CLOSE_SIG_BUFFER],
    }
}

#[test]
fn trader_trades_and_is_paid_only_from_realized_profit_above_hwm() {
    let (e, l) = setup();
    let fee = |x: u64| x / 100; // fee_bps 100 in the fixture
    // buy: position opens, equity drops, nothing is due
    let (r, cu) = l.buy(&e, SOL, 1_000_000);
    r.unwrap();
    println!("session_swap buy on a mandate: {cu} CU");
    let d = l.data(&e);
    assert_eq!(d[en::mandate::N_POS], 1);
    assert_eq!(&d[en::mandate::POS..en::mandate::POS + 32], l.sw.mint.as_ref());
    assert_eq!(e.tok(&l.tok), 1_000_000);
    assert_eq!(l.equity(&e), AMOUNT - SOL - fee(SOL));
    assert_eq!(e.tok(&l.sw.vtok), 0, "the owner's own token account is untouched");
    expect_err(e.run(&l.settle_ix(&e)), err::MANDATE_OPEN, "settle with an open position");
    // partial sell at a profit: still open, still nothing paid
    l.sell(&e, 400_000, SOL).0.unwrap();
    expect_err(e.run(&l.settle_ix(&e)), err::MANDATE_OPEN, "settle after a partial sell");
    // sell the rest: flat
    let (r, cu) = l.sell(&e, 600_000, SOL);
    r.unwrap();
    println!("session_swap sell on a mandate: {cu} CU");
    assert_eq!(l.data(&e)[en::mandate::N_POS], 0);
    let eq = l.equity(&e);
    assert_eq!(eq, AMOUNT - SOL - fee(SOL) + 2 * (SOL - fee(SOL)));
    let due = (eq - AMOUNT) * SHARE as u64 / 10_000;
    let p0 = e.lamports(&l.payout);
    let cu = e.ok(&l.settle_ix(&e), "settle");
    println!("mandate_settle: {cu} CU; paid {due} lamports on {} profit", eq - AMOUNT);
    assert_eq!(e.lamports(&l.payout) - p0, due);
    assert_eq!(l.u64(&e, en::mandate::HWM), eq - due);
    assert_eq!(l.u64(&e, en::mandate::PAID), due);
    assert_eq!(l.equity(&e), eq - due);
    // nothing more is due at the new mark
    e.ok(&l.settle_ix(&e), "settle again");
    assert_eq!(e.lamports(&l.payout) - p0, due, "paid once");
    // a losing round trip, then a recovery to just below the mark: still nothing
    let hwm = l.u64(&e, en::mandate::HWM);
    l.buy(&e, SOL, 1_000).0.unwrap();
    l.sell(&e, 1_000, SOL / 2).0.unwrap();
    let low = l.equity(&e);
    assert!(low < hwm);
    l.buy(&e, SOL / 10, 1_000).0.unwrap();
    l.sell(&e, 1_000, SOL / 10 + (hwm - low) / 2).0.unwrap();
    assert!(l.equity(&e) < hwm);
    e.ok(&l.settle_ix(&e), "settle below the mark");
    assert_eq!(e.lamports(&l.payout) - p0, due, "nothing paid below the high-water mark");
    // above the mark again: paid only on the part above it
    l.buy(&e, SOL / 10, 1_000).0.unwrap();
    l.sell(&e, 1_000, SOL / 10 + hwm).0.unwrap();
    let eq2 = l.equity(&e);
    e.ok(&l.settle_ix(&e), "settle above the mark");
    assert_eq!(e.lamports(&l.payout) - p0, due + (eq2 - hwm) * SHARE as u64 / 10_000);
    let d = l.data(&e);
    assert_eq!(en::rd_u64(&d, en::session::TRADES), 9);
    assert!(en::rd_u64(&d, en::session::VOLUME) > 0);
}

#[test]
fn trader_cannot_withdraw_or_reach_the_owner() {
    let (e, l) = setup();
    // the router tries to send the bought tokens to the thief
    let mut ops = op_transfer(R_WSOL, R_POOL_WSOL, R_VAULT, SOL, None);
    ops.extend(op_transfer(R_POOL_TOK, R_THIEF_TOK, R_POOL_AUTH, 1_000, Some(l.sw.pool_auth.1)));
    expect_err(e.run(&l.swap_ix(&e, buy(SOL, 1_000), &ops)), err::SLIPPAGE, "tokens bought for the thief");
    // sell where the SOL goes to the thief
    l.buy(&e, SOL / 2, 1_000).0.unwrap();
    let mut ops = op_transfer(R_VTOK, R_POOL_TOK, R_VAULT, 1_000, None);
    ops.extend(op_transfer(R_POOL_WSOL, R_THIEF, R_POOL_AUTH, SOL, Some(l.sw.pool_auth.1)));
    expect_fail(e.run(&l.swap_ix(&e, sell(1_000, SOL), &ops)), "sale proceeds to the thief");
    // the router moves the mandate's tokens straight to the thief
    let ops = op_transfer(R_VTOK, R_THIEF_TOK, R_VAULT, 1_000, None);
    expect_err(e.run(&l.swap_ix(&e, sell(1_000, 1), &ops)), err::SLIPPAGE, "tokens out for nothing");
    // the trader's key is not a session of the vault
    let mut i = l.swap_ix(&e, buy(SOL / 10, 10), &l.sw.buy_ops(SOL / 10, 10));
    i.accounts[3] = AccountMeta::new(l.sw.w.vault, false);
    expect_fail(e.run(&i), "trader key on the owner's vault");
    // the mandate as the session of the vault (rules, key: its own)
    let mut i = l.sw.ix(&e, buy(SOL / 10, 10), &l.sw.buy_ops(SOL / 10, 10), &[]);
    i.accounts[0] = AccountMeta::new_readonly(l.trader, true);
    i.accounts[4] = AccountMeta::new(l.md, false);
    expect_err(e.run(&i), err::BAD_ACCOUNT, "mandate as the vault's session");
    // owner's session key on the mandate
    let mut i = l.swap_ix(&e, buy(SOL / 10, 10), &l.sw.buy_ops(SOL / 10, 10));
    i.accounts[0] = AccountMeta::new_readonly(l.sw.key, true);
    expect_err(e.run(&i), err::UNAUTHORIZED, "another key on the mandate");
    // the owner's token account handed to the router from a mandate trade
    let mut i = l.swap_ix(&e, buy(SOL / 10, 10), &l.sw.buy_ops(SOL / 10, 10));
    i.accounts.push(AccountMeta::new(l.sw.w.vault, false));
    expect_err(e.run(&i), err::FOREIGN_VAULT_ACCOUNT, "owner's vault handed to the router");
    // SHRINCS-only actions don't accept a mandate
    l.sw.w.prepare(&e, &e.relayer, action::REVOKE_SESSION, &[l.trader.as_ref()], None);
    let mut i = l.sw.w.revoke_ix(&e.relayer, &l.trader, &e.relayer);
    i.accounts[3] = AccountMeta::new(l.md, false);
    expect_err(e.run(&i), err::BAD_ACCOUNT, "revoke_session on a mandate");
    e.ok(&close_buf(&l.sw.w, &e.relayer), "close buffer");
    let mut i = l.sw.w.revoke_guardian_ix(&l.sw.w.guardian, &l.trader, &e.relayer);
    i.accounts[2] = AccountMeta::new(l.md, false);
    expect_err(e.run(&i), err::BAD_ACCOUNT, "guardian revoke on a mandate");
    // limits of the signed rules apply
    expect_err(l.buy(&e, 2 * SOL, 10), err::PER_TRADE_LIMIT, "over the per-trade limit");
    e.pause(true);
    expect_err(l.buy(&e, SOL / 10, 10), err::PAUSED, "paused");
    e.pause(false);
}

#[test]
fn positions_capped() {
    let (e, l) = setup();
    for i in 0..en::MAX_POSITIONS {
        let m = e.mint(6);
        let pool = e.token_acc(&m, &l.sw.pool_auth.0, 1 << 40);
        let mt = e.token_acc(&m, &l.md, 0);
        let mut x = l.swap_ix(&e, buy(SOL / 100, 10), &l.sw.buy_ops(SOL / 100, 10));
        x.accounts[7] = AccountMeta::new(mt, false);
        x.accounts[8] = AccountMeta::new_readonly(m, false);
        x.accounts[13 + R_VTOK as usize] = AccountMeta::new(mt, false);
        x.accounts[13 + R_POOL_TOK as usize] = AccountMeta::new(pool, false);
        x.accounts[13 + R_THIEF_TOK as usize] = AccountMeta::new(pool, false);
        let r = e.run(&x);
        if i + 1 < en::MAX_POSITIONS {
            r.0.unwrap();
        } else {
            r.0.unwrap();
            assert_eq!(l.data(&e)[en::mandate::N_POS] as usize, en::MAX_POSITIONS);
        }
    }
    expect_err(l.buy(&e, SOL / 100, 10), err::MANDATE_FULL, "ninth position");
}

#[test]
fn close_flat_pays_due_share_and_returns_everything() {
    let (e, l) = setup();
    l.buy(&e, SOL, 1_000).0.unwrap();
    l.sell(&e, 1_000, 2 * SOL).0.unwrap();
    let eq = l.equity(&e);
    let due = (eq - AMOUNT) * SHARE as u64 / 10_000;
    // only the guardian before expiry
    expect_err(e.run(&l.close_ix(&e, &l.trader, true)), err::UNAUTHORIZED, "trader closes");
    expect_err(e.run(&l.close_ix(&e, &l.sw.thief, true)), err::UNAUTHORIZED, "stranger closes");
    expect_err(e.run(&l.close_ix(&e, &l.sw.w.guardian, false)), err::UNAUTHORIZED, "guardian did not sign");
    let mut i = l.close_ix(&e, &l.sw.w.guardian, true);
    i.accounts[3] = AccountMeta::new(l.sw.thief, false);
    expect_err(e.run(&i), err::BAD_ACCOUNT, "payout swapped at close");
    // closing works while paused
    e.pause(true);
    let (v0, p0) = (e.lamports(&l.sw.w.vault), e.lamports(&l.payout));
    let cu = e.ok(&l.close_ix(&e, &l.sw.w.guardian, true), "guardian closes");
    println!("mandate_close: {cu} CU");
    assert_eq!(e.lamports(&l.payout) - p0, due);
    assert_eq!(e.lamports(&l.sw.w.vault) - v0, eq - due + rent(en::mandate::LEN), "SOL and rent back to the vault");
    assert_eq!(e.lamports(&l.md), 0);
    e.pause(false);
    expect_fail(l.buy(&e, SOL / 10, 10), "trading a closed mandate");
}

#[test]
fn close_with_open_positions_then_sweep_to_owner() {
    let (e, l) = setup();
    l.buy(&e, SOL, 5_000).0.unwrap();
    let eq = l.equity(&e);
    // sweeping an open mandate is refused
    let vt = l.sw.vtok;
    expect_err(e.run(&l.sweep_ix(&e, &l.tok, &l.sw.mint, &vt)), err::MANDATE_CLOSED, "sweep before close");
    let (v0, p0) = (e.lamports(&l.sw.w.vault), e.lamports(&l.payout));
    e.ok(&l.close_ix(&e, &l.sw.w.guardian, true), "close with a position open");
    assert_eq!(e.lamports(&l.payout), p0, "no share on unrealized positions");
    assert_eq!(e.lamports(&l.sw.w.vault) - v0, eq);
    assert_eq!(l.data(&e)[en::mandate::CLOSED], 1);
    expect_err(l.sell(&e, 5_000, SOL), err::MANDATE_CLOSED, "trader sells after close");
    expect_err(e.run(&l.settle_ix(&e)), err::MANDATE_CLOSED, "settle after close");
    expect_err(e.run(&l.close_ix(&e, &l.sw.w.guardian, true)), err::MANDATE_CLOSED, "close twice");
    // sweep only into the owner's vault token account
    expect_err(e.run(&l.sweep_ix(&e, &l.tok, &l.sw.mint, &l.sw.thief_tok)), err::TOKEN_ACCOUNT_TAMPERED, "sweep to the thief");
    let mut i = l.sweep_ix(&e, &l.tok, &l.sw.mint, &vt);
    i.accounts[1] = AccountMeta::new(Wallet::new(&e, 0x52, FXMSS_SHAPE_BALANCED, 4).vault, false);
    expect_err(e.run(&i), err::BAD_ACCOUNT, "sweep into another vault");
    let v1 = e.lamports(&l.sw.w.vault);
    let cu = e.ok(&l.sweep_ix(&e, &l.tok, &l.sw.mint, &vt), "sweep");
    println!("mandate_sweep: {cu} CU");
    assert_eq!(e.tok(&vt), 5_000, "position is the owner's");
    assert_eq!(e.lamports(&l.tok), 0, "mandate token account closed");
    assert_eq!(e.lamports(&l.md), 0, "last sweep closes the mandate");
    assert_eq!(e.lamports(&l.sw.w.vault) - v1, rent(165) + rent(en::mandate::LEN), "rents back to the vault");
}

#[test]
fn expired_mandate_anyone_closes() {
    let mut e = Env::new();
    let l = Lend::new(&e);
    l.create_with(&e, AMOUNT, SHARE, &trader_rules(NOW + 3_600)).0.unwrap();
    l.buy(&e, SOL / 2, 100).0.unwrap();
    l.sell(&e, 100, SOL).0.unwrap();
    expect_err(e.run(&l.close_ix(&e, &l.sw.thief, false)), err::UNAUTHORIZED, "stranger before expiry");
    e.set_time(NOW + 3_600);
    expect_err(l.buy(&e, SOL / 10, 10), err::SESSION_EXPIRED, "trading after expiry");
    let p0 = e.lamports(&l.payout);
    e.ok(&l.close_ix(&e, &l.sw.thief, false), "anyone closes after expiry");
    assert!(e.lamports(&l.payout) > p0, "trader paid the due share at close");
}

#[test]
fn close_never_blocked_by_payout_account() {
    let (e, l) = setup();
    l.buy(&e, SOL / 2, 100).0.unwrap();
    // profit ~1.9M lamports -> 20% share ~380k, below the rent minimum of an empty account
    l.sell(&e, 100, SOL / 2 + 12_000_000).0.unwrap();
    assert!(l.equity(&e) > AMOUNT && (l.equity(&e) - AMOUNT) / 5 < rent(0));
    // payout that can't take a tiny share (empty account, share below rent)
    let mut a = e.acc(&l.payout);
    a.lamports = 0;
    e.put(&l.payout, a);
    // (settle into it is rejected by the runtime's rent check; Mollusk panics on that, so not run here)
    let v0 = e.lamports(&l.sw.w.vault);
    let eq = l.equity(&e);
    e.ok(&l.close_ix(&e, &l.sw.w.guardian, true), "close still works");
    assert_eq!(e.lamports(&l.sw.w.vault) - v0, eq + rent(en::mandate::LEN), "the unpaid share stays with the owner");
}

#[test]
fn prefunded_mandate_address_is_deposit_not_profit() {
    let e = Env::new();
    let l = Lend::new(&e);
    e.fund(&l.md, SOL); // someone (the trader?) sends SOL to the PDA first
    let (r, _) = l.create_with(&e, AMOUNT, SHARE, &trader_rules(NOW + 86_400));
    r.unwrap();
    assert_eq!(l.u64(&e, en::mandate::HWM), AMOUNT + SOL);
    let p0 = e.lamports(&l.payout);
    e.ok(&l.settle_ix(&e), "settle");
    assert_eq!(e.lamports(&l.payout), p0, "a donation is not profit");
}
