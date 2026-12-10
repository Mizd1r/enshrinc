//! `programs/enshrinc` (Pinocchio) on Mollusk (Agave 4.4 SVM).
//! Build first: `cargo build-sbf --arch v3` in programs/enshrinc and tests/mock_router.
//! Run: `cargo test --release -p wallet-tests --test program -- --nocapture --test-threads=1`.
//!
//! The mock router is loaded at the Jupiter v6 address and replays token ops given in its
//! instruction data, so one test can be an honest swap and the next a malicious router.

#![allow(dead_code)]

include!("common/mod.rs");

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

// ---------------------------------------------------------------------------
// Direct routes (pump.fun curve, PumpSwap) with the mock at the venue addresses:
// the program must price the execution against the venue's own reserves, even when the
// relayer's quote / min_out would let a bad fill through.
// ---------------------------------------------------------------------------

fn direct_rules() -> Vec<u8> {
    // 1% max slippage, both direct routes, any token
    rules_blob(rules::MODE_ANY, en::ROUTE_PUMP_FUN | en::ROUTE_PUMP_SWAP, 100, 5 * SOL, 20 * SOL, NOW + 86_400, &[])
}

fn direct_args(sd: u8, route: u8, amount_in: u64) -> SwapArgs {
    // relayer quote deliberately lax: min_out = quote_out = 1
    SwapArgs { side: sd, route, fee_bps: 100, amount_in, min_out: 1, quote_out: 1 }
}

fn direct_ix(e: &Env, sw: &Swap, a: SwapArgs, router_data: Vec<u8>, route: Vec<AccountMeta>) -> Instruction {
    let mut i = sw.ix(e, a, &router_data, &[]);
    i.accounts.truncate(13);
    i.accounts.extend(route);
    i
}

fn fair_buy(sol_res: u64, tok_res: u64, sol_in: u64) -> u64 {
    let x = sol_in as u128 * 10_000 / (10_000 + en::VENUE_FEE_CAP_BPS as u128);
    (tok_res as u128 * x / (sol_res as u128 + x)) as u64
}
fn fair_sell(sol_res: u64, tok_res: u64, tok_in: u64) -> u64 {
    let g = sol_res as u128 * tok_in as u128 / (tok_res as u128 + tok_in as u128);
    (g * (10_000 - en::VENUE_FEE_CAP_BPS as u128) / 10_000) as u64
}

struct AmmMock {
    pool: Pubkey,
    pool_tok: Pubkey,
    pool_wsol: Pubkey,
    auth: (Pubkey, u8),
}

const AMM_SOL: u64 = 1000 * SOL;
const AMM_TOK: u64 = 1 << 40;

fn amm_pool_data(mint: &Pubkey, base: &Pubkey, quote: &Pubkey, vq: i128) -> Vec<u8> {
    let mut d = vec![0u8; 300];
    d[..8].copy_from_slice(&en::amm::POOL_DISC);
    d[en::amm::BASE_MINT..en::amm::BASE_MINT + 32].copy_from_slice(mint.as_ref());
    d[en::amm::QUOTE_MINT..en::amm::QUOTE_MINT + 32].copy_from_slice(&en::WSOL_MINT);
    d[en::amm::POOL_BASE..en::amm::POOL_BASE + 32].copy_from_slice(base.as_ref());
    d[en::amm::POOL_QUOTE..en::amm::POOL_QUOTE + 32].copy_from_slice(quote.as_ref());
    d[en::amm::VIRTUAL_QUOTE..en::amm::VIRTUAL_QUOTE + 16].copy_from_slice(&vq.to_le_bytes());
    d
}

