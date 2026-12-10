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
