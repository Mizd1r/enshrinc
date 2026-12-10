//! enshrinc_wallet on Mollusk (Agave 4.4 SVM): happy paths, CU measurements, attacks.
//! Run: `cargo build-sbf` in programs/enshrinc_wallet, then `cargo test --release -p wallet-tests -- --nocapture --test-threads=1`.

use mollusk_svm::{program::keyed_account_for_system_program, result::ProgramResult, Mollusk, MolluskContext};
use mollusk_svm_programs_token::token;
use sha2::{Digest, Sha256};
use shrincs_verify::{params::*, sign};
use solana_account::Account;
use solana_instruction::{AccountMeta, Instruction};
use solana_program_pack::Pack;
use solana_pubkey::Pubkey;
use spl_token_interface::state::{Account as TokenAccount, AccountState, Mint};
use std::{cell::RefCell, collections::HashMap, rc::Rc};

const PROGRAM_ID: Pubkey = solana_pubkey::pubkey!("4LfFcKa64LYV1LkRz4AAedANypQfXz1qCgRn8TFJbPDD");
const SYSTEM: Pubkey = solana_pubkey::pubkey!("11111111111111111111111111111111");
const DOMAIN: &[u8] = b"enshrinc:v1";
const RENT_MIN: u64 = 890_880;
// Vault layout: disc 8 | id 32 | pubkey 48 | guardian 32 | shape, depth, bump, scheme | nonce u64 | next_leaf u64
const VAULT_NONCE: usize = 8 + 32 + 48 + 32 + 4;
const CHUNK: usize = 900;
const ANCHOR_ERR_BASE: u32 = 6000;
// error codes (order of enum E)
const E_LEAF_USED: u32 = 6004;
const E_GUARDIAN_REQUIRED: u32 = 6003;
const E_LEAF_NOT_RESERVED: u32 = 6006;
const E_BUFFER_MISMATCH: u32 = 6008;
const E_MESSAGE_MISMATCH: u32 = 6009;
const E_BAD_SIGNATURE: u32 = 6010;
const E_INSUFFICIENT: u32 = 6012;

fn disc(name: &str) -> [u8; 8] {
    let h = Sha256::digest(format!("global:{name}").as_bytes());
    h[..8].try_into().unwrap()
}
fn sha(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}
fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &PROGRAM_ID).0
}

type Store = Rc<RefCell<HashMap<Pubkey, Account>>>;

struct Env {
    ctx: MolluskContext<HashMap<Pubkey, Account>>,
}

fn env() -> Env {
    std::env::set_var(
        "SBF_OUT_DIR",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../programs/enshrinc_wallet/target/deploy"),
    );
    let mut m = Mollusk::new(&PROGRAM_ID, "enshrinc_wallet");
    token::add_program(&mut m);
    m.compute_budget.compute_unit_limit = 1_400_000;
    let mut store = HashMap::new();
    let (sk, sa) = keyed_account_for_system_program();
    store.insert(sk, sa);
    let ctx = m.with_context(store);
    Env { ctx }
}

#[allow(dead_code)]
fn _unused(_: Store) {}

impl Env {
    fn fund(&self, k: &Pubkey, lamports: u64) {
        let mut st = self.ctx.account_store.borrow_mut();
        match st.get_mut(k) {
            Some(a) => a.lamports += lamports,
            None => {
                st.insert(*k, Account { lamports, owner: SYSTEM, ..Default::default() });
            }
        }
    }
    fn acc(&self, k: &Pubkey) -> Account {
        self.ctx.account_store.borrow().get(k).cloned().unwrap_or_default()
    }
    fn run(&self, ix: &Instruction) -> (Result<(), String>, u64) {
        let r = self.ctx.process_instruction(ix);
        let res = match &r.program_result {
            ProgramResult::Success => Ok(()),
            e => Err(format!("{e:?}")),
        };
        (res, r.compute_units_consumed)
    }
}