impl AmmMock {
    fn new(e: &Env, sw: &Swap) -> AmmMock {
        let auth = pda(&[b"pool"], &pk(en::PUMP_SWAP));
        let pool_wsol = e.wsol_acc(&auth.0, AMM_SOL);
        let pool_tok = e.token_acc(&sw.mint, &auth.0, AMM_TOK);
        let pool = Pubkey::new_unique();
        let m = AmmMock { pool, pool_tok, pool_wsol, auth };
        m.set_pool(e, amm_pool_data(&sw.mint, &pool_tok, &pool_wsol, 0), pk(en::PUMP_SWAP));
        m
    }
    fn set_pool(&self, e: &Env, data: Vec<u8>, owner: Pubkey) {
        e.put(&self.pool, Account { lamports: rent(data.len()), data, owner, executable: false, rent_epoch: 0 });
    }
    /// v2 layout: 0 pool, 1 user, 2 global_config, 3 base_mint, 4 quote_mint, 5 user_base,
    /// 6 user_quote, 7 pool_base, 8 pool_quote, 9/10 token programs, 11 system, 12.. extra
    fn accounts(&self, sw: &Swap) -> Vec<AccountMeta> {
        let tp = pk(en::TOKEN_PROGRAM);
        let mut v = vec![
            AccountMeta::new(self.pool, false),
            AccountMeta::new(sw.w.vault, false),
            AccountMeta::new_readonly(Pubkey::new_unique(), false),
            AccountMeta::new_readonly(sw.mint, false),
            AccountMeta::new_readonly(pk(en::WSOL_MINT), false),
            AccountMeta::new(sw.vtok, false),
            AccountMeta::new(sw.wsol.0, false),
            AccountMeta::new(self.pool_tok, false),
            AccountMeta::new(self.pool_wsol, false),
            AccountMeta::new_readonly(tp, false),
            AccountMeta::new_readonly(tp, false),
            AccountMeta::new_readonly(SYSTEM, false),
            AccountMeta::new_readonly(self.auth.0, false),
        ];
        while v.len() < 17 {
            v.push(AccountMeta::new_readonly(Pubkey::new_unique(), false));
        }
        v
    }
    fn buy(&self, disc: [u8; 8], sol: u64, tokens: u64) -> Vec<u8> {
        let mut o = disc.to_vec();
        o.extend(op_transfer(6, 8, 1, sol, None));
        o.extend(op_transfer(7, 5, 12, tokens, Some(self.auth.1)));
        o
    }
    fn sell(&self, disc: [u8; 8], tokens: u64, sol: u64) -> Vec<u8> {
        let mut o = disc.to_vec();
        o.extend(op_transfer(5, 7, 1, tokens, None));
        o.extend(op_transfer(8, 6, 12, sol, Some(self.auth.1)));
        o
    }
}

