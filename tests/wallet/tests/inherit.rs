//! Inheritance (dead man's switch) on Mollusk: inherit_set / inherit_cancel / inherit_alive
//! (SHRINCS), inherit_ping / inherit_claim (anyone, after the inactivity window).
//!
//! Run: `cargo test --release -p wallet-tests --test inherit -- --nocapture --test-threads=1`.
#![allow(dead_code)]

include!("common/mod.rs");

use en::inherit as I;

const DAY: i64 = 86_400;

fn plan_pda(vault: &Pubkey) -> Pubkey {
    pda(&[en::SEED_INHERIT, vault.as_ref()], &PID).0
}
fn sub_pda(vault: &Pubkey, i: u8) -> Pubkey {
    pda(&[en::SEED_STEALTH, vault.as_ref(), &[i]], &PID).0
}

fn blob(heir: &Pubkey, days: u16, assets: &[Pubkey]) -> Vec<u8> {
    let mut b = heir.to_bytes().to_vec();
    b.extend(days.to_le_bytes());
    b.push(if assets.is_empty() { I::MODE_ALL } else { I::MODE_LIST });
    b.push(assets.len() as u8);
    for a in assets {
        b.extend(a.to_bytes());
    }
    b
}

struct H {
    sw: Swap,
    heir: Pubkey,
    heir_tok: Pubkey,
    plan: Pubkey,
}

impl H {
    fn new(e: &Env) -> H {
        let sw = Swap::new(e, &degen_rules(), None);
        let heir = Pubkey::new_unique();
        e.fund(&heir, rent(0));
        let heir_tok = e.token_acc(&sw.mint, &heir, 0);
        let plan = plan_pda(&sw.w.vault);
        H { sw, heir, heir_tok, plan }
    }
    fn vault(&self) -> Pubkey {
        self.sw.w.vault
    }
    fn w(&self) -> &Wallet {
        &self.sw.w
    }
    fn shrincs_ix(&self, e: &Env, tag: u8, data: &[u8], sys: bool) -> Instruction {
        let mut d = vec![tag];
        d.extend_from_slice(data);
        let mut accounts = vec![
            AccountMeta::new(self.vault(), false),
            AccountMeta::new(self.w().sigbuf(&e.relayer), false),
            AccountMeta::new(e.relayer, false),
            AccountMeta::new(self.plan, false),
        ];
        if sys {
            accounts.push(AccountMeta::new_readonly(SYSTEM, false));
        }
        Instruction { program_id: PID, accounts, data: d }
    }
    /// Sign + run inherit_set.
    fn set(&self, e: &Env, b: &[u8]) -> (R, u64) {
        self.w().prepare(e, &e.relayer, action::INHERIT_SET, &[b], None);
        e.run(&self.shrincs_ix(e, ix::INHERIT_SET, b, true))
    }
    fn alive(&self, e: &Env) -> (R, u64) {
        self.w().prepare(e, &e.relayer, action::INHERIT_ALIVE, &[], None);
        e.run(&self.shrincs_ix(e, ix::INHERIT_ALIVE, &[], false))
    }
    fn cancel(&self, e: &Env) -> (R, u64) {
        self.w().prepare(e, &e.relayer, action::INHERIT_CANCEL, &[], None);
        e.run(&self.shrincs_ix(e, ix::INHERIT_CANCEL, &[], false))
    }
    fn ping_ix(&self) -> Instruction {
        Instruction {
            program_id: PID,
            accounts: vec![AccountMeta::new_readonly(self.vault(), false), AccountMeta::new(self.plan, false)],
            data: vec![ix::INHERIT_PING],
        }
    }
    fn claim_sol_ix(&self, source: &Pubkey, to: &Pubkey) -> Instruction {
        Instruction {
            program_id: PID,
            accounts: vec![
                AccountMeta::new(self.vault(), false),
                AccountMeta::new(self.plan, false),
                AccountMeta::new(*source, false),
                AccountMeta::new(*to, false),
            ],
            data: vec![ix::INHERIT_CLAIM, I::CLAIM_SOL],
        }
    }
    fn claim_tok_ix(&self, source: &Pubkey, from: &Pubkey, mint: &Pubkey, to: &Pubkey) -> Instruction {
        Instruction {
            program_id: PID,
            accounts: vec![
                AccountMeta::new(self.vault(), false),
                AccountMeta::new(self.plan, false),
                AccountMeta::new(*source, false),
                AccountMeta::new(*to, false),
                AccountMeta::new(*from, false),
                AccountMeta::new_readonly(*mint, false),
                AccountMeta::new_readonly(pk(en::TOKEN_PROGRAM), false),
            ],
            data: vec![ix::INHERIT_CLAIM, I::CLAIM_TOKEN],
        }
    }
    fn plan_data(&self, e: &Env) -> Vec<u8> {
        e.acc(&self.plan).data
    }
    fn last_active(&self, e: &Env) -> i64 {
        en::rd_u64(&self.plan_data(e), I::LAST_ACTIVE) as i64
    }
    fn executing(&self, e: &Env) -> bool {
        self.plan_data(e)[I::EXECUTING] == 1
    }
}