fn assert_err(r: (Result<(), String>, u64), code: u32, what: &str) {
    let e = r.0.expect_err(&format!("{what}: expected failure"));
    assert!(e.contains(&format!("Custom({code})")), "{what}: expected custom {code} ({}), got {e}", code - ANCHOR_ERR_BASE);
    println!("  rejected as expected: {what} -> 0x{code:x}");
}

struct Wallet {
    sk: [u8; 82],
    pk: [u8; 48],
    guardian: Pubkey,
    vault: Pubkey,
    relayer: Pubkey,
}

impl Wallet {
    fn new(e: &Env, seed_byte: u8, shape: u8, depth: u8) -> Wallet {
        let seed = [seed_byte; 48];
        let (sk, pk) = sign::keygen(&seed, shape, depth).unwrap();
        let guardian = Pubkey::new_unique();
        let relayer = Pubkey::new_unique();
        e.fund(&relayer, 100_000_000_000);
        e.fund(&guardian, 0);
        let id = sha(&[b"enshrinc:vault:v1", &pk, guardian.as_ref(), &[shape, depth]]);
        let vault = pda(&[b"vault", &id]);
        let mut data = disc("create_vault").to_vec();
        data.extend_from_slice(&id);
        data.extend_from_slice(&pk);
        data.extend_from_slice(&[shape, depth]);
        let ix = Instruction {
            program_id: PROGRAM_ID,
            accounts: vec![
                AccountMeta::new(relayer, true),
                AccountMeta::new_readonly(guardian, false),
                AccountMeta::new(vault, false),
                AccountMeta::new_readonly(SYSTEM, false),
            ],
            data,
        };
        let (r, cu) = e.run(&ix);
        r.expect("create_vault");
        println!("create_vault: {cu} CU");
        Wallet { sk, pk, guardian, vault, relayer }
    }
    fn nonce(&self, e: &Env) -> u64 {
        let d = e.acc(&self.vault).data;
        u64::from_le_bytes(d[VAULT_NONCE..VAULT_NONCE + 8].try_into().unwrap())
    }
    fn next_leaf(&self, e: &Env) -> u64 {
        let d = e.acc(&self.vault).data;
        u64::from_le_bytes(d[VAULT_NONCE + 8..VAULT_NONCE + 16].try_into().unwrap())
    }
    fn sigbuf(&self, authority: &Pubkey) -> Pubkey {
        pda(&[b"sigbuf", self.vault.as_ref(), authority.as_ref()])
    }
    fn msg(&self, action: u8, nonce: u64, params: &[u8]) -> Vec<u8> {
        let mut m = PROGRAM_ID.to_bytes().to_vec();
        m.extend_from_slice(self.vault.as_ref());
        m.push(action);
        m.extend_from_slice(&nonce.to_le_bytes());
        m.extend_from_slice(params);
        m
    }
    fn open(&self, e: &Env, authority: &Pubkey, msg_hash: [u8; 32], sig_len: u32, leaf: Option<u64>, with_guardian: bool) -> (Result<(), String>, u64) {
        let mut data = disc("open_sig_buffer").to_vec();
        data.extend_from_slice(&msg_hash);
        data.extend_from_slice(&sig_len.to_le_bytes());
        match leaf {
            None => data.push(0),
            Some(c) => {
                data.push(1);
                data.extend_from_slice(&c.to_le_bytes());
            }
        }
        let guardian = if with_guardian { AccountMeta::new_readonly(self.guardian, true) } else { AccountMeta::new_readonly(PROGRAM_ID, false) };
        e.run(&Instruction {
            program_id: PROGRAM_ID,
            accounts: vec![
                AccountMeta::new(*authority, true),
                AccountMeta::new(self.vault, false),
                AccountMeta::new(self.sigbuf(authority), false),
                guardian,
                AccountMeta::new_readonly(SYSTEM, false),
            ],
            data,
        })
    }
    fn write(&self, e: &Env, authority: &Pubkey, buf: &Pubkey, sig: &[u8]) -> (Result<(), String>, u64) {
        let mut total = 0;
        for (i, ch) in sig.chunks(CHUNK).enumerate() {
            let mut data = disc("write_sig_buffer").to_vec();
            data.extend_from_slice(&((i * CHUNK) as u32).to_le_bytes());
            data.extend_from_slice(&(ch.len() as u32).to_le_bytes());
            data.extend_from_slice(ch);
            let (r, cu) = e.run(&Instruction {
                program_id: PROGRAM_ID,
                accounts: vec![AccountMeta::new_readonly(*authority, true), AccountMeta::new(*buf, false)],
                data,
            });
            total += cu;
            if r.is_err() {
                return (r, total);
            }
        }
        (Ok(()), total)
    }
    fn withdraw_sol_ix(&self, authority: &Pubkey, recipient: &Pubkey, amount: u64) -> Instruction {
        let mut data = disc("withdraw_sol").to_vec();
        data.extend_from_slice(&amount.to_le_bytes());
        Instruction {
            program_id: PROGRAM_ID,
            accounts: vec![
                AccountMeta::new(self.vault, false),
                AccountMeta::new(self.sigbuf(authority), false),
                AccountMeta::new(*authority, false),
                AccountMeta::new(*recipient, false),
            ],
            data,
        }
    }
    fn sol_params(recipient: &Pubkey, amount: u64) -> Vec<u8> {
        let mut p = recipient.to_bytes().to_vec();
        p.extend_from_slice(&amount.to_le_bytes());
        p
    }
    /// Full flow: reserve (if stateful) → sign → upload → withdraw. Returns (withdraw CU, sig len).
    fn withdraw_sol(&self, e: &Env, recipient: &Pubkey, amount: u64, leaf: Option<u64>) -> (Result<(), String>, u64, usize) {
        let nonce = self.nonce(e);
        let msg = self.msg(1, nonce, &Self::sol_params(recipient, amount));
        let sig = sign::sign(&msg, DOMAIN, &self.sk, leaf, None).unwrap();
        let (r, _) = self.open(e, &self.relayer, sha(&[&msg]), sig.len() as u32, leaf, leaf.is_some());
        r.expect("open");
        let buf = self.sigbuf(&self.relayer);
        self.write(e, &self.relayer, &buf, &sig).0.expect("write");
        let (r, cu) = e.run(&self.withdraw_sol_ix(&self.relayer, recipient, amount));
        (r, cu, sig.len())
    }
}