#[test]
fn direct_pumpswap_priced_against_pool_reserves() {
    let e = Env::new();
    let sw = Swap::new(&e, &direct_rules(), None);
    let p = AmmMock::new(&e, &sw);
    let a = direct_args(side::BUY, en::ROUTE_PUMP_SWAP, SOL);
    let fair = fair_buy(AMM_SOL, AMM_TOK, SOL);

    // a fill 2% under the pool price fails although min_out = 1 (key allows 1%)
    let bad = fair * 98 / 100;
    expect_err(e.run(&direct_ix(&e, &sw, a, p.buy(en::amm::BUY_V2, SOL, bad), p.accounts(&sw))), err::SLIPPAGE, "PumpSwap buy 2% under pool price");
    // within 1%: ok; exact fair price with v1 `buy` too
    let cu = e.ok(&direct_ix(&e, &sw, a, p.buy(en::amm::BUY_V2, SOL, fair * 995 / 1000), p.accounts(&sw)), "PumpSwap buy_v2 at pool price");
    println!("session_swap PumpSwap buy: {cu} CU");
    let fair2 = fair_buy(AMM_SOL + SOL, AMM_TOK - fair * 995 / 1000, SOL / 2);
    e.ok(&direct_ix(&e, &sw, direct_args(side::BUY, en::ROUTE_PUMP_SWAP, SOL / 2), p.buy(en::amm::BUY, SOL / 2, fair2), p.accounts(&sw)), "PumpSwap v1 buy");
    assert_eq!(e.tok(&sw.vtok), fair * 995 / 1000 + fair2);

    // sell: reserves now moved; price against the live pool
    let (sr, tr) = (e.tok(&p.pool_wsol), e.tok(&p.pool_tok));
    let t = e.tok(&sw.vtok) / 2;
    let fs = fair_sell(sr, tr, t);
    let s = direct_args(side::SELL, en::ROUTE_PUMP_SWAP, t);
    expect_err(e.run(&direct_ix(&e, &sw, s, p.sell(en::amm::SELL_V2, t, fs * 97 / 100), p.accounts(&sw))), err::SLIPPAGE, "PumpSwap sell 3% under pool price");
    let v0 = e.lamports(&sw.w.vault);
    let cu = e.ok(&direct_ix(&e, &sw, s, p.sell(en::amm::SELL_V2, t, fs), p.accounts(&sw)), "PumpSwap sell_v2 at pool price");
    println!("session_swap PumpSwap sell: {cu} CU");
    assert_eq!(e.lamports(&sw.w.vault), v0 + fs - fs / 100);

    // effective quote reserves = vault balance + virtual_quote_reserves (signed i128)
    let (sr, tr) = (e.tok(&p.pool_wsol), e.tok(&p.pool_tok));
    let q = sr as i128 / 2;
    p.set_pool(&e, amm_pool_data(&sw.mint, &p.pool_tok, &p.pool_wsol, -q), pk(en::PUMP_SWAP));
    let raw_fair = fair_buy(sr, tr, SOL / 10);
    let a = direct_args(side::BUY, en::ROUTE_PUMP_SWAP, SOL / 10);
    // with half the quote reserves virtual-negative, the fair fill roughly doubles
    expect_err(e.run(&direct_ix(&e, &sw, a, p.buy(en::amm::BUY_V2, SOL / 10, raw_fair), p.accounts(&sw))), err::SLIPPAGE, "fill priced on raw vault balance, not effective reserves");
    e.ok(&direct_ix(&e, &sw, a, p.buy(en::amm::BUY_V2, SOL / 10, fair_buy(sr - q as u64, tr, SOL / 10)), p.accounts(&sw)), "fill on effective reserves");
}

#[test]
fn direct_pumpswap_route_checks() {
    let e = Env::new();
    let sw = Swap::new(&e, &direct_rules(), None);
    let p = AmmMock::new(&e, &sw);
    let a = direct_args(side::BUY, en::ROUTE_PUMP_SWAP, SOL / 10);
    let fair = fair_buy(AMM_SOL, AMM_TOK, SOL / 10);
    let ops = p.buy(en::amm::BUY_V2, SOL / 10, fair);
    let run = |data: Vec<u8>, f: &dyn Fn(&mut Vec<AccountMeta>)| {
        let mut r = p.accounts(&sw);
        f(&mut r);
        e.run(&direct_ix(&e, &sw, a, data, r))
    };
    let other = e.mint(6);
    let thief_tok = e.token_acc(&sw.mint, &sw.thief, AMM_TOK * 10);

    expect_err(run(p.buy(en::amm::SELL_V2, SOL / 10, fair), &|_| {}), err::BAD_ROUTE, "sell discriminator on a buy");
    let mut dep = ops.clone();
    dep[..8].copy_from_slice(&[242, 35, 198, 137, 82, 225, 242, 182]); // PumpSwap deposit
    expect_err(run(dep, &|_| {}), err::BAD_ROUTE, "non-trade PumpSwap instruction");
    expect_err(run(ops.clone(), &|r| r.truncate(16)), err::BAD_ROUTE, "too few accounts");
    expect_err(run(ops.clone(), &|r| r[1] = AccountMeta::new(sw.thief, false)), err::BAD_ROUTE, "trader is not the vault");
    expect_err(run(ops.clone(), &|r| r[3] = AccountMeta::new_readonly(other, false)), err::BAD_ROUTE, "pool of another mint");
    // a thin pool the thief controls, priced far off, with a matching layout but foreign owner
    expect_err(run(ops.clone(), &|r| r[7] = AccountMeta::new(thief_tok, false)), err::BAD_ROUTE, "pool base account not the pool's");
    p.set_pool(&e, amm_pool_data(&sw.mint, &p.pool_tok, &p.pool_wsol, 0), sw.thief);
    expect_err(run(ops.clone(), &|_| {}), err::BAD_ROUTE, "pool not owned by PumpSwap");
    let mut d = amm_pool_data(&other, &p.pool_tok, &p.pool_wsol, 0);
    p.set_pool(&e, d.clone(), pk(en::PUMP_SWAP));
    expect_err(run(ops.clone(), &|_| {}), err::BAD_ROUTE, "pool base_mint differs");
    d = amm_pool_data(&sw.mint, &p.pool_tok, &p.pool_wsol, 0);
    d[en::amm::QUOTE_MINT..en::amm::QUOTE_MINT + 32].copy_from_slice(other.as_ref());
    p.set_pool(&e, d, pk(en::PUMP_SWAP));
    expect_err(run(ops.clone(), &|_| {}), err::BAD_ROUTE, "pool quoted in another token");
    let mut d = amm_pool_data(&sw.mint, &p.pool_tok, &p.pool_wsol, 0);
    d[0] ^= 1;
    p.set_pool(&e, d, pk(en::PUMP_SWAP));
    expect_err(run(ops.clone(), &|_| {}), err::BAD_ROUTE, "not a Pool account");
    // legacy pool without virtual_quote_reserves (shorter account): reads as 0
    p.set_pool(&e, amm_pool_data(&sw.mint, &p.pool_tok, &p.pool_wsol, 0)[..243].to_vec(), pk(en::PUMP_SWAP));
    e.ok(&direct_ix(&e, &sw, a, ops.clone(), p.accounts(&sw)), "legacy short pool");
    // route bit not granted
    let r = rules_blob(rules::MODE_ANY, en::ROUTE_PUMP_FUN, 100, SOL, SOL, NOW + 3600, &[]);
    let sw2 = Swap::new(&e, &r, Some(sw.mint));
    let i = direct_ix(&e, &sw2, a, ops, p.accounts(&sw2));
    expect_err(e.run(&i), err::ROUTE_NOT_ALLOWED, "PumpSwap not in the key's routes");
}