fn close_buf(w: &Wallet, authority: &Pubkey) -> Instruction {
    Instruction {
        program_id: PID,
        accounts: vec![AccountMeta::new(*authority, true), AccountMeta::new(w.sigbuf(authority), false)],
        data: vec![ix::CLOSE_SIG_BUFFER],
    }
}

/// Plan: everything to the heir after 30 days; the vault holds 10 SOL and 5_000 tokens.
fn setup() -> (Env, H) {
    let e = Env::new();
    let h = H::new(&e);
    e.put(&h.sw.vtok, {
        let mut a = e.acc(&h.sw.vtok);
        a.data[en::token_acc::AMOUNT..en::token_acc::AMOUNT + 8].copy_from_slice(&5_000u64.to_le_bytes());
        a
    });
    let (r, cu) = h.set(&e, &blob(&h.heir, 30, &[]));
    r.unwrap();
    println!("inherit_set (create, stateless): {cu} CU");
    (e, h)
}

#[test]
fn set_creates_the_plan_from_the_vault() {
    let e = Env::new();
    let h = H::new(&e);
    let v0 = e.lamports(&h.vault());
    let n0 = h.w().nonce(&e);
    h.set(&e, &blob(&h.heir, 45, &[pk(en::WSOL_MINT), h.sw.mint])).0.unwrap();
    assert_eq!(v0 - e.lamports(&h.vault()), rent(I::LEN), "the vault pays the plan's rent");
    let a = e.acc(&h.plan);
    assert_eq!((a.owner, a.data.len(), a.data[0]), (PID, I::LEN, en::DISC_INHERIT));
    let p = a.data;
    assert_eq!(&p[I::VAULT..I::VAULT + 32], h.vault().as_ref());
    assert_eq!(&p[I::HEIR..I::HEIR + 32], h.heir.as_ref());
    assert_eq!(u16::from_le_bytes([p[I::DAYS], p[I::DAYS + 1]]), 45);
    assert_eq!((p[I::MODE], p[I::N], p[I::EXECUTING]), (I::MODE_LIST, 2, 0));
    assert_eq!(&p[I::ASSETS..I::ASSETS + 32], &en::WSOL_MINT);
    assert_eq!(&p[I::ASSETS + 32..I::ASSETS + 64], h.sw.mint.as_ref());
    assert_eq!(en::rd_u64(&p, I::SEEN_NONCE), n0 + 1, "the plan has seen its own signature");
    assert_eq!(h.last_active(&e), NOW);
    // change it (SHRINCS again): everything, 365 days, another heir; the old list is wiped
    let heir2 = Pubkey::new_unique();
    let cu = { let (r, cu) = h.set(&e, &blob(&heir2, 365, &[])); r.unwrap(); cu };
    println!("inherit_set (update): {cu} CU");
    let p = h.plan_data(&e);
    assert_eq!(&p[I::HEIR..I::HEIR + 32], heir2.as_ref());
    assert_eq!((p[I::MODE], p[I::N]), (I::MODE_ALL, 0));
    assert!(p[I::ASSETS..].iter().all(|&b| b == 0));
    assert_eq!(v0 - e.lamports(&h.vault()), rent(I::LEN), "no second rent");
}