#[test]
fn cu_table_and_happy_paths() {
    let e = env();
    let to = Pubkey::new_unique();
    e.fund(&to, RENT_MIN);
    let mut rows: Vec<(String, usize, u64)> = vec![];

    // UXMSS depth 255 (BIP default): smallest (ctr 0) and largest (ctr 254/255) stateful signatures.
    let w = Wallet::new(&e, 0x11, FXMSS_SHAPE_UNBALANCED, 255);
    e.fund(&w.vault, 10_000_000_000);
    for ctr in [0u64, 1, 31, 127, 254, 255] {
        let before = e.acc(&to).lamports;
        let (r, cu, len) = w.withdraw_sol(&e, &to, 1_000_000, Some(ctr));
        r.unwrap_or_else(|x| panic!("UXMSS ctr {ctr}: {x}"));
        assert_eq!(e.acc(&to).lamports, before + 1_000_000);
        assert_eq!(w.next_leaf(&e), ctr + 1);
        rows.push((format!("stateful UXMSS-255 leaf #{ctr}"), len, cu));
    }
    // BXMSS depth 10 / 12 (recommended for wallets: constant size)
    for depth in [10u8, 12] {
        let w = Wallet::new(&e, 0x20 + depth, FXMSS_SHAPE_BALANCED, depth);
        e.fund(&w.vault, 10_000_000_000);
        let last = (1u64 << depth) - 1;
        for ctr in [0u64, last] {
            let (r, cu, len) = w.withdraw_sol(&e, &to, 1_000_000, Some(ctr));
            r.unwrap_or_else(|x| panic!("BXMSS-{depth} ctr {ctr}: {x}"));
            rows.push((format!("stateful BXMSS-{depth} leaf #{ctr}"), len, cu));
        }
    }
    // Stateless: CU depends on the (signer-chosen) message; sample several.
    let mut sl = vec![];
    for i in 0..12u64 {
        let (r, cu, len) = w.withdraw_sol(&e, &to, 1_000 + i, None);
        r.expect("stateless withdraw");
        assert_eq!(len, 5777);
        sl.push(cu);
    }
    sl.sort();
    rows.push(("stateless (12 samples) min".into(), 5777, sl[0]));
    rows.push(("stateless (12 samples) max".into(), 5777, *sl.last().unwrap()));

    println!("\n| signature | sig bytes | withdraw_sol CU |\n|---|---|---|");
    for (n, l, c) in &rows {
        println!("| {n} | {l} | {c} |");
    }
}

