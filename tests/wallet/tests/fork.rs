//! Direct routes against the real pump.fun and PumpSwap programs on a mainnet fork:
//! the program binaries and a live SOL-paired bonding curve / PumpSwap pool are cloned from
//! mainnet by `node tests/fork/dump.ts <rpc>` into tests/fork/fixtures/ and loaded into
//! Mollusk next to programs/enshrinc.
//!
//! Run: `cargo test --release -p wallet-tests --test fork -- --nocapture --test-threads=1`.
//! Without fixtures the tests print SKIP and pass (CI has no mainnet RPC).
#![allow(dead_code)]

include!("common/mod.rs");

use mollusk_svm_programs_token::{associated_token, token2022};

const FIX: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../fork/fixtures");
const ATA: Pubkey = associated_token::ID;
const T22: Pubkey = token2022::ID;
const MAINNET_RENT_PER_BYTE: u64 = 2575;

fn hex(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}
fn key(s: &str) -> Pubkey {
    s.parse().unwrap()
}

/// Load `<name>.txt` into the store; returns its `meta` lines.
fn load(e: &Env, name: &str) -> HashMap<String, String> {
    let mut meta = HashMap::new();
    for l in std::fs::read_to_string(format!("{FIX}/{name}.txt")).unwrap().lines() {
        let f: Vec<&str> = l.split(' ').collect();
        match f[0] {
            "meta" => {
                meta.insert(f[1].to_string(), f[2].to_string());
            }
            "acc" => e.put(
                &key(f[1]),
                Account { owner: key(f[2]), lamports: f[3].parse().unwrap(), executable: f[4] == "1", data: hex(f.get(5).unwrap_or(&"")), rent_epoch: 0 },
            ),
            _ => {}
        }
    }
    meta
}

fn fork_env() -> Option<Env> {
    if !std::path::Path::new(&format!("{FIX}/pump.so")).exists() {
        println!("SKIP: no fixtures; run `node tests/fork/dump.ts <mainnet-rpc>` first");
        return None;
    }
    let mut e = Env::new();
    for (id, f) in [(en::PUMP_FUN, "pump.so"), (en::PUMP_SWAP, "pump_amm.so")] {
        let elf = std::fs::read(format!("{FIX}/{f}")).unwrap();
        e.ctx.mollusk.add_program_with_loader_and_elf(&pk(id), &LOADER_V3, &elf);
    }
    if let Ok(elf) = std::fs::read(format!("{FIX}/pump_fees.so")) {
        e.ctx.mollusk.add_program_with_loader_and_elf(&FEES, &LOADER_V3, &elf);
    }
    token2022::add_program(&mut e.ctx.mollusk);
    associated_token::add_program(&mut e.ctx.mollusk);
    let (k, a) = token2022::keyed_account();
    e.put(&k, a);
    let (k, a) = associated_token::keyed_account();
    e.put(&k, a);
    let slot: u64 = std::fs::read_to_string(format!("{FIX}/slot.txt")).unwrap().trim().parse().unwrap();
    e.ctx.mollusk.sysvars.clock.slot = slot + 100;
    // mainnet rent since the 2026 rent cut: 2575 lamports/byte (pump tops up curves to it)
    e.ctx.mollusk.sysvars.rent.lamports_per_byte = MAINNET_RENT_PER_BYTE;
    Some(e)
}

fn ata(owner: &Pubkey, mint: &Pubkey, tp: &Pubkey) -> Pubkey {
    pda(&[owner.as_ref(), tp.as_ref(), mint.as_ref()], &ATA).0
}

fn create_ata(e: &Env, owner: &Pubkey, mint: &Pubkey, tp: &Pubkey) -> Pubkey {
    let a = ata(owner, mint, tp);
    let i = Instruction {
        program_id: ATA,
        accounts: vec![
            AccountMeta::new(e.relayer, true),
            AccountMeta::new(a, false),
            AccountMeta::new_readonly(*owner, false),
            AccountMeta::new_readonly(*mint, false),
            AccountMeta::new_readonly(SYSTEM, false),
            AccountMeta::new_readonly(*tp, false),
        ],
        data: vec![1],
    };
    e.ok(&i, "create ATA");
    a
}

/// pump / PumpSwap `init_user_volume_accumulator`, paid by the relayer (the vault and the
/// temp PDA can't pay rent from inside the venue: the vault has data, the PDA is transient).
fn init_uva(e: &Env, venue: [u8; 32], user: &Pubkey) -> Pubkey {
    let prog = pk(venue);
    let uva = pda(&[b"user_volume_accumulator", user.as_ref()], &prog).0;
    let i = Instruction {
        program_id: prog,
        accounts: vec![
            AccountMeta::new(e.relayer, true),
            AccountMeta::new_readonly(*user, false),
            AccountMeta::new(uva, false),
            AccountMeta::new_readonly(SYSTEM, false),
            AccountMeta::new_readonly(pda(&[b"__event_authority"], &prog).0, false),
            AccountMeta::new_readonly(prog, false),
        ],
        data: vec![94, 6, 202, 115, 255, 96, 232, 183],
    };
    e.ok(&i, "init_user_volume_accumulator");
    uva
}