#[test]
fn set_checks() {
    let e = Env::new();
    let h = H::new(&e);
    let ok = blob(&h.heir, 30, &[]);
    // window out of range, bad asset list, heir = the vault itself
    for (b, what) in [
        (blob(&h.heir, 29, &[]), "29 days"),
        (blob(&h.heir, 366, &[]), "366 days"),
        (blob(&Pubkey::default(), 30, &[]), "zero heir"),
        ({ let mut b = blob(&h.heir, 30, &[h.sw.mint]); b[I::P_MODE] = I::MODE_ALL; b }, "mode all with a list"),
        ({ let mut b = ok.clone(); b[I::P_MODE] = I::MODE_LIST; b }, "empty list"),
        (blob(&h.heir, 30, &[Pubkey::new_unique(); 9]), "9 assets"),
        ({ let mut b = blob(&h.heir, 30, &[h.sw.mint]); b.pop(); b }, "truncated list"),
    ] {
        expect_err(e.run(&h.shrincs_ix(&e, ix::INHERIT_SET, &b, true)), err::BAD_RULES, what);
    }
    h.w().prepare(&e, &e.relayer, action::INHERIT_SET, &[&blob(&h.vault(), 30, &[])], None);
    expect_err(e.run(&h.shrincs_ix(&e, ix::INHERIT_SET, &blob(&h.vault(), 30, &[]), true)), err::BAD_ACCOUNT, "heir = the vault");
    e.ok(&close_buf(h.w(), &e.relayer), "close buffer");
    // no signature / terms changed after signing / a foreign SHRINCS key / another action's signature
    expect_fail(e.run(&h.shrincs_ix(&e, ix::INHERIT_SET, &ok, true)), "no SHRINCS signature");
    h.w().prepare(&e, &e.relayer, action::INHERIT_SET, &[&ok], None);
    let thief = blob(&h.sw.thief, 30, &[]);
    expect_err(e.run(&h.shrincs_ix(&e, ix::INHERIT_SET, &thief, true)), err::MESSAGE_MISMATCH, "heir swapped after signing");
    let longer = blob(&h.heir, 31, &[]);
    expect_err(e.run(&h.shrincs_ix(&e, ix::INHERIT_SET, &longer, true)), err::MESSAGE_MISMATCH, "window changed after signing");
    e.ok(&close_buf(h.w(), &e.relayer), "close buffer");
    let (other, _) = sign::keygen(&[0x77; 48], FXMSS_SHAPE_BALANCED, 4).unwrap();
    h.w().prepare_with(&e, &other, &e.relayer, action::INHERIT_SET, &[&thief], None);
    expect_err(e.run(&h.shrincs_ix(&e, ix::INHERIT_SET, &thief, true)), err::BAD_SIGNATURE, "foreign SHRINCS key");
    e.ok(&close_buf(h.w(), &e.relayer), "close buffer");
    h.w().prepare(&e, &e.relayer, action::INHERIT_ALIVE, &[], None);
    expect_err(e.run(&h.shrincs_ix(&e, ix::INHERIT_SET, &ok, true)), err::MESSAGE_MISMATCH, "an alive signature used to set a plan");
    e.ok(&close_buf(h.w(), &e.relayer), "close buffer");
    // a wrong PDA, a plan of another vault
    h.w().prepare(&e, &e.relayer, action::INHERIT_SET, &[&ok], None);
    let mut i = h.shrincs_ix(&e, ix::INHERIT_SET, &ok, true);
    i.accounts[3] = AccountMeta::new(Pubkey::new_unique(), false);
    expect_err(e.run(&i), err::BAD_PDA, "plan at a random address");
    let other_w = Wallet::new(&e, 0x52, FXMSS_SHAPE_BALANCED, 4);
    e.fund(&other_w.vault, 5 * SOL);
    let oplan = plan_pda(&other_w.vault);
    other_w.prepare(&e, &e.relayer, action::INHERIT_SET, &[&ok], None);
    let mut i = h.shrincs_ix(&e, ix::INHERIT_SET, &ok, true);
    i.accounts[0] = AccountMeta::new(other_w.vault, false);
    i.accounts[1] = AccountMeta::new(other_w.sigbuf(&e.relayer), false);
    i.accounts[3] = AccountMeta::new(oplan, false);
    e.ok(&i, "the other vault sets its plan");
    let mut i = h.shrincs_ix(&e, ix::INHERIT_SET, &ok, true);
    i.accounts[3] = AccountMeta::new(oplan, false);
    expect_err(e.run(&i), err::BAD_ACCOUNT, "another vault's plan");
    e.ok(&close_buf(h.w(), &e.relayer), "close buffer");
    // pre-funded plan address (griefing) still works
    e.fund(&h.plan, 1_000);
    h.set(&e, &ok).0.unwrap();
    assert_eq!(e.acc(&h.plan).owner, PID);
}