struct CurveMock {
    curve: Pubkey,
    curve_tok: Pubkey,
    auth: (Pubkey, u8),
}

const CURVE_SOL: u64 = 30 * SOL;
const CURVE_TOK: u64 = 1_073_000_000_000_000;

fn curve_data(vq: u64, vt: u64, complete: bool, quote: &[u8; 32]) -> Vec<u8> {
    let mut d = vec![0u8; 206];
    d[..8].copy_from_slice(&en::pump::CURVE_DISC);
    d[en::pump::VIRTUAL_TOKEN..en::pump::VIRTUAL_TOKEN + 8].copy_from_slice(&vt.to_le_bytes());
    d[en::pump::VIRTUAL_QUOTE..en::pump::VIRTUAL_QUOTE + 8].copy_from_slice(&vq.to_le_bytes());
    d[en::pump::COMPLETE] = complete as u8;
    d[en::pump::QUOTE_MINT..en::pump::QUOTE_MINT + 32].copy_from_slice(quote);
    d
}

impl CurveMock {
    fn new(e: &Env, sw: &Swap) -> CurveMock {
        let auth = pda(&[b"pool"], &pk(en::PUMP_FUN));
        let curve_tok = e.token_acc(&sw.mint, &auth.0, 1 << 50);
        let c = CurveMock { curve: Pubkey::new_unique(), curve_tok, auth };
        c.set(e, curve_data(CURVE_SOL, CURVE_TOK, false, &[0; 32]), pk(en::PUMP_FUN));
        c
    }
    fn set(&self, e: &Env, data: Vec<u8>, owner: Pubkey) {
        e.put(&self.curve, Account { lamports: 100 * SOL, data, owner, executable: false, rent_epoch: 0 });
    }
    /// v3 layout: 1 base_mint, 2 quote_mint, 5 curve, 6 curve base ATA, 8 user,
    /// 9 user base account, 16 (program slot) = mock pool authority
    fn accounts(&self, sw: &Swap, user: Pubkey) -> Vec<AccountMeta> {
        let tp = pk(en::TOKEN_PROGRAM);
        let r = || AccountMeta::new_readonly(Pubkey::new_unique(), false);
        vec![
            r(),
            AccountMeta::new_readonly(sw.mint, false),
            AccountMeta::new_readonly(pk(en::WSOL_MINT), false),
            AccountMeta::new_readonly(tp, false),
            AccountMeta::new_readonly(tp, false),
            AccountMeta::new(self.curve, false),
            AccountMeta::new(self.curve_tok, false),
            r(),
            AccountMeta::new(user, false),
            AccountMeta::new(sw.vtok, false),
            r(),
            r(),
            r(),
            r(),
            AccountMeta::new_readonly(SYSTEM, false),
            r(),
            AccountMeta::new_readonly(self.auth.0, false),
        ]
    }
    fn buy(&self, disc: [u8; 8], sol: u64, tokens: u64) -> Vec<u8> {
        let mut o = disc.to_vec();
        o.push(5); // native SOL from the user (temp PDA) to the curve
        o.extend([8, 5]);
        o.extend(sol.to_le_bytes());
        o.extend(op_transfer(6, 9, 16, tokens, Some(self.auth.1)));
        o
    }
    fn sell(&self, tokens: u64, sol: u64) -> Vec<u8> {
        let mut o = en::pump::SELL_V3.to_vec();
        o.extend(op_transfer(9, 6, 8, tokens, None));
        o.push(6); // curve credits the user (vault) directly
        o.extend([5, 8]);
        o.extend(sol.to_le_bytes());
        o
    }
}