struct Trader {
    w: Wallet,
    key: Pubkey,
    mint: Pubkey,
    vtok: Pubkey,
    wsol: (Pubkey, u8),
}

impl Trader {
    fn new(e: &Env, mint: Pubkey, slip_bps: u16) -> Trader {
        let w = Wallet::new(e, 0x71, FXMSS_SHAPE_BALANCED, 4);
        e.fund(&w.vault, 5 * SOL);
        let key = Pubkey::new_unique();
        let r = rules_blob(rules::MODE_ANY, en::ROUTE_PUMP_FUN | en::ROUTE_PUMP_SWAP, slip_bps, SOL, 3 * SOL, NOW + 86_400, &[]);
        w.create_session(e, &key, &r);
        let vtok = create_ata(e, &w.vault, &mint, &T22);
        let wsol = pda(&[en::SEED_WSOL, w.vault.as_ref()], &PID);
        Trader { w, key, mint, vtok, wsol }
    }
    fn ix(&self, e: &Env, a: SwapArgs, router_data: Vec<u8>, route: Vec<AccountMeta>) -> Instruction {
        let mut d = vec![ix::SESSION_SWAP, a.side, a.route];
        d.extend_from_slice(&a.fee_bps.to_le_bytes());
        d.extend_from_slice(&a.amount_in.to_le_bytes());
        d.extend_from_slice(&a.min_out.to_le_bytes());
        d.extend_from_slice(&a.quote_out.to_le_bytes());
        d.push(self.wsol.1);
        d.extend(router_data);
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
            AccountMeta::new_readonly(pk(en::route_program(a.route).unwrap()), false),
        ];
        accounts.extend(route);
        Instruction { program_id: PID, accounts, data: d }
    }
}

fn args(sd: u8, route: u8, amount_in: u64, min_out: u64, quote_out: u64) -> SwapArgs {
    SwapArgs { side: sd, route, fee_bps: 100, amount_in, min_out, quote_out }
}
fn data(disc: [u8; 8], a: u64, b: u64) -> Vec<u8> {
    let mut d = disc.to_vec();
    d.extend(a.to_le_bytes());
    d.extend(b.to_le_bytes());
    d
}
/// The relayer's quote = the program's reference output from the current reserves.
fn ideal_buy(sr: u64, tr: u64, sol: u64) -> u64 {
    en::venue_ideal_out(side::BUY, sr, tr, sol)
}
fn ideal_sell(sr: u64, tr: u64, t: u64) -> u64 {
    en::venue_ideal_out(side::SELL, sr, tr, t)
}
/// Smallest min_out the program accepts for `quote` under a `slip` bps key.
fn min_for(quote: u64, slip: u64) -> u64 {
    (quote as u128 * (10_000 - slip as u128)).div_ceil(10_000) as u64
}
/// How far the real fill is from the program's reserve-based ideal, in bps (+ = better).
fn dev_bps(actual: u64, ideal: u64) -> f64 {
    (actual as f64 / ideal as f64 - 1.0) * 10_000.0
}

// ---------------------------------------------------------------------------
// pump.fun bonding curve (v3 trades)
// ---------------------------------------------------------------------------

struct Curve {
    m: HashMap<String, String>,
    mint: Pubkey,
    curve: Pubkey,
}

impl Curve {
    fn load(e: &Env) -> Curve {
        let m = load(e, "curve");
        let (mint, curve) = (key(&m["mint"]), key(&m["curve"]));
        Curve { m, mint, curve }
    }
    fn reserves(&self, e: &Env) -> (u64, u64) {
        let d = e.acc(&self.curve).data;
        (en::rd_u64(&d, en::pump::VIRTUAL_QUOTE), en::rd_u64(&d, en::pump::VIRTUAL_TOKEN))
    }
    fn accounts(&self, user: &Pubkey, user_base: &Pubkey) -> Vec<AccountMeta> {
        let p = pk(en::PUMP_FUN);
        let wsol = pk(en::WSOL_MINT);
        let tp = pk(en::TOKEN_PROGRAM);
        vec![
            AccountMeta::new_readonly(key(&self.m["global"]), false),
            AccountMeta::new_readonly(self.mint, false),
            AccountMeta::new_readonly(wsol, false),
            AccountMeta::new_readonly(T22, false),
            AccountMeta::new_readonly(tp, false),
            AccountMeta::new(self.curve, false),
            AccountMeta::new(key(&self.m["curveBaseAta"]), false),
            AccountMeta::new(ata(&self.curve, &wsol, &tp), false),
            AccountMeta::new(*user, false),
            AccountMeta::new(*user_base, false),
            AccountMeta::new(ata(user, &wsol, &tp), false),
            AccountMeta::new(pda(&[b"user_volume_accumulator", user.as_ref()], &p).0, false),
            AccountMeta::new_readonly(key(&self.m["feeConfig"]), false),
            AccountMeta::new(key(&self.m["buyback"]), false),
            AccountMeta::new_readonly(SYSTEM, false),
            AccountMeta::new_readonly(key(&self.m["eventAuthority"]), false),
            AccountMeta::new_readonly(p, false),
        ]
    }
}