/// Session keys and the guardian can neither change the plan nor keep it alive; only a
/// SHRINCS signature can.
#[test]
fn only_shrincs_prolongs_or_changes_the_plan() {
    let (mut e, h) = setup();
    let seen = en::rd_u64(&h.plan_data(&e), I::SEEN_NONCE);
    // session-key trades, guardian revoke, guardian-signed Stealth switch: nonce unchanged
    e.set_time(NOW + DAY); // the session key lives 7 days
    e.ok(&h.sw.ix(&e, buy(SOL, 1_000), &h.sw.buy_ops(SOL, 1_000), &[]), "session buy");
    e.ok(&h.sw.ix(&e, sell(500, SOL / 2), &h.sw.sell_ops(500, SOL / 2), &[]), "session sell");
    let stealth_on = Instruction {
        program_id: PID,
        accounts: vec![AccountMeta::new_readonly(h.w().guardian, true), AccountMeta::new(h.vault(), false)],
        data: vec![ix::STEALTH_SET, 1],
    };
    e.ok(&stealth_on, "guardian switches Stealth on");
    e.ok(&h.w().revoke_guardian_ix(&h.w().guardian, &h.sw.key, &e.relayer), "guardian revokes the session key");
    assert_eq!(h.w().nonce(&e), seen);
    e.ok(&h.ping_ix(), "ping");
    assert_eq!(h.last_active(&e), NOW, "none of that counts as the owner being alive");
    // the guardian / a session key signing the SHRINCS instructions directly
    for signer in [h.w().guardian, h.sw.key] {
        let mut i = h.shrincs_ix(&e, ix::INHERIT_ALIVE, &[], false);
        i.accounts[1] = AccountMeta::new(h.w().sigbuf(&signer), false);
        i.accounts[2] = AccountMeta::new(signer, true);
        expect_fail(e.run(&i), "guardian / session key 'I'm alive' without SHRINCS");
        let mut i = h.shrincs_ix(&e, ix::INHERIT_SET, &blob(&signer, 30, &[]), true);
        i.accounts[1] = AccountMeta::new(h.w().sigbuf(&signer), false);
        i.accounts[2] = AccountMeta::new(signer, true);
        expect_fail(e.run(&i), "guardian / session key changes the heir without SHRINCS");
        let mut i = h.shrincs_ix(&e, ix::INHERIT_CANCEL, &[], false);
        i.accounts[1] = AccountMeta::new(h.w().sigbuf(&signer), false);
        i.accounts[2] = AccountMeta::new(signer, true);
        expect_fail(e.run(&i), "guardian / session key cancels without SHRINCS");
    }
    // a signature buffer opened by the guardian with a reserved leaf (no SHRINCS action) doesn't count
    let msg = h.w().msg(action::INHERIT_ALIVE, h.w().nonce(&e), &[]);
    e.ok(&h.w().open_ix(&e.relayer, sha(&[&msg]), 100, Some(0), Some(h.w().guardian)), "guardian reserves a leaf");
    e.ok(&close_buf(h.w(), &e.relayer), "close buffer");
    e.ok(&h.ping_ix(), "ping");
    assert_eq!(h.last_active(&e), NOW);
    // so at day 30 the heir can claim
    e.set_time(NOW + 30 * DAY);
    let t0 = e.tok(&h.heir_tok);
    e.ok(&h.claim_tok_ix(&h.vault(), &h.sw.vtok, &h.sw.mint, &h.heir_tok), "claim tokens at day 30");
    assert!(e.tok(&h.heir_tok) > t0);
}