/// Count F-calls of a stateless verify to extrapolate the worst case.
#[test]
fn stateless_worst_case_model() {
    let e = env();
    let to = Pubkey::new_unique();
    e.fund(&to, RENT_MIN);
    let w = Wallet::new(&e, 0x33, FXMSS_SHAPE_BALANCED, 4);
    e.fund(&w.vault, 10_000_000_000);
    let mut pts = vec![];
    for i in 0..16u64 {
        let nonce = w.nonce(&e);
        let msg = w.msg(1, nonce, &Wallet::sol_params(&to, 500 + i));
        let sig = sign::sign(&msg, DOMAIN, &w.sk, None, None).unwrap();
        let chain_steps = stateless_chain_steps(&w.pk, &msg, &sig);
        let (r, cu, _) = w.withdraw_sol(&e, &to, 500 + i, None);
        r.unwrap();
        pts.push((chain_steps as f64, cu as f64));
    }
    // least squares cu = a + b * steps
    let n = pts.len() as f64;
    let (sx, sy) = pts.iter().fold((0.0, 0.0), |a, p| (a.0 + p.0, a.1 + p.1));
    let sxx: f64 = pts.iter().map(|p| p.0 * p.0).sum();
    let sxy: f64 = pts.iter().map(|p| p.0 * p.1).sum();
    let b = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    let a = (sy - b * sx) / n;
    let max_steps = 5.0 * 35.0 * 15.0;
    println!("stateless CU ≈ {a:.0} + {b:.1} × chain_steps; worst case (all {max_steps} steps) ≈ {:.0} CU", a + b * max_steps);
    for p in &pts {
        println!("  steps {} -> {} CU", p.0, p.1);
    }
    assert!(a + b * max_steps < 1_400_000.0);
}

fn stateless_chain_steps(pk: &[u8; 48], msg: &[u8], sig: &[u8]) -> u32 {
    // Recompute the WOTS-TW messages per layer via the public verify path: we only need
    // the chain indexes, which come from the hypertree messages. Easiest: count hashes by
    // re-running the reference structure with an instrumented counter.
    shrincs_verify_count::count(pk, msg, sig)
}