#[test]
fn fork_pump_curve_buy_then_sell() {
    let Some(e) = fork_env() else { return };
    let c = Curve::load(&e);
    let t = Trader::new(&e, c.mint, 50);
    init_uva(&e, en::PUMP_FUN, &t.wsol.0);
    init_uva(&e, en::PUMP_FUN, &t.w.vault);
    let (sr, tr) = c.reserves(&e);
    println!("curve {} reserves: {sr} lamports / {tr} tokens", c.curve);

    // buy 0.05 SOL: native SOL from the temp PDA, tokens into the vault's Token-2022 ATA
    let amt = SOL / 20;
    let quote = ideal_buy(sr, tr, amt);
    let min_out = min_for(quote, 50);
    let a = args(side::BUY, en::ROUTE_PUMP_FUN, amt, min_out, quote);
    let route = c.accounts(&t.wsol.0, &t.vtok);
    let (v0, r0) = (e.lamports(&t.w.vault), e.lamports(&e.relayer));
    let cu = e.ok(&t.ix(&e, a, data(en::pump::BUY_EXACT_QUOTE_IN_V3, amt, min_out), route), "real pump.fun buy_exact_quote_in_v3");
    let got = e.tok(&t.vtok);
    let spent = v0 - e.lamports(&t.w.vault) - amt / 100;
    println!("buy: {cu} CU, spent {spent} lamports, got {got} tokens, vs reserve ideal {:+.2} bps", dev_bps(got, ideal_buy(sr, tr, spent)));
    assert_eq!(spent, amt, "buy_exact_quote_in spends the whole budget");
    assert!(got >= min_out);
    assert_eq!(e.lamports(&t.wsol.0), 0, "temp PDA emptied");
    assert_eq!(e.lamports(&e.relayer), r0, "relayer fronts nothing on native buys");

    // sell everything back: vault signs the token transfer, curve pays the vault directly
    let (sr, tr) = c.reserves(&e);
    let quote = ideal_sell(sr, tr, got);
    let min_out = min_for(quote, 50);
    let s = args(side::SELL, en::ROUTE_PUMP_FUN, got, min_out, quote);
    let v1 = e.lamports(&t.w.vault);
    let cu = e.ok(&t.ix(&e, s, data(en::pump::SELL_V3, got, min_out), c.accounts(&t.w.vault, &t.vtok)), "real pump.fun sell_v3");
    let out = e.lamports(&t.w.vault) - v1;
    let gross = out * 100 / 99 + 1;
    println!("sell: {cu} CU, got {gross} lamports before platform fee, vs reserve ideal {:+.2} bps", dev_bps(gross, quote));
    assert_eq!(e.tok(&t.vtok), 0);
    assert_eq!(e.lamports(&e.relayer), r0, "relayer got its temp rent back");
}

#[test]
fn fork_pump_curve_zero_slippage_key_still_trades() {
    // The reserve rule uses the venue's own constant product with the top fee tier, so an
    // honest fill sits exactly on it: even a 0-slippage key can trade at the current price.
    let Some(e) = fork_env() else { return };
    let c = Curve::load(&e);
    let t = Trader::new(&e, c.mint, 0);
    init_uva(&e, en::PUMP_FUN, &t.wsol.0);
    init_uva(&e, en::PUMP_FUN, &t.w.vault);
    let (sr, tr) = c.reserves(&e);
    let amt = SOL / 10;
    let q = ideal_buy(sr, tr, amt);
    let a = args(side::BUY, en::ROUTE_PUMP_FUN, amt, q, q);
    e.ok(&t.ix(&e, a, data(en::pump::BUY_EXACT_QUOTE_IN_V3, amt, q), c.accounts(&t.wsol.0, &t.vtok)), "0-slippage curve buy");
    let got = e.tok(&t.vtok);
    let (sr, tr) = c.reserves(&e);
    let q = ideal_sell(sr, tr, got);
    let s = args(side::SELL, en::ROUTE_PUMP_FUN, got, q, q);
    e.ok(&t.ix(&e, s, data(en::pump::SELL_V3, got, q), c.accounts(&t.w.vault, &t.vtok)), "0-slippage curve sell");
}