#[test]
fn alive_and_any_shrincs_action_restart_the_window() {
    let (mut e, h) = setup();
    // before the window: nothing moves
    e.set_time(NOW + 30 * DAY - 1);
    expect_err(e.run(&h.claim_sol_ix(&h.vault(), &h.heir)), err::INHERIT_NOT_DUE, "claim 1 s early");
    // "I'm alive" at day 29
    let cu = { let (r, cu) = h.alive(&e); r.unwrap(); cu };
    println!("inherit_alive (stateless): {cu} CU");
    assert_eq!(h.last_active(&e), NOW + 30 * DAY - 1);
    e.set_time(NOW + 59 * DAY);
    expect_err(e.run(&h.claim_sol_ix(&h.vault(), &h.heir)), err::INHERIT_NOT_DUE, "claim 29 days after alive");
    // a SHRINCS withdrawal at day 59 also counts; nobody pinged, the claim at day 61 only
    // records it (the window restarts from the claim) and pays nothing
    let to = Pubkey::new_unique();
    h.w().withdraw_sol(&e, &to, SOL / 10, None).0.unwrap();
    e.set_time(NOW + 61 * DAY);
    let heir0 = e.lamports(&h.heir);
    let cu = e.ok(&h.claim_sol_ix(&h.vault(), &h.heir), "claim after unseen activity");
    println!("inherit_claim that only records activity: {cu} CU");
    assert_eq!(e.lamports(&h.heir), heir0, "nothing paid");
    assert_eq!(h.last_active(&e), NOW + 61 * DAY);
    assert!(!h.executing(&e));
    expect_err(e.run(&h.claim_sol_ix(&h.vault(), &h.heir)), err::INHERIT_NOT_DUE, "the window restarted");
    // ping records activity right away (the API pings after every SHRINCS action)
    e.set_time(NOW + 70 * DAY);
    h.w().withdraw_sol(&e, &to, SOL / 10, None).0.unwrap();
    let cu = e.ok(&h.ping_ix(), "ping");
    println!("inherit_ping (records activity): {cu} CU");
    assert_eq!(h.last_active(&e), NOW + 70 * DAY);
    e.set_time(NOW + 80 * DAY);
    e.ok(&h.ping_ix(), "ping with nothing new");
    assert_eq!(h.last_active(&e), NOW + 70 * DAY, "a ping without activity changes nothing");
    // a stateful (leaf-burning) action counts the same
    h.w().prepare(&e, &e.relayer, action::INHERIT_ALIVE, &[], Some(0));
    e.ok(&h.shrincs_ix(&e, ix::INHERIT_ALIVE, &[], false), "stateful alive");
    assert_eq!(h.last_active(&e), NOW + 80 * DAY);
    e.set_time(NOW + 110 * DAY);
    e.ok(&h.claim_sol_ix(&h.vault(), &h.heir), "claim 30 days after the last alive");
    assert!(e.lamports(&h.heir) > heir0);
}