#[test]
fn direct_pump_curve_native_sol_and_reserve_price() {
    let e = Env::new();
    let sw = Swap::new(&e, &direct_rules(), None);
    let c = CurveMock::new(&e, &sw);
    let buyer = c.accounts(&sw, sw.wsol.0);
    let a = direct_args(side::BUY, en::ROUTE_PUMP_FUN, SOL);
    let fair = fair_buy(CURVE_SOL, CURVE_TOK, SOL);

    expect_err(e.run(&direct_ix(&e, &sw, a, c.buy(en::pump::BUY_V3, SOL, fair * 98 / 100), buyer.clone())), err::SLIPPAGE, "curve buy 2% under curve price");
    // the curve may take at most amount_in: the temp PDA only holds that much
    expect_fail(e.run(&direct_ix(&e, &sw, a, c.buy(en::pump::BUY_V3, SOL + 1, fair), buyer.clone())), "curve takes more SOL than amount_in");
    let (v0, r0, t0) = (e.lamports(&sw.w.vault), e.lamports(&e.relayer), e.lamports(&e.treasury));
    // spends 0.9 SOL of the 1 SOL budget (buy_exact_quote_in style partial use)
    let part = SOL * 9 / 10;
    let cu = e.ok(&direct_ix(&e, &sw, a, c.buy(en::pump::BUY_EXACT_QUOTE_IN_V3, part, fair_buy(CURVE_SOL, CURVE_TOK, part)), buyer.clone()), "curve buy, native SOL");
    println!("session_swap pump.fun buy (native SOL): {cu} CU");
    assert_eq!(e.lamports(&sw.w.vault), v0 - part - part / 100, "vault paid what the curve took + fee; rest returned");
    assert_eq!(e.lamports(&sw.wsol.0), 0, "temp PDA empty");
    assert_eq!(e.lamports(&e.relayer), r0, "relayer fronted no rent on native buys");
    assert_eq!(e.lamports(&e.treasury), t0 + part / 100);
    assert_eq!(e.tok(&sw.vtok), fair_buy(CURVE_SOL, CURVE_TOK, part));

    // sell back (curve pays the vault directly; reserves from the curve account)
    e.put(&c.curve, {
        let mut acc = e.acc(&c.curve);
        acc.data = curve_data(CURVE_SOL + part, CURVE_TOK - e.tok(&sw.vtok), false, &[0; 32]);
        acc
    });
    let t = e.tok(&sw.vtok);
    let fs = fair_sell(CURVE_SOL + part, CURVE_TOK - t, t);
    let seller = c.accounts(&sw, sw.w.vault);
    let s = direct_args(side::SELL, en::ROUTE_PUMP_FUN, t);
    expect_err(e.run(&direct_ix(&e, &sw, s, c.sell(t, fs * 98 / 100), seller.clone())), err::SLIPPAGE, "curve sell 2% under curve price");
    let v1 = e.lamports(&sw.w.vault);
    let cu = e.ok(&direct_ix(&e, &sw, s, c.sell(t, fs), seller.clone()), "curve sell");
    println!("session_swap pump.fun sell: {cu} CU");
    assert_eq!(e.lamports(&sw.w.vault), v1 + fs - fs / 100);
    assert_eq!(e.lamports(&e.relayer), r0, "relayer got its temp rent back");
}