#[test]
fn fork_pump_curve_sandwich_rejected() {
    // A thief holding the session key front-runs the vault's buy on the same curve. The
    // relayer quoted before the front-run, so the fill falls outside the key's 0.5%.
    let Some(e) = fork_env() else { return };
    let c = Curve::load(&e);
    let t = Trader::new(&e, c.mint, 50);
    init_uva(&e, en::PUMP_FUN, &t.wsol.0);
    let (sr, tr) = c.reserves(&e);
    let amt = SOL / 10;
    let quote = ideal_buy(sr, tr, amt);
    let min_out = min_for(quote, 50);

    let thief = Pubkey::new_unique();
    e.fund(&thief, 20 * SOL);
    let thief_tok = create_ata(&e, &thief, &c.mint, &T22);
    let mut front = Instruction { program_id: pk(en::PUMP_FUN), accounts: c.accounts(&thief, &thief_tok), data: data(en::pump::BUY_EXACT_QUOTE_IN_V3, 2 * SOL, 1) };
    front.accounts[8].is_signer = true;
    e.ok(&front, "thief front-run on the real curve");

    let a = args(side::BUY, en::ROUTE_PUMP_FUN, amt, min_out, quote);
    expect_fail(e.run(&t.ix(&e, a, data(en::pump::BUY_EXACT_QUOTE_IN_V3, amt, min_out), c.accounts(&t.wsol.0, &t.vtok))), "vault buy after front-run");
    // and if the router data asks for less than min_out, the program's own check still holds
    expect_err(e.run(&t.ix(&e, a, data(en::pump::BUY_EXACT_QUOTE_IN_V3, amt, 1), c.accounts(&t.wsol.0, &t.vtok))), err::SLIPPAGE, "router min below min_out");
    assert_eq!(e.tok(&t.vtok), 0);
}

#[test]
fn fork_pump_curve_wrong_payer_rejected() {
    let Some(e) = fork_env() else { return };
    let c = Curve::load(&e);
    let t = Trader::new(&e, c.mint, 50);
    let a = args(side::BUY, en::ROUTE_PUMP_FUN, SOL / 20, 1, 1);
    // the vault can't pay native SOL from inside pump (it carries data): rejected up front
    expect_err(e.run(&t.ix(&e, a, data(en::pump::BUY_EXACT_QUOTE_IN_V3, SOL / 20, 1), c.accounts(&t.w.vault, &t.vtok))), err::BAD_ROUTE, "curve buy with vault as payer");
}

// ---------------------------------------------------------------------------
// PumpSwap (v2 trades)
// ---------------------------------------------------------------------------

struct Pool {
    m: HashMap<String, String>,
    mint: Pubkey,
    pool: Pubkey,
}

impl Pool {
    fn load(e: &Env) -> Pool {
        let m = load(e, "pool");
        let (mint, pool) = (key(&m["mint"]), key(&m["pool"]));
        Pool { m, mint, pool }
    }
    fn reserves(&self, e: &Env) -> (u64, u64) {
        let d = e.acc(&self.pool).data;
        let vq = if d.len() >= en::amm::VIRTUAL_QUOTE + 16 { i128::from_le_bytes(d[en::amm::VIRTUAL_QUOTE..en::amm::VIRTUAL_QUOTE + 16].try_into().unwrap()) } else { 0 };
        let q = e.tok(&key(&self.m["poolQuote"])) as i128 + vq;
        let b = en::rd_u64(&e.acc(&key(&self.m["poolBase"])).data, 64);
        (q as u64, b)
    }
    fn accounts(&self, t: &Trader) -> Vec<AccountMeta> {
        let p = pk(en::PUMP_SWAP);
        vec![
            AccountMeta::new(self.pool, false),
            AccountMeta::new(t.w.vault, false),
            AccountMeta::new_readonly(key(&self.m["globalConfig"]), false),
            AccountMeta::new_readonly(self.mint, false),
            AccountMeta::new_readonly(pk(en::WSOL_MINT), false),
            AccountMeta::new(t.vtok, false),
            AccountMeta::new(t.wsol.0, false),
            AccountMeta::new(key(&self.m["poolBase"]), false),
            AccountMeta::new(key(&self.m["poolQuote"]), false),
            AccountMeta::new_readonly(key(&self.m["baseTokenProgram"]), false),
            AccountMeta::new_readonly(pk(en::TOKEN_PROGRAM), false),
            AccountMeta::new_readonly(SYSTEM, false),
            AccountMeta::new(pda(&[b"user_volume_accumulator", t.w.vault.as_ref()], &p).0, false),
            AccountMeta::new_readonly(key(&self.m["feeConfig"]), false),
            AccountMeta::new(key(&self.m["buyback"]), false),
            AccountMeta::new_readonly(key(&self.m["eventAuthority"]), false),
            AccountMeta::new_readonly(p, false),
        ]
    }
}