mod shrincs_verify_count {
    //! Recount WOTS-TW chain steps of a stateless signature (host only).
    use shrincs_verify::hash::{adrs, base_2b, sha256v, Th};
    use shrincs_verify::params::*;
    pub fn count(pk: &[u8; 48], msg: &[u8], sig: &[u8]) -> u32 {
        let pk_seed: &[u8; 16] = pk[0..16].try_into().unwrap();
        let (sl_root, sf_root) = (&pk[16..32], &pk[32..48]);
        let th = Th::new(pk_seed);
        let s = &sig[1..];
        let r = &s[..16];
        let ctx_hdr = [0u8, super::DOMAIN.len() as u8];
        let inner = sha256v(&[r, pk_seed, sl_root, &ctx_hdr, super::DOMAIN, sf_root, msg]);
        let d = sha256v(&[r, pk_seed, &inner, &[0u8; 4]]);
        let mut tree = 0u64;
        for b in &d[17..22] {
            tree = (tree << 8) | *b as u64;
        }
        tree &= (1 << 36) - 1;
        let mut leaf = (((d[22] as u32) << 8) | d[23] as u32) & 511;
        // FORS root
        let set: [u32; 10] = base_2b(&d[..17], 13);
        let mut roots = [0u8; 160];
        for i in 0..10 {
            let off = i * 16 * 14;
            let ti = i as u32 * 8192 + set[i];
            let mut node = th.t(&adrs(0, tree, SL_FORS_TREE, leaf, 0, ti), &s[16 + off..16 + off + 16], &[]);
            for j in 0..13u32 {
                let so = 16 + off + 16 * (j as usize + 1);
                let a = adrs(0, tree, SL_FORS_TREE, leaf, j + 1, ti >> (j + 1));
                node = if (ti >> j) & 1 == 1 { th.t(&a, &s[so..so + 16], &node) } else { th.t(&a, &node, &s[so..so + 16]) };
            }
            roots[i * 16..i * 16 + 16].copy_from_slice(&node);
        }
        let mut m = th.t(&adrs(0, tree, SL_FORS_ROOTS, leaf, 0, 0), &roots, &[]);
        let ht = &s[16 + FORS_SIGNATURE_SIZE..];
        let mut steps = 0;
        for j in 0..5usize {
            let ls = &ht[j * 704..(j + 1) * 704];
            let mi: [u32; 32] = base_2b(&m, 4);
            let cs = 480 - mi.iter().sum::<u32>();
            let mut idx = [0u32; 35];
            idx[..32].copy_from_slice(&mi);
            for i in 0..3 {
                idx[34 - i] = (cs >> (4 * i)) & 15;
            }
            let mut tips = [0u8; 560];
            for i in 0..35 {
                let mut node: [u8; 16] = ls[i * 16..i * 16 + 16].try_into().unwrap();
                for k in idx[i]..15 {
                    node = th.t(&adrs(j as u8, tree, SL_WOTS_TW_HASH, leaf, i as u32, k), &node, &[]);
                    steps += 1;
                }
                tips[i * 16..i * 16 + 16].copy_from_slice(&node);
            }
            let mut node = th.t(&adrs(j as u8, tree, SL_WOTS_TW_PK, leaf, 0, 0), &tips, &[]);
            for k in 0..9u32 {
                let a = adrs(j as u8, tree, SL_XMSS_TREE, 0, k + 1, leaf >> (k + 1));
                let sib = &ls[560 + k as usize * 16..560 + k as usize * 16 + 16];
                node = if (leaf >> k) & 1 == 1 { th.t(&a, sib, &node) } else { th.t(&a, &node, sib) };
            }
            m = node;
            leaf = (tree & 511) as u32;
            tree >>= 9;
        }
        assert_eq!(&m, sl_root);
        steps
    }
}