#[test]
fn claim_moves_everything_to_the_heir_only() {
    let (mut e, h) = setup();
    e.set_time(NOW + 30 * DAY);
    // wrong destinations
    expect_err(e.run(&h.claim_sol_ix(&h.vault(), &h.sw.thief)), err::BAD_ACCOUNT, "SOL to a stranger");
    expect_err(e.run(&h.claim_tok_ix(&h.vault(), &h.sw.vtok, &h.sw.mint, &h.sw.thief_tok)), err::BAD_ACCOUNT, "tokens to a stranger's account");
    let heir_other_mint = e.token_acc(&e.mint(6), &h.heir, 0);
    expect_fail(e.run(&h.claim_tok_ix(&h.vault(), &h.sw.vtok, &h.sw.mint, &heir_other_mint)), "tokens to the heir's account of another mint");
    // the source must be the vault or its sub-wallet; the token account must be the source's
    expect_fail(e.run(&h.claim_sol_ix(&h.sw.thief, &h.heir)), "a stranger's account as the source");
    let other = Wallet::new(&e, 0x52, FXMSS_SHAPE_BALANCED, 4);
    e.fund(&other.vault, 5 * SOL);
    expect_fail(e.run(&h.claim_sol_ix(&other.vault, &h.heir)), "another vault as the source");
    let mut i = h.claim_sol_ix(&h.vault(), &h.heir);
    i.accounts[0] = AccountMeta::new(other.vault, false);
    expect_err(e.run(&i), err::BAD_ACCOUNT, "my plan with another vault");
    expect_err(e.run(&h.claim_tok_ix(&h.vault(), &h.sw.thief_tok, &h.sw.mint, &h.heir_tok)), err::TOKEN_ACCOUNT_TAMPERED, "a token account the vault doesn't own");
    assert!(!h.executing(&e), "failed claims change nothing");
    // tokens first (anyone can run it: nobody signs), then SOL
    let cu = e.ok(&h.claim_tok_ix(&h.vault(), &h.sw.vtok, &h.sw.mint, &h.heir_tok), "claim tokens");
    println!("inherit_claim tokens: {cu} CU");
    assert_eq!((e.tok(&h.heir_tok), e.tok(&h.sw.vtok)), (5_000, 0));
    assert!(h.executing(&e));
    let (h0, v0) = (e.lamports(&h.heir), e.lamports(&h.vault()));
    let cu = e.ok(&h.claim_sol_ix(&h.vault(), &h.heir), "claim SOL");
    println!("inherit_claim SOL: {cu} CU");
    assert_eq!(e.lamports(&h.heir) - h0, v0 - rent(en::vault::LEN));
    assert_eq!(e.lamports(&h.vault()), rent(en::vault::LEN), "the vault keeps its rent");
    // once executing: the owner can't change, cancel or prolong the plan; their SHRINCS
    // activity no longer stops later claims
    expect_err(h.set(&e, &blob(&h.sw.thief, 30, &[])), err::INHERIT_EXECUTING, "change after claims started");
    e.ok(&close_buf(h.w(), &e.relayer), "close buffer");
    expect_err(h.alive(&e), err::INHERIT_EXECUTING, "alive after claims started");
    e.ok(&close_buf(h.w(), &e.relayer), "close buffer");
    expect_err(h.cancel(&e), err::INHERIT_EXECUTING, "cancel after claims started");
    e.ok(&close_buf(h.w(), &e.relayer), "close buffer");
    e.fund(&h.vault(), 2 * SOL); // e.g. a late deposit
    h.w().withdraw_sol(&e, &Pubkey::new_unique(), SOL / 2, None).0.unwrap();
    let h1 = e.lamports(&h.heir);
    e.ok(&h.claim_sol_ix(&h.vault(), &h.heir), "claim again");
    assert_eq!(e.lamports(&h.heir) - h1, 2 * SOL - SOL / 2);
}