#[test]
fn fork_pumpswap_buy_then_sell() {
    let Some(e) = fork_env() else { return };
    let p = Pool::load(&e);
    let t = Trader::new(&e, p.mint, 50);
    init_uva(&e, en::PUMP_SWAP, &t.w.vault);
    let (sr, tr) = p.reserves(&e);
    println!("pool {} effective reserves: {sr} lamports / {tr} tokens", p.pool);

    let amt = SOL / 20;
    let quote = ideal_buy(sr, tr, amt);
    let min_out = min_for(quote, 50);
    let a = args(side::BUY, en::ROUTE_PUMP_SWAP, amt, min_out, quote);
    let (v0, r0) = (e.lamports(&t.w.vault), e.lamports(&e.relayer));
    let cu = e.ok(&t.ix(&e, a, data(en::amm::BUY_EXACT_QUOTE_IN_V2, amt, min_out), p.accounts(&t)), "real PumpSwap buy_exact_quote_in_v2");
    let got = e.tok(&t.vtok);
    let spent = v0 - e.lamports(&t.w.vault) - amt / 100;
    println!("buy: {cu} CU, spent {spent} lamports, got {got} tokens, vs reserve ideal {:+.2} bps", dev_bps(got, ideal_buy(sr, tr, spent)));
    assert!(got >= min_out);
    assert_eq!(e.lamports(&e.relayer), r0);

    let (sr, tr) = p.reserves(&e);
    let quote = ideal_sell(sr, tr, got);
    let min_out = min_for(quote, 50);
    let s = args(side::SELL, en::ROUTE_PUMP_SWAP, got, min_out, quote);
    let v1 = e.lamports(&t.w.vault);
    let cu = e.ok(&t.ix(&e, s, data(en::amm::SELL_V2, got, min_out), p.accounts(&t)), "real PumpSwap sell_v2");
    let gross = (e.lamports(&t.w.vault) - v1) * 100 / 99 + 1;
    println!("sell: {cu} CU, got {gross} lamports before platform fee, vs reserve ideal {:+.2} bps", dev_bps(gross, quote));
    assert_eq!(e.tok(&t.vtok), 0);
    assert_eq!(e.lamports(&e.relayer), r0);
}

#[test]
fn fork_pumpswap_sandwich_rejected() {
    let Some(e) = fork_env() else { return };
    let p = Pool::load(&e);
    let t = Trader::new(&e, p.mint, 50);
    init_uva(&e, en::PUMP_SWAP, &t.w.vault);
    let (sr, tr) = p.reserves(&e);
    let amt = SOL / 10;
    let quote = ideal_buy(sr, tr, amt);
    let min_out = min_for(quote, 50);
    // thief buys first through the same pool from his own wSOL
    let thief = Pubkey::new_unique();
    e.fund(&thief, SOL);
    let thief_base = create_ata(&e, &thief, &p.mint, &T22);
    let thief_wsol = e.wsol_acc(&thief, sr / 20);
    let mut acc = p.accounts(&t);
    acc[1] = AccountMeta::new(thief, true);
    acc[5] = AccountMeta::new(thief_base, false);
    acc[6] = AccountMeta::new(thief_wsol, false);
    acc[12] = AccountMeta::new(pda(&[b"user_volume_accumulator", thief.as_ref()], &pk(en::PUMP_SWAP)).0, false);
    e.ok(&Instruction { program_id: pk(en::PUMP_SWAP), accounts: acc, data: data(en::amm::BUY_EXACT_QUOTE_IN_V2, sr / 20, 1) }, "thief front-run on the real pool");
    let a = args(side::BUY, en::ROUTE_PUMP_SWAP, amt, min_out, quote);
    expect_err(e.run(&t.ix(&e, a, data(en::amm::BUY_EXACT_QUOTE_IN_V2, amt, 1), p.accounts(&t))), err::SLIPPAGE, "vault buy after front-run");
}

// ---------------------------------------------------------------------------
// Enshrinc Launch against the real pump.fun program (create_v2, v3 trades, creator fees)
// and the real fee-sharing program (can a stranger redirect the vault's creator fees?).
// ---------------------------------------------------------------------------

const FEES: Pubkey = solana_pubkey::pubkey!("pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ");
const MAYHEM: Pubkey = solana_pubkey::pubkey!("MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e");

fn lcfg_pda() -> Pubkey {
    pda(&[en::SEED_LAUNCH_CFG], &PID).0
}
fn bb_pda() -> Pubkey {
    pda(&[en::SEED_BUYBACK], &PID).0
}

fn launch_admin_ix(e: &Env, bps: u16) -> Instruction {
    let mut d = vec![ix::LAUNCH_ADMIN];
    d.extend(bps.to_le_bytes());
    d.extend([0u8; 32]);
    Instruction {
        program_id: PID,
        accounts: vec![
            AccountMeta::new(e.admin, true),
            AccountMeta::new_readonly(e.config, false),
            AccountMeta::new(lcfg_pda(), false),
            AccountMeta::new(bb_pda(), false),
            AccountMeta::new_readonly(SYSTEM, false),
        ],
        data: d,
    }
}

fn borsh_str(d: &mut Vec<u8>, s: &str) {
    d.extend((s.len() as u32).to_le_bytes());
    d.extend(s.as_bytes());
}

struct Launched {
    t: Trader,
    lm: HashMap<String, String>,
    curve: Curve,
    launch: Pubkey,
}