#[test]
fn attacks_are_rejected() {
    let e = env();
    let to = Pubkey::new_unique();
    let thief = Pubkey::new_unique();
    e.fund(&to, RENT_MIN);
    e.fund(&thief, 10_000_000_000);
    let w = Wallet::new(&e, 0x44, FXMSS_SHAPE_BALANCED, 6);
    e.fund(&w.vault, 10_000_000_000);
    let vault_start = e.acc(&w.vault).lamports;

    // 1. Withdraw with an empty (all-zero) buffer: no signature at all.
    let n = w.nonce(&e);
    let msg = w.msg(1, n, &Wallet::sol_params(&thief, 1_000_000_000));
    w.open(&e, &thief, sha(&[&msg]), 5777, None, false).0.unwrap();
    assert_err(e.run(&w.withdraw_sol_ix(&thief, &thief, 1_000_000_000)), E_BAD_SIGNATURE, "withdraw with no signature");

    // 2. Garbage signature bytes.
    let buf = w.sigbuf(&thief);
    w.write(&e, &thief, &buf, &vec![0xAB; 5777]).0.unwrap();
    assert_err(e.run(&w.withdraw_sol_ix(&thief, &thief, 1_000_000_000)), E_BAD_SIGNATURE, "garbage signature");
    close(&e, &thief, &buf);

    // 3. Foreign key: a valid SHRINCS signature by another key over the exact message.
    let (other_sk, _) = sign::keygen(&[0x99; 48], FXMSS_SHAPE_BALANCED, 6).unwrap();
    let forged = sign::sign(&msg, DOMAIN, &other_sk, None, None).unwrap();
    w.open(&e, &thief, sha(&[&msg]), forged.len() as u32, None, false).0.unwrap();
    w.write(&e, &thief, &buf, &forged).0.unwrap();
    assert_err(e.run(&w.withdraw_sol_ix(&thief, &thief, 1_000_000_000)), E_BAD_SIGNATURE, "foreign key signature");
    close(&e, &thief, &buf);

    // 4. Honest withdraw (stateful leaf 0) succeeds.
    let (r, _, _) = w.withdraw_sol(&e, &to, 7_000, Some(0));
    r.unwrap();
    let honest_msg = w.msg(1, 0, &Wallet::sol_params(&to, 7_000));
    let honest_sig = sign::sign(&honest_msg, DOMAIN, &w.sk, Some(0), None).unwrap();

    // 5. Replay of the published honest signature: old msg hash (nonce moved on).
    w.open(&e, &thief, sha(&[&honest_msg]), honest_sig.len() as u32, None, false).0.unwrap();
    w.write(&e, &thief, &buf, &honest_sig).0.unwrap();
    assert_err(e.run(&w.withdraw_sol_ix(&thief, &to, 7_000)), E_MESSAGE_MISMATCH, "replay (old nonce)");
    close(&e, &thief, &buf);
    // ... and with the current message hash: signature does not cover nonce 1.
    let cur = w.msg(1, w.nonce(&e), &Wallet::sol_params(&to, 7_000));
    w.open(&e, &thief, sha(&[&cur]), honest_sig.len() as u32, None, false).0.unwrap();
    w.write(&e, &thief, &buf, &honest_sig).0.unwrap();
    assert_err(e.run(&w.withdraw_sol_ix(&thief, &to, 7_000)), E_BAD_SIGNATURE, "replay (current nonce)");
    close(&e, &thief, &buf);

    // 6. Corrupted signature: flip one byte of a fresh valid signature.
    let cur = w.msg(1, w.nonce(&e), &Wallet::sol_params(&to, 5));
    let mut sig = sign::sign(&cur, DOMAIN, &w.sk, Some(1), None).unwrap();
    w.open(&e, &w.relayer, sha(&[&cur]), sig.len() as u32, Some(1), true).0.unwrap();
    sig[300] ^= 1;
    let rb = w.sigbuf(&w.relayer);
    w.write(&e, &w.relayer, &rb, &sig).0.unwrap();
    assert_err(e.run(&w.withdraw_sol_ix(&w.relayer, &to, 5)), E_BAD_SIGNATURE, "corrupted signature");
    close(&e, &w.relayer, &rb);

    // 7. Valid signature, but the thief changes recipient / amount in the instruction.
    let cur = w.msg(1, w.nonce(&e), &Wallet::sol_params(&to, 5));
    let sig = sign::sign(&cur, DOMAIN, &w.sk, Some(2), None).unwrap();
    w.open(&e, &w.relayer, sha(&[&cur]), sig.len() as u32, Some(2), true).0.unwrap();
    w.write(&e, &w.relayer, &rb, &sig).0.unwrap();
    assert_err(e.run(&w.withdraw_sol_ix(&w.relayer, &thief, 5)), E_MESSAGE_MISMATCH, "swap recipient");
    assert_err(e.run(&w.withdraw_sol_ix(&w.relayer, &to, 5_000_000_000)), E_MESSAGE_MISMATCH, "inflate amount");
    // thief opens own buffer with the forged message hash and copies the signature
    let forged_msg = w.msg(1, w.nonce(&e), &Wallet::sol_params(&thief, 5));
    w.open(&e, &thief, sha(&[&forged_msg]), sig.len() as u32, None, false).0.unwrap();
    w.write(&e, &thief, &buf, &sig).0.unwrap();
    assert_err(e.run(&w.withdraw_sol_ix(&thief, &thief, 5)), E_BAD_SIGNATURE, "copied signature, other recipient");
    close(&e, &thief, &buf);
    // the honest one still goes through
    e.run(&w.withdraw_sol_ix(&w.relayer, &to, 5)).0.unwrap();

    // 8. Stateful leaf rules.
    assert_err(w.open(&e, &w.relayer, [0; 32], 600, Some(1), true), E_LEAF_USED, "reserve a used leaf");
    assert_err(w.open(&e, &w.relayer, [0; 32], 600, Some(10), false), E_GUARDIAN_REQUIRED, "reserve without guardian");
    //    stateful signature in a buffer without reservation
    let cur = w.msg(1, w.nonce(&e), &Wallet::sol_params(&to, 9));
    let sig = sign::sign(&cur, DOMAIN, &w.sk, Some(20), None).unwrap();
    w.open(&e, &thief, sha(&[&cur]), sig.len() as u32, None, false).0.unwrap();
    w.write(&e, &thief, &buf, &sig).0.unwrap();
    assert_err(e.run(&w.withdraw_sol_ix(&thief, &to, 9)), E_LEAF_NOT_RESERVED, "unreserved stateful leaf");
    close(&e, &thief, &buf);
    //    signature with a burned leaf (leaf 0 reused for a new message)
    let sig = sign::sign(&cur, DOMAIN, &w.sk, Some(0), None).unwrap();
    w.open(&e, &w.relayer, sha(&[&cur]), sig.len() as u32, Some(5), true).0.unwrap();
    w.write(&e, &w.relayer, &rb, &sig).0.unwrap();
    assert_err(e.run(&w.withdraw_sol_ix(&w.relayer, &to, 9)), E_LEAF_NOT_RESERVED, "burned leaf reused");
    close(&e, &w.relayer, &rb);

    // 9. Buffer hijack: thief writes into the relayer's buffer.
    w.open(&e, &w.relayer, [0; 32], 600, None, false).0.unwrap();
    assert_err(w.write(&e, &thief, &rb, &[1, 2, 3]), E_BUFFER_MISMATCH, "write into someone else's buffer");
    close(&e, &w.relayer, &rb);

    // 10. Cannot drain below rent / more than balance.
    let bal = e.acc(&w.vault).lamports;
    let (r, _, _) = w.withdraw_sol(&e, &to, bal, Some(6));
    assert_err((r, 0), E_INSUFFICIENT, "withdraw whole balance incl. rent");
    close(&e, &w.relayer, &rb);

    // 11. close_sig_buffer cannot be pointed at the vault.
    let (r, _) = e.run(&Instruction {
        program_id: PROGRAM_ID,
        accounts: vec![AccountMeta::new(thief, true), AccountMeta::new(w.vault, false)],
        data: disc("close_sig_buffer").to_vec(),
    });
    assert!(r.is_err(), "close vault via close_sig_buffer");
    println!("  rejected as expected: close_sig_buffer on the vault -> {}", r.unwrap_err());

    // Net effect: only the two honest withdrawals left the vault.
    assert_eq!(e.acc(&w.vault).lamports, vault_start - 7_000 - 5);
    assert_eq!(e.acc(&to).lamports, RENT_MIN + 7_005);
}