#[test]
fn list_mode_moves_only_listed_assets() {
    let e = Env::new();
    let h = H::new(&e);
    let mut e = e;
    let other_mint = e.mint(6);
    let other_tok = e.token_acc(&other_mint, &h.vault(), 9_000);
    let heir_other = e.token_acc(&other_mint, &h.heir, 0);
    h.set(&e, &blob(&h.heir, 30, &[other_mint])).0.unwrap();
    e.set_time(NOW + 30 * DAY);
    expect_err(e.run(&h.claim_sol_ix(&h.vault(), &h.heir)), err::INHERIT_ASSET, "SOL is not in the list");
    expect_err(e.run(&h.claim_tok_ix(&h.vault(), &h.sw.vtok, &h.sw.mint, &h.heir_tok)), err::INHERIT_ASSET, "an unlisted token");
    e.ok(&h.claim_tok_ix(&h.vault(), &other_tok, &other_mint, &heir_other), "the listed token");
    assert_eq!(e.tok(&heir_other), 9_000);
    // SOL listed as the wSOL mint
    let e2 = Env::new();
    let h2 = H::new(&e2);
    let mut e2 = e2;
    h2.set(&e2, &blob(&h2.heir, 30, &[pk(en::WSOL_MINT)])).0.unwrap();
    e2.set_time(NOW + 30 * DAY);
    e2.ok(&h2.claim_sol_ix(&h2.vault(), &h2.heir), "listed SOL");
    expect_err(e2.run(&h2.claim_tok_ix(&h2.vault(), &h2.sw.vtok, &h2.sw.mint, &h2.heir_tok)), err::INHERIT_ASSET, "token not listed");
}

/// Pause blocks neither the owner's withdrawals nor the heir's claim.
#[test]
fn pause_blocks_neither_withdrawal_nor_claim() {
    let (mut e, h) = setup();
    e.pause(true);
    let to = Pubkey::new_unique();
    h.w().withdraw_sol(&e, &to, SOL, None).0.expect("withdraw while paused");
    e.ok(&h.ping_ix(), "ping while paused");
    e.set_time(NOW + 30 * DAY);
    e.ok(&h.ping_ix(), "ping");
    e.set_time(NOW + 60 * DAY);
    e.ok(&h.claim_tok_ix(&h.vault(), &h.sw.vtok, &h.sw.mint, &h.heir_tok), "claim tokens while paused");
    e.ok(&h.claim_sol_ix(&h.vault(), &h.heir), "claim SOL while paused");
    assert_eq!(e.tok(&h.heir_tok), 5_000);
    assert_eq!(e.lamports(&h.vault()), rent(en::vault::LEN));
    // the owner's own withdrawal still works too (the vault is theirs until it is empty)
    e.fund(&h.vault(), SOL);
    h.w().withdraw_sol(&e, &to, SOL / 2, None).0.expect("withdraw while paused after claims");
}