fn fork_launch(e: &Env, sell_bps: u16, no_withdraw: u8) -> Launched {
    e.ok(&launch_admin_ix(e, 3_000), "launch_admin");
    let lm = load(e, "launch");
    let cm = load(e, "curve"); // fee config / buyback recipient of live v3 trades
    let p = pk(en::PUMP_FUN);
    let mint = Pubkey::new_unique();
    let w = Wallet::new(e, 0x72, FXMSS_SHAPE_BALANCED, 4);
    e.fund(&w.vault, 5 * SOL);
    let skey = Pubkey::new_unique();
    let r = rules_blob(rules::MODE_ANY, en::ROUTE_PUMP_FUN | en::ROUTE_PUMP_SWAP, 300, SOL, 3 * SOL, NOW + 86_400, &[]);
    w.create_session(e, &skey, &r);
    let wsol = pda(&[en::SEED_WSOL, w.vault.as_ref()], &PID);
    let curve = pda(&[b"bonding-curve", mint.as_ref()], &p).0;
    let sol_vault = key(&lm["solVault"]);
    let launch = pda(&[en::SEED_LAUNCH, mint.as_ref()], &PID).0;
    let create = vec![
        AccountMeta::new(mint, true),
        AccountMeta::new_readonly(key(&lm["mintAuthority"]), false),
        AccountMeta::new(curve, false),
        AccountMeta::new(ata(&curve, &mint, &T22), false),
        AccountMeta::new_readonly(key(&lm["global"]), false),
        AccountMeta::new(wsol.0, false),
        AccountMeta::new_readonly(SYSTEM, false),
        AccountMeta::new_readonly(T22, false),
        AccountMeta::new_readonly(ATA, false),
        AccountMeta::new(MAYHEM, false),
        AccountMeta::new_readonly(key(&lm["globalParams"]), false),
        AccountMeta::new(sol_vault, false),
        AccountMeta::new(pda(&[b"mayhem-state", mint.as_ref()], &MAYHEM).0, false),
        AccountMeta::new(ata(&sol_vault, &mint, &T22), false),
        AccountMeta::new_readonly(key(&lm["eventAuthority"]), false),
        AccountMeta::new_readonly(p, false),
    ];
    let mut d = vec![ix::LAUNCH_CREATE, wsol.1];
    d.extend((SOL / 10).to_le_bytes());
    d.extend(sell_bps.to_le_bytes());
    d.push(no_withdraw);
    d.extend(en::pump_create::DISC);
    borsh_str(&mut d, "Enshrinc Test");
    borsh_str(&mut d, "ENTEST");
    borsh_str(&mut d, "https://app.enshrinc.com/meta/test.json");
    d.extend(w.vault.to_bytes()); // creator = the vault
    d.extend([0u8, 0u8]); // is_mayhem_mode = false, is_cashback_enabled = [false]
    d.extend(0u64.to_le_bytes()); // creator_fee_bps = [0] (default)
    d.push(0); // is_holder_reward = [false]
    let mut accounts = vec![
        AccountMeta::new_readonly(skey, true),
        AccountMeta::new(e.relayer, true),
        AccountMeta::new_readonly(e.config, false),
        AccountMeta::new(w.vault, false),
        AccountMeta::new(w.session(&skey), false),
        AccountMeta::new(wsol.0, false),
        AccountMeta::new(launch, false),
        AccountMeta::new_readonly(lcfg_pda(), false),
        AccountMeta::new_readonly(SYSTEM, false),
        AccountMeta::new_readonly(p, false),
    ];
    accounts.extend(create);
    let v0 = e.lamports(&w.vault);
    let cu = e.ok(&Instruction { program_id: PID, accounts, data: d }, "launch_create on real pump.fun create_v2");
    println!("launch_create (real create_v2): {cu} CU, vault paid {} lamports", v0 - e.lamports(&w.vault));
    let cd = e.acc(&curve).data;
    assert_eq!(&cd[en::pump_create::CREATOR..en::pump_create::CREATOR + 32], w.vault.as_ref(), "pump curve creator = the vault");
    assert_eq!(e.acc(&mint).owner, T22);
    let vtok = create_ata(e, &w.vault, &mint, &T22);
    let mut m = HashMap::new();
    for k in ["global", "eventAuthority"] {
        m.insert(k.to_string(), lm[k].clone());
    }
    for k in ["feeConfig", "buyback"] {
        m.insert(k.to_string(), cm[k].clone());
    }
    m.insert("curveBaseAta".into(), ata(&curve, &mint, &T22).to_string());
    let t = Trader { w, key: skey, mint, vtok, wsol };
    Launched { t, lm, curve: Curve { m, mint, curve }, launch }
}