fn close(e: &Env, authority: &Pubkey, buf: &Pubkey) {
    e.run(&Instruction {
        program_id: PROGRAM_ID,
        accounts: vec![AccountMeta::new(*authority, true), AccountMeta::new(*buf, false)],
        data: disc("close_sig_buffer").to_vec(),
    })
    .0
    .expect("close");
}

#[test]
fn spl_withdraw() {
    let e = env();
    let w = Wallet::new(&e, 0x55, FXMSS_SHAPE_BALANCED, 6);
    e.fund(&w.vault, 1_000_000_000);
    let mint = Pubkey::new_unique();
    let vault_token = Pubkey::new_unique();
    let dest = Pubkey::new_unique();
    let thief_ta = Pubkey::new_unique();
    let owner_dest = Pubkey::new_unique();
    {
        let mut s = e.ctx.account_store.borrow_mut();
        s.insert(mint, token::create_account_for_mint(Mint { mint_authority: None.into(), supply: 1_000_000, decimals: 6, is_initialized: true, freeze_authority: None.into() }));
        let ta = |owner: Pubkey, amount: u64| token::create_account_for_token_account(TokenAccount { mint, owner, amount, delegate: None.into(), state: AccountState::Initialized, is_native: None.into(), delegated_amount: 0, close_authority: None.into() });
        s.insert(vault_token, ta(w.vault, 1_000_000));
        s.insert(dest, ta(owner_dest, 0));
        s.insert(thief_ta, ta(Pubkey::new_unique(), 0));
    }
    let ix = |authority: &Pubkey, destination: &Pubkey, amount: u64| {
        let mut data = disc("withdraw_spl").to_vec();
        data.extend_from_slice(&amount.to_le_bytes());
        Instruction {
            program_id: PROGRAM_ID,
            accounts: vec![
                AccountMeta::new(w.vault, false),
                AccountMeta::new(w.sigbuf(authority), false),
                AccountMeta::new(*authority, false),
                AccountMeta::new(vault_token, false),
                AccountMeta::new_readonly(mint, false),
                AccountMeta::new(*destination, false),
                AccountMeta::new_readonly(token::ID, false),
            ],
            data,
        }
    };
    let mut params = mint.to_bytes().to_vec();
    params.extend_from_slice(dest.as_ref());
    params.extend_from_slice(&250_000u64.to_le_bytes());
    let msg = w.msg(2, 0, &params);
    let sig = sign::sign(&msg, DOMAIN, &w.sk, Some(0), None).unwrap();
    w.open(&e, &w.relayer, sha(&[&msg]), sig.len() as u32, Some(0), true).0.unwrap();
    let rb = w.sigbuf(&w.relayer);
    w.write(&e, &w.relayer, &rb, &sig).0.unwrap();
    assert_err(e.run(&ix(&w.relayer, &thief_ta, 250_000)), E_MESSAGE_MISMATCH, "SPL: swap destination");
    let (r, cu) = e.run(&ix(&w.relayer, &dest, 250_000));
    r.unwrap();
    let amt = |k: &Pubkey| TokenAccount::unpack(&e.acc(k).data).unwrap().amount;
    assert_eq!(amt(&dest), 250_000);
    assert_eq!(amt(&vault_token), 750_000);
    println!("withdraw_spl (stateful BXMSS-6, {} B sig): {cu} CU", sig.len());
    // replay
    w.open(&e, &w.relayer, sha(&[&msg]), sig.len() as u32, None, false).0.unwrap();
    w.write(&e, &w.relayer, &rb, &sig).0.unwrap();
    assert_err(e.run(&ix(&w.relayer, &dest, 250_000)), E_MESSAGE_MISMATCH, "SPL replay");
    assert_eq!(amt(&dest), 250_000);
}