#[test]
fn direct_pump_curve_route_checks() {
    let e = Env::new();
    let sw = Swap::new(&e, &direct_rules(), None);
    let c = CurveMock::new(&e, &sw);
    let a = direct_args(side::BUY, en::ROUTE_PUMP_FUN, SOL / 10);
    let ops = c.buy(en::pump::BUY_V3, SOL / 10, fair_buy(CURVE_SOL, CURVE_TOK, SOL / 10));
    let run = |user: Pubkey, data: Vec<u8>, f: &dyn Fn(&mut Vec<AccountMeta>)| {
        let mut r = c.accounts(&sw, user);
        f(&mut r);
        e.run(&direct_ix(&e, &sw, a, data, r))
    };
    let other = e.mint(6);
    expect_err(run(sw.w.vault, ops.clone(), &|_| {}), err::BAD_ROUTE, "curve buy with the vault as payer");
    expect_err(run(sw.thief, ops.clone(), &|_| {}), err::BAD_ROUTE, "curve buy with a foreign payer");
    let mut legacy = ops.clone();
    legacy[..8].copy_from_slice(&en::amm::BUY); // pump legacy `buy` (16 accounts, other layout)
    expect_err(run(sw.wsol.0, legacy, &|_| {}), err::BAD_ROUTE, "legacy curve instruction");
    let mut sell = ops.clone();
    sell[..8].copy_from_slice(&en::pump::SELL_V3);
    expect_err(run(sw.wsol.0, sell, &|_| {}), err::BAD_ROUTE, "sell discriminator on a buy");
    expect_err(run(sw.wsol.0, ops.clone(), &|r| r.push(AccountMeta::new_readonly(SYSTEM, false))), err::BAD_ROUTE, "18 accounts");
    expect_err(run(sw.wsol.0, ops.clone(), &|r| r[1] = AccountMeta::new_readonly(other, false)), err::BAD_ROUTE, "curve of another mint");
    expect_err(run(sw.wsol.0, ops.clone(), &|r| r[2] = AccountMeta::new_readonly(other, false)), err::BAD_ROUTE, "non-SOL quote mint");
    c.set(&e, curve_data(CURVE_SOL, CURVE_TOK, true, &[0; 32]), pk(en::PUMP_FUN));
    expect_err(run(sw.wsol.0, ops.clone(), &|_| {}), err::BAD_ROUTE, "completed curve");
    c.set(&e, curve_data(CURVE_SOL, CURVE_TOK, false, &other.to_bytes()), pk(en::PUMP_FUN));
    expect_err(run(sw.wsol.0, ops.clone(), &|_| {}), err::BAD_ROUTE, "token-paired curve");
    c.set(&e, curve_data(CURVE_SOL, CURVE_TOK, false, &[0; 32]), sw.thief);
    expect_err(run(sw.wsol.0, ops.clone(), &|_| {}), err::BAD_ROUTE, "curve not owned by pump.fun");
    c.set(&e, curve_data(CURVE_SOL, CURVE_TOK, false, &en::WSOL_MINT), pk(en::PUMP_FUN));
    e.ok(&direct_ix(&e, &sw, a, ops, c.accounts(&sw, sw.wsol.0)), "curve with quote_mint = wSOL");
}