impl Launched {
    fn swap(&self, e: &Env, a: SwapArgs, data: Vec<u8>, user: &Pubkey) -> Instruction {
        let mut i = self.t.ix(e, a, data, self.curve.accounts(user, &self.t.vtok));
        i.accounts.insert(13, AccountMeta::new(self.launch, false));
        i
    }
    fn creator_vault(&self) -> Pubkey {
        pda(&[b"creator-vault", self.t.w.vault.as_ref()], &pk(en::PUMP_FUN)).0
    }
    /// pump `sweep_creator_fee` (anyone): v3 trades leave creator fees on the curve until swept
    /// into ["creator-vault", creator].
    fn sweep_ix(&self, payer: &Pubkey) -> Instruction {
        let p = pk(en::PUMP_FUN);
        let (wsol, tp) = (pk(en::WSOL_MINT), pk(en::TOKEN_PROGRAM));
        let cv = self.creator_vault();
        Instruction {
            program_id: p,
            accounts: vec![
                AccountMeta::new(*payer, true),
                AccountMeta::new_readonly(key(&self.lm["global"]), false),
                AccountMeta::new_readonly(self.t.mint, false),
                AccountMeta::new_readonly(wsol, false),
                AccountMeta::new_readonly(tp, false),
                AccountMeta::new_readonly(ATA, false),
                AccountMeta::new_readonly(SYSTEM, false),
                AccountMeta::new(self.curve.curve, false),
                AccountMeta::new(ata(&self.curve.curve, &wsol, &tp), false),
                AccountMeta::new(cv, false),
                AccountMeta::new(ata(&cv, &wsol, &tp), false),
                AccountMeta::new_readonly(key(&self.lm["eventAuthority"]), false),
                AccountMeta::new_readonly(p, false),
            ],
            data: vec![32, 246, 191, 52, 8, 201, 73, 186],
        }
    }
    fn claim_ix(&self) -> Instruction {
        Instruction {
            program_id: PID,
            accounts: vec![
                AccountMeta::new(self.t.w.vault, false),
                AccountMeta::new_readonly(lcfg_pda(), false),
                AccountMeta::new(bb_pda(), false),
                AccountMeta::new(self.creator_vault(), false),
                AccountMeta::new_readonly(SYSTEM, false),
                AccountMeta::new_readonly(key(&self.lm["eventAuthority"]), false),
                AccountMeta::new_readonly(pk(en::PUMP_FUN), false),
            ],
            data: vec![ix::LAUNCH_CLAIM],
        }
    }
}

#[test]
fn fork_launch_buy_fees_and_sell_limit() {
    let Some(e) = fork_env() else { return };
    let l = fork_launch(&e, 100, 1);
    init_uva(&e, en::PUMP_FUN, &l.t.wsol.0);
    init_uva(&e, en::PUMP_FUN, &l.t.w.vault);

    // dev's first buy: a normal session swap on the fresh curve, with the launch PDA
    let (sr, tr) = l.curve.reserves(&e);
    let amt = SOL / 2;
    let q = ideal_buy(sr, tr, amt);
    let a = args(side::BUY, en::ROUTE_PUMP_FUN, amt, min_for(q, 300), q);
    let cu = e.ok(&l.swap(&e, a, data(en::pump::BUY_EXACT_QUOTE_IN_V3, amt, min_for(q, 300)), &l.t.wsol.0), "dev first buy");
    let got = e.tok(&l.t.vtok);
    let supply = en::rd_u64(&e.acc(&l.t.mint).data, 36);
    println!("dev first buy: {cu} CU, {got} tokens = {:.2}% of supply {supply}", got as f64 * 100.0 / supply as f64);

    // the public trades; creator fees accrue to pump's ["creator-vault", vault]
    let trader = Pubkey::new_unique();
    e.fund(&trader, 20 * SOL);
    let ttok = create_ata(&e, &trader, &l.t.mint, &T22);
    init_uva(&e, en::PUMP_FUN, &trader);
    let mut b = Instruction { program_id: pk(en::PUMP_FUN), accounts: l.curve.accounts(&trader, &ttok), data: data(en::pump::BUY_EXACT_QUOTE_IN_V3, 5 * SOL, 1) };
    b.accounts[8].is_signer = true;
    e.ok(&b, "public buys 5 SOL");
    let cv = l.creator_vault();
    let cd = e.acc(&l.curve.curve).data;
    println!("after the public buy: creator_vault {} lamports, curve creator_fee field {}", e.lamports(&cv), en::rd_u64(&cd, 125));
    e.ok(&l.sweep_ix(&trader), "sweep_creator_fee (permissionless)");
    println!("after sweep: creator_vault {} lamports, curve creator_fee field {}", e.lamports(&cv), en::rd_u64(&e.acc(&l.curve.curve).data, 125));

    // claim: fees into the vault, 30% to the buyback PDA
    let (v0, b0) = (e.lamports(&l.t.w.vault), e.lamports(&bb_pda()));
    let cu = e.ok(&l.claim_ix(), "launch_claim through real collect_creator_fee");
    let (dv, db) = (e.lamports(&l.t.w.vault) - v0, e.lamports(&bb_pda()) - b0);
    println!("launch_claim: {cu} CU, vault +{dv}, buyback +{db}");
    assert!(db > 0 && dv > 0, "fees collected and split");
    assert_eq!(db, (dv + db) * 3 / 10, "buyback = 30% of the collected fees");

    // the dev may sell at most 1% of supply per day
    let limit = supply / 100;
    let sell_amt = limit.min(got);
    let (sr, tr) = l.curve.reserves(&e);
    let q = ideal_sell(sr, tr, sell_amt);
    let s = args(side::SELL, en::ROUTE_PUMP_FUN, sell_amt, min_for(q, 300), q);
    e.ok(&l.swap(&e, s, data(en::pump::SELL_V3, sell_amt, min_for(q, 300)), &l.t.w.vault), "dev sells 1% of supply");
    let (sr, tr) = l.curve.reserves(&e);
    let q = ideal_sell(sr, tr, 1_000_000);
    let s = args(side::SELL, en::ROUTE_PUMP_FUN, 1_000_000, min_for(q, 300).max(1), q.max(1));
    expect_err(e.run(&l.swap(&e, s, data(en::pump::SELL_V3, 1_000_000, 1), &l.t.w.vault)), err::LAUNCH_LIMIT, "dev sells past 1%/day on the real curve");
}