#[test]
fn claims_reach_stealth_sub_wallets() {
    let (mut e, h) = setup();
    let on = Instruction {
        program_id: PID,
        accounts: vec![AccountMeta::new_readonly(h.w().guardian, true), AccountMeta::new(h.vault(), false)],
        data: vec![ix::STEALTH_SET, 1],
    };
    e.ok(&on, "Stealth on");
    let sub = sub_pda(&h.vault(), 0);
    let mut d = vec![ix::STEALTH_FUND, 0];
    d.extend_from_slice(&(3 * SOL).to_le_bytes());
    let fund = Instruction {
        program_id: PID,
        accounts: vec![
            AccountMeta::new(e.relayer, true),
            AccountMeta::new_readonly(e.config, false),
            AccountMeta::new(h.vault(), false),
            AccountMeta::new(sub, false),
            AccountMeta::new_readonly(SYSTEM, false),
        ],
        data: d,
    };
    e.ok(&fund, "fund sub-wallet 0");
    let sub_tok = e.token_acc(&h.sw.mint, &sub, 700);
    e.set_time(NOW + 30 * DAY);
    // a sub-wallet of another vault can't be used
    let other = Wallet::new(&e, 0x52, FXMSS_SHAPE_BALANCED, 4);
    expect_fail(e.run(&h.claim_sol_ix(&sub_pda(&other.vault, 0), &h.heir)), "another vault's sub-wallet PDA");
    let h0 = e.lamports(&h.heir);
    e.ok(&h.claim_sol_ix(&sub, &h.heir), "claim SOL from the sub-wallet");
    assert_eq!(e.lamports(&h.heir) - h0, 3 * SOL);
    assert_eq!(e.lamports(&sub), rent(en::stealth::LEN));
    expect_err(e.run(&h.claim_tok_ix(&sub, &h.sw.vtok, &h.sw.mint, &h.heir_tok)), err::TOKEN_ACCOUNT_TAMPERED, "vault's token account with the sub as source");
    e.ok(&h.claim_tok_ix(&sub, &sub_tok, &h.sw.mint, &h.heir_tok), "claim tokens from the sub-wallet");
    assert_eq!(e.tok(&h.heir_tok), 700);
}

#[test]
fn cancel_returns_the_rent_and_stops_claims() {
    let (mut e, h) = setup();
    expect_fail(e.run(&h.shrincs_ix(&e, ix::INHERIT_CANCEL, &[], false)), "cancel without SHRINCS");
    let v0 = e.lamports(&h.vault());
    let cu = { let (r, cu) = h.cancel(&e); r.unwrap(); cu };
    println!("inherit_cancel: {cu} CU");
    assert_eq!(e.lamports(&h.plan), 0);
    assert_eq!(e.lamports(&h.vault()) - v0, rent(I::LEN), "rent back to the vault");
    e.set_time(NOW + 400 * DAY);
    expect_fail(e.run(&h.claim_sol_ix(&h.vault(), &h.heir)), "claim after cancel");
    // a new plan can be set again
    h.set(&e, &blob(&h.heir, 30, &[])).0.unwrap();
    assert_eq!(h.last_active(&e), NOW + 400 * DAY);
}

/// A dev who locked withdrawals of their launched coin can't route it out through an heir.
#[test]
fn launch_rules_still_apply() {
    let (mut e, h) = setup();
    let la = pda(&[en::SEED_LAUNCH, h.sw.mint.as_ref()], &PID).0;
    let mut l = vec![0u8; en::launch::LEN];
    l[0] = en::DISC_LAUNCH;
    l[en::launch::NO_WITHDRAW] = 1;
    l[en::launch::SELL_BPS..en::launch::SELL_BPS + 2].copy_from_slice(&100u16.to_le_bytes());
    l[en::launch::VAULT..en::launch::VAULT + 32].copy_from_slice(h.vault().as_ref());
    l[en::launch::MINT..en::launch::MINT + 32].copy_from_slice(h.sw.mint.as_ref());
    e.put(&la, Account { lamports: rent(en::launch::LEN), data: l, owner: PID, executable: false, rent_epoch: 0 });
    let mut v = e.acc(&h.vault());
    v.data[en::vault::LAUNCHES] = 1;
    e.put(&h.vault(), v);
    e.set_time(NOW + 30 * DAY);
    let i = h.claim_tok_ix(&h.vault(), &h.sw.vtok, &h.sw.mint, &h.heir_tok);
    expect_fail(e.run(&i), "launched vault without the launch PDA");
    let mut i = i;
    i.accounts.push(AccountMeta::new(la, false));
    expect_err(e.run(&i), err::LAUNCH_LOCKED, "locked coin to the heir");
    // other assets still go
    e.ok(&h.claim_sol_ix(&h.vault(), &h.heir), "SOL of a launched vault");
}

#[test]
fn print_sizes() {
    println!("inheritance plan: {} bytes, rent {} lamports (Mollusk rent)", I::LEN, rent(I::LEN));
}