#[test]
fn fork_launch_fee_sharing_hijack() {
    // pump's fee-sharing program can turn a coin's creator into a sharing config; if a
    // stranger could do that for a launched coin, the vault's creator fees would leave
    // through distribute_creator_fees instead of launch_claim.
    let Some(mut e) = fork_env() else { return };
    // pump-fees sizes the sharing config's rent with its own constant, a few bytes short of
    // Mollusk's 2575 lamports/byte model; the runtime check is irrelevant to this question.
    e.ctx.mollusk.config.rent_exempt_checks = false;
    let l = fork_launch(&e, 100, 1);
    let stranger = Pubkey::new_unique();
    e.fund(&stranger, SOL);
    let p = pk(en::PUMP_FUN);
    let amm = pk(en::PUMP_SWAP);
    let pool = FEES; // optional account left empty: the coin has no PumpSwap pool yet
    let mk = |payer: Pubkey, mint: Pubkey, curve: Pubkey| Instruction {
        program_id: FEES,
        accounts: vec![
            AccountMeta::new_readonly(key(&l.lm["feesEventAuthority"]), false),
            AccountMeta::new_readonly(FEES, false),
            AccountMeta::new(payer, true),
            AccountMeta::new_readonly(key(&l.lm["global"]), false), // pump global
            AccountMeta::new_readonly(mint, false),
            AccountMeta::new(pda(&[b"sharing-config", mint.as_ref()], &FEES).0, false),
            AccountMeta::new_readonly(SYSTEM, false),
            AccountMeta::new(curve, false),
            AccountMeta::new_readonly(p, false),
            AccountMeta::new_readonly(key(&l.lm["eventAuthority"]), false),
            AccountMeta::new(pool, false),
            AccountMeta::new_readonly(amm, false),
            AccountMeta::new_readonly(key(&l.lm["ammEventAuthority"]), false),
        ],
        data: vec![195, 78, 86, 76, 111, 52, 251, 213],
    };
    // control: on a coin whose creator is a plain wallet, that wallet can create the config
    let other = Pubkey::new_unique();
    e.fund(&other, SOL);
    let m2 = Pubkey::new_unique();
    let c2 = pda(&[b"bonding-curve", m2.as_ref()], &p).0;
    let sv = key(&l.lm["solVault"]);
    let mut d = en::pump_create::DISC.to_vec();
    borsh_str(&mut d, "Control");
    borsh_str(&mut d, "CTRL");
    borsh_str(&mut d, "https://example.com/c.json");
    d.extend(other.to_bytes());
    d.extend([0u8, 0u8]);
    d.extend(0u64.to_le_bytes());
    d.push(0);
    let create = Instruction {
        program_id: p,
        accounts: vec![
            AccountMeta::new(m2, true),
            AccountMeta::new_readonly(key(&l.lm["mintAuthority"]), false),
            AccountMeta::new(c2, false),
            AccountMeta::new(ata(&c2, &m2, &T22), false),
            AccountMeta::new_readonly(key(&l.lm["global"]), false),
            AccountMeta::new(other, true),
            AccountMeta::new_readonly(SYSTEM, false),
            AccountMeta::new_readonly(T22, false),
            AccountMeta::new_readonly(ATA, false),
            AccountMeta::new(MAYHEM, false),
            AccountMeta::new_readonly(key(&l.lm["globalParams"]), false),
            AccountMeta::new(sv, false),
            AccountMeta::new(pda(&[b"mayhem-state", m2.as_ref()], &MAYHEM).0, false),
            AccountMeta::new(ata(&sv, &m2, &T22), false),
            AccountMeta::new_readonly(key(&l.lm["eventAuthority"]), false),
            AccountMeta::new_readonly(p, false),
        ],
        data: d,
    };
    e.ok(&create, "control coin, creator = a plain wallet");
    let (r, _) = e.run(&mk(stranger, m2, c2));
    println!("create_fee_sharing_config by a stranger on the control coin: {r:?}");
    assert!(r.is_err());
    e.ok(&mk(other, m2, c2), "the control coin's creator creates a fee-sharing config");
    let (r, _) = e.run(&mk(stranger, l.t.mint, l.curve.curve));
    println!("create_fee_sharing_config by a stranger on the launched coin: {r:?}");
    assert!(r.is_err(), "a stranger must not be able to put a fee-sharing config on a launched coin");
    let cd = e.acc(&l.curve.curve).data;
    assert_eq!(&cd[en::pump_create::CREATOR..en::pump_create::CREATOR + 32], l.t.w.vault.as_ref(), "creator unchanged");
}
