//! On-chain instruction processing (sBPF only).
use crate::state::*;
use core::mem::MaybeUninit;
use pinocchio::{
    cpi::{invoke_signed, invoke_signed_with_bounds, Seed, Signer},
    error::ProgramError,
    instruction::{InstructionAccount, InstructionView},
    sysvars::{clock::Clock, rent::Rent, Sysvar},
    AccountView, Address, ProgramResult,
};
use shrincs_verify::{hash::sha256v, sf_budget, sf_leaf_counter, verify, SigKind};

/// Max accounts one instruction may receive (router routes included).
const MAX_ACCOUNTS: usize = 96;

pinocchio::program_entrypoint!(process, MAX_ACCOUNTS);
pinocchio::no_allocator!();
pinocchio::nostd_panic_handler!();

#[inline(always)]
fn e(code: u32) -> ProgramError {
    ProgramError::Custom(code)
}

macro_rules! req {
    ($c:expr, $code:expr) => {
        if !($c) {
            return Err(e($code));
        }
    };
}

// ---------- small account helpers ----------

#[inline(always)]
fn key(a: &AccountView) -> &[u8; 32] {
    a.address().as_array()
}

#[inline(always)]
fn data(a: &AccountView) -> &[u8] {
    unsafe { a.borrow_unchecked() }
}

#[inline(always)]
#[allow(clippy::mut_from_ref)]
fn data_mut(a: &AccountView) -> &mut [u8] {
    let mut c = *a;
    let len = c.data_len();
    unsafe { core::slice::from_raw_parts_mut(c.data_mut_ptr(), len) }
}

fn mv(from: &AccountView, to: &AccountView, amount: u64) -> ProgramResult {
    let (mut f, mut t) = (*from, *to);
    let fl = f.lamports().checked_sub(amount).ok_or(e(err::INSUFFICIENT_FUNDS))?;
    let tl = t.lamports().checked_add(amount).ok_or(e(err::MATH))?;
    f.set_lamports(fl);
    t.set_lamports(tl);
    Ok(())
}

fn signer(a: &AccountView) -> ProgramResult {
    req!(a.is_signer(), err::NOT_SIGNER);
    Ok(())
}

fn owned(a: &AccountView, program_id: &Address, disc: u8, min_len: usize) -> ProgramResult {
    req!(a.owned_by(program_id), err::BAD_ACCOUNT);
    let d = data(a);
    req!(d.len() >= min_len && d[0] == disc, err::BAD_ACCOUNT);
    Ok(())
}

fn rent_min(len: usize) -> Result<u64, ProgramError> {
    Rent::get()?.try_minimum_balance(len)
}

fn close(a: &AccountView, dest: &AccountView) -> ProgramResult {
    mv(a, dest, a.lamports())?;
    let mut c = *a;
    c.close()
}

fn sys_transfer(from: &AccountView, to: &AccountView, amount: u64, signers: &[Signer]) -> ProgramResult {
    let mut d = [0u8; 12];
    d[0] = 2;
    d[4..12].copy_from_slice(&amount.to_le_bytes());
    let metas = [InstructionAccount::writable_signer(from.address()), InstructionAccount::writable(to.address())];
    let sys = Address::new_from_array(SYSTEM_PROGRAM);
    invoke_signed(&InstructionView { program_id: &sys, data: &d, accounts: &metas }, &[from, to], signers)
}

/// Allocate `space` and assign `owner` to a (PDA-signed) system account.
fn sys_space_owner(target: &AccountView, space: usize, owner: &[u8; 32], signers: &[Signer]) -> ProgramResult {
    let sys = Address::new_from_array(SYSTEM_PROGRAM);
    let metas = [InstructionAccount::writable_signer(target.address())];
    let mut d = [0u8; 12];
    d[0] = 8;
    d[4..12].copy_from_slice(&(space as u64).to_le_bytes());
    invoke_signed(&InstructionView { program_id: &sys, data: &d, accounts: &metas }, &[target], signers)?;
    let mut d = [0u8; 36];
    d[0] = 1;
    d[4..36].copy_from_slice(owner);
    invoke_signed(&InstructionView { program_id: &sys, data: &d, accounts: &metas }, &[target], signers)
}

/// Create a PDA account owned by `owner`, funded by `payer`. Works even if someone
/// pre-funded the address (griefing): tops up, then allocate + assign.
fn create_pda(payer: &AccountView, target: &AccountView, space: usize, owner: &[u8; 32], seeds: &[Seed]) -> ProgramResult {
    create_pda_by(payer, &[], target, space, owner, seeds)
}

/// `create_pda` with a PDA payer (`payer_seeds` non-empty).
fn create_pda_by(payer: &AccountView, payer_seeds: &[Seed], target: &AccountView, space: usize, owner: &[u8; 32], seeds: &[Seed]) -> ProgramResult {
    let need = rent_min(space)?;
    let have = target.lamports();
    let both = [Signer::from(seeds), Signer::from(payer_seeds)];
    let signers = if payer_seeds.is_empty() { &both[..1] } else { &both[..] };
    if have == 0 {
        let mut d = [0u8; 52];
        d[4..12].copy_from_slice(&need.to_le_bytes());
        d[12..20].copy_from_slice(&(space as u64).to_le_bytes());
        d[20..52].copy_from_slice(owner);
        let metas = [
            InstructionAccount::writable_signer(payer.address()),
            InstructionAccount::writable_signer(target.address()),
        ];
        let sys = Address::new_from_array(SYSTEM_PROGRAM);
        let ix = InstructionView { program_id: &sys, data: &d, accounts: &metas };
        return invoke_signed(&ix, &[payer, target], signers);
    }
    if need > have {
        sys_transfer(payer, target, need - have, &signers[1..])?;
    }
    sys_space_owner(target, space, owner, &signers[..1])
}

fn pda<const N: usize>(seeds: &[&[u8]; N], program_id: &Address) -> Result<(Address, u8), ProgramError> {
    Ok(Address::find_program_address(seeds, program_id))
}

// ---------- dispatch ----------

pub fn process(program_id: &Address, accounts: &mut [AccountView], d: &[u8]) -> ProgramResult {
    let (&tag, rest) = d.split_first().ok_or(e(err::BAD_INSTRUCTION))?;
    let a: &[AccountView] = accounts;
    match tag {
        ix::INIT_CONFIG => init_config(program_id, a, rest),
        ix::SET_CONFIG => set_config(program_id, a, rest),
        ix::CREATE_VAULT => create_vault(program_id, a, rest),
        ix::OPEN_SIG_BUFFER => open_sig_buffer(program_id, a, rest),
        ix::WRITE_SIG_BUFFER => write_sig_buffer(program_id, a, rest),
        ix::CLOSE_SIG_BUFFER => close_sig_buffer(program_id, a),
        ix::WITHDRAW_SOL => withdraw_sol(program_id, a, rest),
        ix::WITHDRAW_SPL => withdraw_spl(program_id, a, rest),
        ix::CREATE_SESSION => create_session(program_id, a, rest),
        ix::UPDATE_SESSION => update_session(program_id, a, rest),
        ix::REVOKE_SESSION => revoke_session(program_id, a),
        ix::REVOKE_SESSION_GUARDIAN => revoke_session_guardian(program_id, a),
        ix::SESSION_SWAP => session_swap(program_id, a, rest),
        ix::LAUNCH_CREATE => launch_create(program_id, a, rest),
        ix::LAUNCH_TIGHTEN => launch_tighten(program_id, a, rest),
        ix::LAUNCH_CLAIM => launch_claim(program_id, a),
        ix::LAUNCH_ADMIN => launch_admin(program_id, a, rest),
        ix::BUYBACK_BURN => buyback_burn(program_id, a, rest),
        ix::MANDATE_CREATE => mandate_create(program_id, a, rest),
        ix::MANDATE_SETTLE => mandate_settle(program_id, a),
        ix::MANDATE_CLOSE => mandate_close(program_id, a),
        ix::MANDATE_SWEEP => mandate_sweep(program_id, a),
        ix::STEALTH_SET => stealth_set(program_id, a, rest),
        ix::STEALTH_FUND => stealth_fund(program_id, a, rest),
        ix::STEALTH_COLLECT => stealth_collect(program_id, a, rest),
        ix::STEALTH_WITHDRAW => stealth_withdraw(program_id, a, rest),
        ix::INHERIT_SET => inherit_set(program_id, a, rest),
        ix::INHERIT_CANCEL => inherit_cancel(program_id, a),
        ix::INHERIT_ALIVE => inherit_alive(program_id, a),
        ix::INHERIT_PING => inherit_ping(program_id, a),
        ix::INHERIT_CLAIM => inherit_claim(program_id, a, rest),
        _ => Err(e(err::BAD_INSTRUCTION)),
    }
}

fn accs<const N: usize>(a: &[AccountView]) -> Result<&[AccountView; N], ProgramError> {
    a.get(..N).and_then(|s| s.try_into().ok()).ok_or(ProgramError::NotEnoughAccountKeys)
}

// ---------- config ----------

/// [payer (s,w) = DEPLOYER, config (w), system] data: admin, treasury, relayer
fn init_config(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [payer, cfg, _sys] = accs::<3>(a)?;
    signer(payer)?;
    req!(*key(payer) == DEPLOYER, err::UNAUTHORIZED);
    req!(d.len() == 96, err::BAD_INSTRUCTION);
    let (addr, bump) = pda(&[SEED_CONFIG], pid)?;
    req!(addr == *cfg.address(), err::BAD_PDA);
    let b = [bump];
    create_pda(payer, cfg, config::LEN, pid.as_array(), &[Seed::from(SEED_CONFIG), Seed::from(&b)])?;
    let c = data_mut(cfg);
    c[0] = DISC_CONFIG;
    c[config::BUMP] = bump;
    c[config::ADMIN..config::ADMIN + 96].copy_from_slice(d);
    Ok(())
}

/// [admin (s), config (w)] data: field u8, value [32]
fn set_config(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [admin, cfg] = accs::<2>(a)?;
    signer(admin)?;
    owned(cfg, pid, DISC_CONFIG, config::LEN)?;
    req!(d.len() == 33, err::BAD_INSTRUCTION);
    let c = data_mut(cfg);
    req!(rd_32(c, config::ADMIN) == key(admin), err::UNAUTHORIZED);
    let v = &d[1..33];
    match d[0] {
        cfg_field::ADMIN => c[config::ADMIN..config::ADMIN + 32].copy_from_slice(v),
        cfg_field::TREASURY => c[config::TREASURY..config::TREASURY + 32].copy_from_slice(v),
        cfg_field::RELAYER => c[config::RELAYER..config::RELAYER + 32].copy_from_slice(v),
        cfg_field::PAUSED => c[config::PAUSED] = (v[0] != 0) as u8,
        _ => return Err(e(err::BAD_INSTRUCTION)),
    }
    Ok(())
}

fn not_paused(pid: &Address, cfg: &AccountView) -> ProgramResult {
    owned(cfg, pid, DISC_CONFIG, config::LEN)?;
    req!(data(cfg)[config::PAUSED] == 0, err::PAUSED);
    Ok(())
}

// ---------- vault ----------

/// [payer (s,w), vault (w), guardian, config, system] data: pubkey[48], shape, depth
fn create_vault(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [payer, vault, guardian, cfg, _sys] = accs::<5>(a)?;
    signer(payer)?;
    not_paused(pid, cfg)?;
    req!(d.len() == 50, err::BAD_INSTRUCTION);
    let pk: &[u8; 48] = d[..48].try_into().unwrap();
    let (shape, depth) = (d[48], d[49]);
    req!(depth > 0 && sf_budget(shape, depth) > 0, err::BAD_STRUCTURE);
    let id = vault_id(pk, key(guardian), shape, depth);
    let (addr, bump) = pda(&[SEED_VAULT, &id], pid)?;
    req!(addr == *vault.address(), err::BAD_PDA);
    let b = [bump];
    create_pda(payer, vault, vault::LEN, pid.as_array(), &[Seed::from(SEED_VAULT), Seed::from(&id), Seed::from(&b)])?;
    let v = data_mut(vault);
    v[0] = DISC_VAULT;
    v[vault::BUMP] = bump;
    v[vault::SCHEME] = SCHEME_SHRINCS_V0_2_0;
    v[vault::SF_SHAPE] = shape;
    v[vault::SF_DEPTH] = depth;
    v[vault::ID..vault::ID + 32].copy_from_slice(&id);
    v[vault::PUBKEY..vault::PUBKEY + 48].copy_from_slice(pk);
    v[vault::GUARDIAN..vault::GUARDIAN + 32].copy_from_slice(key(guardian));
    Ok(())
}

/// Sign CPIs as the vault PDA, or as a mandate / Stealth sub-wallet PDA (trading accounts).
fn with_vault_signer<R>(vault: &AccountView, f: impl FnOnce(&[Signer]) -> R) -> R {
    let v = data(vault);
    let b = [v[vault::BUMP]];
    if v[0] == DISC_STEALTH {
        let (vk, i) = (*rd_32(v, stealth::VAULT), [v[stealth::INDEX]]);
        let seeds = [Seed::from(SEED_STEALTH), Seed::from(&vk), Seed::from(&i), Seed::from(&b)];
        return f(&[Signer::from(&seeds)]);
    }
    if v[0] == DISC_MANDATE {
        let (vk, sk) = (*rd_32(v, session::VAULT), *rd_32(v, session::KEY));
        let seeds = [Seed::from(SEED_MANDATE), Seed::from(&vk), Seed::from(&sk), Seed::from(&b)];
        return f(&[Signer::from(&seeds)]);
    }
    let id: [u8; 32] = *rd_32(v, vault::ID);
    let seeds = [Seed::from(SEED_VAULT), Seed::from(&id), Seed::from(&b)];
    f(&[Signer::from(&seeds)])
}

// ---------- signature buffer ----------

/// [authority (s,w), vault (w), sigbuf (w), system, guardian (s, optional)]
/// data: msg_hash[32], sig_len u32, has_leaf u8, leaf u64
fn open_sig_buffer(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [authority, vault, buf, _sys] = accs::<4>(a)?;
    signer(authority)?;
    owned(vault, pid, DISC_VAULT, vault::LEN)?;
    req!(d.len() == 45, err::BAD_INSTRUCTION);
    let sig_len = u32::from_le_bytes(d[32..36].try_into().unwrap());
    req!(sig_len > 0 && sig_len <= MAX_SIG_LEN, err::BAD_SIG_LEN);
    let v = data_mut(vault);
    let reserved = if d[36] != 0 {
        let c = rd_u64(d, 37);
        let g = a.get(4).ok_or(e(err::GUARDIAN_REQUIRED))?;
        req!(g.is_signer() && key(g) == rd_32(v, vault::GUARDIAN), err::GUARDIAN_REQUIRED);
        req!(c >= rd_u64(v, vault::NEXT_LEAF), err::LEAF_USED);
        req!(c != NO_LEAF && c < sf_budget(v[vault::SF_SHAPE], v[vault::SF_DEPTH]), err::LEAF_OUT_OF_RANGE);
        v[vault::NEXT_LEAF..vault::NEXT_LEAF + 8].copy_from_slice(&(c + 1).to_le_bytes());
        c
    } else {
        NO_LEAF
    };
    let (addr, bump) = pda(&[SEED_SIGBUF, key(vault), key(authority)], pid)?;
    req!(addr == *buf.address(), err::BAD_PDA);
    let b = [bump];
    create_pda(
        authority,
        buf,
        sigbuf::HDR + sig_len as usize,
        pid.as_array(),
        &[Seed::from(SEED_SIGBUF), Seed::from(key(vault)), Seed::from(key(authority)), Seed::from(&b)],
    )?;
    let h = data_mut(buf);
    h[0] = DISC_SIGBUF;
    h[sigbuf::BUMP] = bump;
    h[sigbuf::SIG_LEN..sigbuf::SIG_LEN + 4].copy_from_slice(&sig_len.to_le_bytes());
    h[sigbuf::LEAF..sigbuf::LEAF + 8].copy_from_slice(&reserved.to_le_bytes());
    h[sigbuf::VAULT..sigbuf::VAULT + 32].copy_from_slice(key(vault));
    h[sigbuf::AUTHORITY..sigbuf::AUTHORITY + 32].copy_from_slice(key(authority));
    h[sigbuf::MSG_HASH..sigbuf::MSG_HASH + 32].copy_from_slice(&d[..32]);
    Ok(())
}

fn sig_len(h: &[u8]) -> usize {
    u32::from_le_bytes(h[sigbuf::SIG_LEN..sigbuf::SIG_LEN + 4].try_into().unwrap()) as usize
}

/// [authority (s), sigbuf (w)] data: offset u32, bytes
fn write_sig_buffer(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [authority, buf] = accs::<2>(a)?;
    signer(authority)?;
    owned(buf, pid, DISC_SIGBUF, sigbuf::HDR)?;
    req!(d.len() >= 4, err::BAD_INSTRUCTION);
    let h = data_mut(buf);
    req!(rd_32(h, sigbuf::AUTHORITY) == key(authority), err::BUFFER_MISMATCH);
    let off = u32::from_le_bytes(d[..4].try_into().unwrap()) as usize;
    let chunk = &d[4..];
    let end = off.checked_add(chunk.len()).ok_or(e(err::BAD_OFFSET))?;
    req!(end <= sig_len(h), err::BAD_OFFSET);
    h[sigbuf::HDR + off..sigbuf::HDR + end].copy_from_slice(chunk);
    Ok(())
}

/// [authority (s,w), sigbuf (w)]. A reserved leaf stays burned.
fn close_sig_buffer(pid: &Address, a: &[AccountView]) -> ProgramResult {
    let [authority, buf] = accs::<2>(a)?;
    signer(authority)?;
    owned(buf, pid, DISC_SIGBUF, sigbuf::HDR)?;
    req!(rd_32(data(buf), sigbuf::AUTHORITY) == key(authority), err::BUFFER_MISMATCH);
    close(buf, authority)
}

/// Verify the buffered SHRINCS signature for `action(params)` at the vault's current
/// nonce, enforce the stateful-leaf reservation, consume the nonce, close the buffer
/// (rent back to its authority).
fn authorize(
    pid: &Address,
    vault: &AccountView,
    buf: &AccountView,
    authority: &AccountView,
    act: u8,
    params: &[&[u8]],
) -> ProgramResult {
    owned(vault, pid, DISC_VAULT, vault::LEN)?;
    owned(buf, pid, DISC_SIGBUF, sigbuf::HDR)?;
    let v = data_mut(vault);
    req!(v[vault::SCHEME] == SCHEME_SHRINCS_V0_2_0, err::UNSUPPORTED_SCHEME);
    let nonce = rd_u64(v, vault::NONCE);
    let mut m = [0u8; MSG_HDR + MAX_PARAMS];
    let n = action_message(&mut m, pid.as_array(), key(vault), act, nonce, params).ok_or(e(err::BAD_INSTRUCTION))?;
    let msg = &m[..n];
    {
        let h = data(buf);
        req!(rd_32(h, sigbuf::VAULT) == key(vault), err::BUFFER_MISMATCH);
        req!(rd_32(h, sigbuf::AUTHORITY) == key(authority), err::BUFFER_MISMATCH);
        req!(sha256v(&[msg]) == *rd_32(h, sigbuf::MSG_HASH), err::MESSAGE_MISMATCH);
        let len = sig_len(h);
        req!(h.len() >= sigbuf::HDR + len, err::BAD_SIG_LEN);
        let sig = &h[sigbuf::HDR..sigbuf::HDR + len];
        let pk: &[u8; 48] = v[vault::PUBKEY..vault::PUBKEY + 48].try_into().unwrap();
        match verify(msg, sig, DOMAIN, pk) {
            Ok(SigKind::Stateless) => {}
            Ok(SigKind::Stateful { leaf_height, leaf_index }) => {
                let c = sf_leaf_counter(v[vault::SF_SHAPE], v[vault::SF_DEPTH], leaf_height, leaf_index)
                    .ok_or(e(err::LEAF_OUT_OF_RANGE))?;
                let reserved = rd_u64(h, sigbuf::LEAF);
                req!(reserved != NO_LEAF && c == reserved, err::LEAF_NOT_RESERVED);
            }
            Err(_) => return Err(e(err::BAD_SIGNATURE)),
        }
    }
    let next = nonce.checked_add(1).ok_or(e(err::MATH))?;
    v[vault::NONCE..vault::NONCE + 8].copy_from_slice(&next.to_le_bytes());
    close(buf, authority)
}

// ---------- withdrawals (SHRINCS only; never paused) ----------

/// [vault (w), sigbuf (w), authority (w), recipient (w)] data: amount u64
fn withdraw_sol(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [vault, buf, authority, recipient] = accs::<4>(a)?;
    req!(d.len() == 8, err::BAD_INSTRUCTION);
    authorize(pid, vault, buf, authority, action::WITHDRAW_SOL, &[key(recipient), d])?;
    let amount = rd_u64(d, 0);
    let left = vault.lamports().checked_sub(amount).ok_or(e(err::INSUFFICIENT_FUNDS))?;
    req!(left >= rent_min(vault::LEN)?, err::INSUFFICIENT_FUNDS);
    mv(vault, recipient, amount)
}

/// [vault (w), sigbuf (w), authority (w), vault_token (w), mint, destination (w), token_program,
/// launch (w; only for vaults that launched a coin: PDA ["launch", mint])]
/// data: amount u64
fn withdraw_spl(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [vault, buf, authority, from, mint, dest, tp] = accs::<7>(a)?;
    req!(d.len() == 8, err::BAD_INSTRUCTION);
    let tpk = *key(tp);
    req!(tpk == TOKEN_PROGRAM || tpk == TOKEN_2022_PROGRAM, err::BAD_TOKEN_PROGRAM);
    req!(mint.owned_by(tp.address()) && mint.data_len() >= 82, err::BAD_MINT);
    let decimals = data(mint)[44];
    authorize(pid, vault, buf, authority, action::WITHDRAW_SPL, &[key(mint), key(dest), d])?;
    if launched(vault) {
        launch_guard(pid, a.get(7).ok_or(ProgramError::NotEnoughAccountKeys)?, vault, mint, rd_u64(d, 0), true)?;
    }
    let mut x = [0u8; 10];
    x[0] = 12; // TransferChecked
    x[1..9].copy_from_slice(d);
    x[9] = decimals;
    let metas = [
        InstructionAccount::writable(from.address()),
        InstructionAccount::readonly(mint.address()),
        InstructionAccount::writable(dest.address()),
        InstructionAccount::readonly_signer(vault.address()),
    ];
    let ix = InstructionView { program_id: tp.address(), data: &x, accounts: &metas };
    with_vault_signer(vault, |s| invoke_signed(&ix, &[from, mint, dest, vault], s))
}

// ---------- session keys ----------

fn write_rules(s: &mut [u8], r: &[u8]) {
    s[session::RULES..session::RULES + rules::MAX_LEN].fill(0);
    s[session::RULES..session::RULES + r.len()].copy_from_slice(r);
}

/// [vault (w), sigbuf (w), authority (s,w), session (w), system] data: session_key[32], rules
fn create_session(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [vault, buf, authority, sess, _sys] = accs::<5>(a)?;
    signer(authority)?;
    req!(d.len() > 32, err::BAD_INSTRUCTION);
    let (sk, r) = d.split_at(32);
    check_rules(r).ok_or(e(err::BAD_RULES))?;
    // Create first: `authorize` refunds the buffer rent by direct lamport moves, and the
    // runtime requires those to be balanced across the accounts of any later CPI.
    owned(vault, pid, DISC_VAULT, vault::LEN)?;
    let (addr, bump) = pda(&[SEED_SESSION, key(vault), sk], pid)?;
    req!(addr == *sess.address(), err::BAD_PDA);
    let b = [bump];
    create_pda(
        authority,
        sess,
        session::LEN,
        pid.as_array(),
        &[Seed::from(SEED_SESSION), Seed::from(key(vault)), Seed::from(sk), Seed::from(&b)],
    )?;
    let s = data_mut(sess);
    s[0] = DISC_SESSION;
    s[session::BUMP] = bump;
    write_rules(s, r);
    s[session::VAULT..session::VAULT + 32].copy_from_slice(key(vault));
    s[session::KEY..session::KEY + 32].copy_from_slice(sk);
    s[session::RENT_PAYER..session::RENT_PAYER + 32].copy_from_slice(key(authority));
    authorize(pid, vault, buf, authority, action::CREATE_SESSION, &[d])
}

/// A session key's state. A mandate is its own session: it is only accepted as the session
/// of itself (the trading account of a `session_swap`), and only while open.
fn load_session<'a>(pid: &Address, vault: &AccountView, sess: &'a AccountView) -> Result<&'a mut [u8], ProgramError> {
    if sess.owned_by(pid) && data(sess).first() == Some(&DISC_MANDATE) {
        owned(sess, pid, DISC_MANDATE, mandate::LEN)?;
        req!(sess.address() == vault.address(), err::BAD_ACCOUNT);
        let s = data_mut(sess);
        req!(s[mandate::CLOSED] == 0, err::MANDATE_CLOSED);
        return Ok(s);
    }
    owned(sess, pid, DISC_SESSION, session::LEN)?;
    // A Stealth sub-wallet trades under the session keys (and limits) of its vault.
    let owner = match stealth_vault(pid, vault) {
        Some(v) => v,
        None => *key(vault),
    };
    let s = data_mut(sess);
    req!(*rd_32(s, session::VAULT) == owner, err::BAD_ACCOUNT);
    Ok(s)
}

/// The vault of a Stealth sub-wallet (None for anything else).
fn stealth_vault(pid: &Address, a: &AccountView) -> Option<[u8; 32]> {
    let d = data(a);
    if a.owned_by(pid) && d.len() == stealth::LEN && d[0] == DISC_STEALTH {
        Some(*rd_32(d, stealth::VAULT))
    } else {
        None
    }
}

/// [vault (w), sigbuf (w), authority (w), session (w)] data: rules
fn update_session(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [vault, buf, authority, sess] = accs::<4>(a)?;
    check_rules(d).ok_or(e(err::BAD_RULES))?;
    let s = load_session(pid, vault, sess)?;
    let sk = *rd_32(s, session::KEY);
    authorize(pid, vault, buf, authority, action::UPDATE_SESSION, &[&sk, d])?;
    write_rules(s, d);
    Ok(())
}

/// SHRINCS revoke. [vault (w), sigbuf (w), authority (w), session (w), rent_dest (w)]
fn revoke_session(pid: &Address, a: &[AccountView]) -> ProgramResult {
    let [vault, buf, authority, sess, dest] = accs::<5>(a)?;
    let s = load_session(pid, vault, sess)?;
    let sk = *rd_32(s, session::KEY);
    req!(rd_32(s, session::RENT_PAYER) == key(dest), err::BAD_ACCOUNT);
    authorize(pid, vault, buf, authority, action::REVOKE_SESSION, &[&sk])?;
    close(sess, dest)
}

/// Guardian (Privy wallet) revoke: only closes, never opens anything.
/// [guardian (s), vault, session (w), rent_dest (w)]
fn revoke_session_guardian(pid: &Address, a: &[AccountView]) -> ProgramResult {
    let [g, vault, sess, dest] = accs::<4>(a)?;
    signer(g)?;
    owned(vault, pid, DISC_VAULT, vault::LEN)?;
    req!(rd_32(data(vault), vault::GUARDIAN) == key(g), err::UNAUTHORIZED);
    let s = load_session(pid, vault, sess)?;
    req!(rd_32(s, session::RENT_PAYER) == key(dest), err::BAD_ACCOUNT);
    close(sess, dest)
}

// ---------- session swap ----------

/// Token account sanity: base layout, expected mint, owned by the vault, no delegate,
/// no close authority (so nothing outside this program can later pull from it).
fn check_token_acc(t: &AccountView, mint: &[u8; 32], vault: &[u8; 32]) -> Result<u64, ProgramError> {
    let o = t.owner();
    req!(*o.as_array() == TOKEN_PROGRAM || *o.as_array() == TOKEN_2022_PROGRAM, err::TOKEN_ACCOUNT_TAMPERED);
    let d = data(t);
    req!(d.len() >= token_acc::LEN, err::TOKEN_ACCOUNT_TAMPERED);
    req!(rd_32(d, token_acc::MINT) == mint, err::TOKEN_ACCOUNT_TAMPERED);
    req!(rd_32(d, token_acc::OWNER) == vault, err::TOKEN_ACCOUNT_TAMPERED);
    req!(d[token_acc::DELEGATE_TAG] == 0 && d[token_acc::CLOSE_AUTH_TAG] == 0, err::TOKEN_ACCOUNT_TAMPERED);
    req!(d[token_acc::STATE] == 1, err::TOKEN_ACCOUNT_TAMPERED);
    Ok(rd_u64(d, token_acc::AMOUNT))
}

fn token_cpi(tp: &AccountView, data: &[u8], metas: &[InstructionAccount], views: &[&AccountView], signers: &[Signer]) -> ProgramResult {
    let ix = InstructionView { program_id: tp.address(), data, accounts: metas };
    invoke_signed_with_bounds::<4, _>(&ix, views, signers)
}

/// Max accounts handed to the router (Jupiter routes use address lookup tables).
const MAX_ROUTE: usize = 64;

/// CPI `router` with `route` as its accounts; `pdas` (signed for by `sg`) become signers.
#[inline(never)]
fn route_cpi(router: &AccountView, route: &[AccountView], data: &[u8], pdas: &[&Address], sg: &[Signer]) -> ProgramResult {
    req!(route.len() <= MAX_ROUTE, err::BAD_INSTRUCTION);
    let mut metas = [const { MaybeUninit::<InstructionAccount>::uninit() }; MAX_ROUTE];
    for (m, x) in metas.iter_mut().zip(route) {
        let pda_signer = pdas.contains(&x.address());
        m.write(InstructionAccount::new(x.address(), x.is_writable(), x.is_signer() || pda_signer));
    }
    // SAFETY: the first route.len() entries were initialised above.
    let metas = unsafe { core::slice::from_raw_parts(metas.as_ptr() as *const InstructionAccount, route.len()) };
    let ix = InstructionView { program_id: router.address(), data, accounts: metas };
    route_invoke(&ix, route, sg)
}

/// Separate frame: the CPI account array alone is ~3.5 KB of stack.
#[inline(never)]
fn route_invoke(ix: &InstructionView, route: &[AccountView], sg: &[Signer]) -> ProgramResult {
    invoke_signed_with_bounds::<MAX_ROUTE, _>(ix, route, sg)
}

/// Amount of an SPL Token / Token-2022 account (any owner).
fn token_amount(t: &AccountView) -> Result<u64, ProgramError> {
    let o = t.owner();
    req!(*o.as_array() == TOKEN_PROGRAM || *o.as_array() == TOKEN_2022_PROGRAM, err::BAD_ROUTE);
    let d = data(t);
    req!(d.len() >= token_acc::LEN, err::BAD_ROUTE);
    Ok(rd_u64(d, token_acc::AMOUNT))
}

/// Direct routes: check the router instruction is a plain trade of `mint` against SOL on
/// the venue it names, and return that venue's pre-trade reserves `(sol, token)`.
/// pump itself enforces that the curve is `["bonding-curve", base_mint]` and that the pool
/// token accounts are the pool's; we pin base_mint, quote mint and the trader.
#[inline(never)]
fn direct_reserves(route: u8, sd: u8, ra: &[AccountView], d: &[u8], m: &[u8; 32], curve_user: &AccountView, amm_user: &AccountView) -> Result<(u64, u64), ProgramError> {
    req!(d.len() >= 8, err::BAD_ROUTE);
    let disc: &[u8] = &d[..8];
    if route == ROUTE_PUMP_FUN {
        let ok = if sd == side::BUY { disc == pump::BUY_V3 || disc == pump::BUY_EXACT_QUOTE_IN_V3 } else { disc == pump::SELL_V3 };
        req!(ok && ra.len() == pump::N_ACCOUNTS, err::BAD_ROUTE);
        req!(key(&ra[pump::A_BASE_MINT]) == m && *key(&ra[pump::A_QUOTE_MINT]) == WSOL_MINT, err::BAD_ROUTE);
        // SOL-paired curves pay native SOL from the signer: on buys that is a system-owned
        // PDA (session swaps: the temp PDA), on sells the curve credits the vault directly.
        req!(ra[pump::A_USER].address() == curve_user.address(), err::BAD_ROUTE);
        let c = &ra[pump::A_CURVE];
        req!(c.owned_by(&Address::new_from_array(PUMP_FUN)), err::BAD_ROUTE);
        let cd = data(c);
        req!(cd.len() >= pump::QUOTE_MINT + 32 && cd[..8] == pump::CURVE_DISC && cd[pump::COMPLETE] == 0, err::BAD_ROUTE);
        let q = rd_32(cd, pump::QUOTE_MINT);
        req!(*q == SYSTEM_PROGRAM || *q == WSOL_MINT, err::BAD_ROUTE);
        Ok((rd_u64(cd, pump::VIRTUAL_QUOTE), rd_u64(cd, pump::VIRTUAL_TOKEN)))
    } else {
        let ok = if sd == side::BUY {
            disc == amm::BUY_V2 || disc == amm::BUY_EXACT_QUOTE_IN_V2 || disc == amm::BUY || disc == amm::BUY_EXACT_QUOTE_IN
        } else {
            disc == amm::SELL_V2 || disc == amm::SELL
        };
        req!(ok && ra.len() >= amm::MIN_ACCOUNTS, err::BAD_ROUTE);
        req!(ra[amm::A_USER].address() == amm_user.address(), err::BAD_ROUTE);
        req!(key(&ra[amm::A_BASE_MINT]) == m && *key(&ra[amm::A_QUOTE_MINT]) == WSOL_MINT, err::BAD_ROUTE);
        let p = &ra[amm::A_POOL];
        req!(p.owned_by(&Address::new_from_array(PUMP_SWAP)), err::BAD_ROUTE);
        let pd = data(p);
        req!(pd.len() >= amm::POOL_QUOTE + 32 && pd[..8] == amm::POOL_DISC, err::BAD_ROUTE);
        req!(rd_32(pd, amm::BASE_MINT) == m && *rd_32(pd, amm::QUOTE_MINT) == WSOL_MINT, err::BAD_ROUTE);
        let (pb, pq) = (&ra[amm::A_POOL_BASE], &ra[amm::A_POOL_QUOTE]);
        req!(rd_32(pd, amm::POOL_BASE) == key(pb) && rd_32(pd, amm::POOL_QUOTE) == key(pq), err::BAD_ROUTE);
        let base = token_amount(pb)?;
        let vq = if pd.len() >= amm::VIRTUAL_QUOTE + 16 {
            i128::from_le_bytes(pd[amm::VIRTUAL_QUOTE..amm::VIRTUAL_QUOTE + 16].try_into().unwrap())
        } else {
            0
        };
        let quote = u64::try_from(token_amount(pq)? as i128 + vq).map_err(|_| e(err::BAD_ROUTE))?;
        Ok((quote, base))
    }
}

fn bps(x: u64, b: u16) -> u64 {
    ((x as u128 * b as u128) / 10_000) as u64
}

/// Session key + relayer gate shared by `session_swap` and `launch_create`: signers, pause,
/// key not expired, route allowed and pointing at its program, `spend` lamports within the
/// per-trade and daily limits (day rolled over). Returns the session data and today's spend.
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn session_gate<'a>(
    pid: &Address,
    sk: &AccountView,
    relayer: &AccountView,
    cfg: &AccountView,
    vault: &AccountView,
    sess: &'a AccountView,
    route: u8,
    router: &AccountView,
    spend: u64,
) -> Result<(&'a mut [u8], u64), ProgramError> {
    signer(sk)?;
    signer(relayer)?;
    not_paused(pid, cfg)?;
    req!(rd_32(data(cfg), config::RELAYER) == key(relayer), err::UNAUTHORIZED);
    let s = load_session(pid, vault, sess)?;
    req!(rd_32(s, session::KEY) == key(sk), err::UNAUTHORIZED);
    let r = &s[session::RULES..session::RULES + rules::MAX_LEN];
    let now = Clock::get()?.unix_timestamp;
    req!(now < rd_u64(r, rules::EXPIRES_AT) as i64, err::SESSION_EXPIRED);
    req!(r[rules::ROUTES] & route != 0, err::ROUTE_NOT_ALLOWED);
    req!(route_program(route) == Some(*key(router)), err::ROUTE_NOT_ALLOWED);
    let (per_trade, daily) = (rd_u64(r, rules::PER_TRADE), rd_u64(r, rules::DAILY));
    let day = (now / DAY) as u64;
    if rd_u64(s, session::DAY) != day {
        s[session::DAY..session::DAY + 8].copy_from_slice(&day.to_le_bytes());
        s[session::SPENT_TODAY..session::SPENT_TODAY + 8].fill(0);
    }
    let spent_today = rd_u64(s, session::SPENT_TODAY);
    req!(spend <= per_trade, err::PER_TRADE_LIMIT);
    req!(spent_today.checked_add(spend).ok_or(e(err::MATH))? <= daily, err::DAILY_LIMIT);
    Ok((s, spent_today))
}

/// Swap SOL <-> one token inside the vault, authorised by a session key.
///
/// Accounts: 0 session_key (s), 1 relayer (s,w), 2 config, 3 vault (w), 4 session (w),
/// 5 wsol_tmp (w, PDA ["wsol", vault]), 6 wsol_mint, 7 vault_token (w), 8 mint,
/// 9 treasury (w), 10 token_program (SPL Token), 11 system, 12 router, 13.. route accounts.
/// Vaults that launched a coin pass the mint's launch PDA at 13 (route accounts from 14).
/// Lend your bag: a mandate trades as accounts 3 and 4 both (it is the trading account and
/// its own session); it also tracks which mints it holds.
///
/// Data: side u8, route u8, fee_bps u16, amount_in u64, min_out u64, quote_out u64,
/// wsol_bump u8, router_ix_data...
fn session_swap(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [sk, relayer, cfg, vault, sess, wsol, wsol_mint, vtok, mint, treasury, tp, _sys, router] = accs::<13>(a)?;
    let is_mandate = data(vault).first() == Some(&DISC_MANDATE);
    if is_mandate {
        owned(vault, pid, DISC_MANDATE, mandate::LEN)?;
    } else if data(vault).first() == Some(&DISC_STEALTH) {
        owned(vault, pid, DISC_STEALTH, stealth::LEN)?;
    } else {
        owned(vault, pid, DISC_VAULT, vault::LEN)?;
    }
    let (la, route_accs) = if launched(vault) { (a.get(13), a.get(14..).unwrap_or(&[])) } else { (None, &a[13..]) };
    req!(!launched(vault) || la.is_some(), err::BAD_ACCOUNT);
    req!(d.len() >= 29, err::BAD_INSTRUCTION);
    let (sd, route) = (d[0], d[1]);
    let fee_bps = u16::from_le_bytes([d[2], d[3]]);
    let amount_in = rd_u64(d, 4);
    let min_out = rd_u64(d, 12);
    let quote_out = rd_u64(d, 20);
    let wsol_bump = d[28];
    let router_data = &d[29..];
    req!(sd == side::BUY || sd == side::SELL, err::BAD_INSTRUCTION);

    // --- who may trade, within which limits ---
    req!(rd_32(data(cfg), config::TREASURY) == key(treasury), err::BAD_ACCOUNT);
    let (s, spent_today) = session_gate(pid, sk, relayer, cfg, vault, sess, route, router, if sd == side::BUY { amount_in } else { 0 })?;
    let r = &s[session::RULES..session::RULES + rules::MAX_LEN];
    let m = key(mint);
    let mint_prog = vtok.owner();
    req!(*m != WSOL_MINT && mint.owned_by(&mint_prog), err::BAD_MINT);
    if r[rules::MODE] == rules::MODE_ALLOWLIST {
        let n = r[rules::N_MINTS] as usize;
        let mut ok = false;
        for i in 0..n {
            ok |= rd_32(r, rules::MINTS + 32 * i) == m;
        }
        req!(ok, err::TOKEN_NOT_ALLOWED);
    }
    req!(fee_bps <= MAX_FEE_BPS, err::FEE_TOO_HIGH);
    let slip = u16::from_le_bytes([r[rules::MAX_SLIPPAGE_BPS], r[rules::MAX_SLIPPAGE_BPS + 1]]);
    req!(min_out > 0 && min_out as u128 * 10_000 >= quote_out as u128 * (10_000 - slip as u128), err::SLIPPAGE);

    // --- accounts the router may touch ---
    let vk = *key(vault);
    // pump.fun curve buys spend native SOL from a system-owned signer: the temp PDA, which
    // then stays a plain system account instead of becoming a wSOL token account.
    let native = route == ROUTE_PUMP_FUN && sd == side::BUY;
    let curve_user = if sd == side::BUY { wsol } else { vault };
    let venue = if route == ROUTE_JUPITER { None } else { Some(direct_reserves(route, sd, route_accs, router_data, m, curve_user, vault)?) };
    req!(*key(tp) == TOKEN_PROGRAM && *key(wsol_mint) == WSOL_MINT, err::BAD_ACCOUNT);
    let t0 = check_token_acc(vtok, m, &vk)?;
    for x in route_accs {
        let o = x.owner();
        let is_tok = *o.as_array() == TOKEN_PROGRAM || *o.as_array() == TOKEN_2022_PROGRAM;
        if is_tok && x.data_len() >= token_acc::LEN && rd_32(data(x), token_acc::OWNER) == &vk {
            req!(x.address() == wsol.address() || x.address() == vtok.address(), err::FOREIGN_VAULT_ACCOUNT);
        }
        // Our own state accounts and the relayer (fee payer) are never handed to the router.
        req!(!x.owned_by(pid) || x.address() == vault.address(), err::FOREIGN_VAULT_ACCOUNT);
        req!(x.address() != relayer.address(), err::FOREIGN_VAULT_ACCOUNT);
    }

    // --- temp wSOL account ["wsol", vault], owned by the vault; rent fronted by the relayer ---
    // Order matters: the runtime requires direct lamport moves to be balanced across the
    // accounts of the next CPI. So the input SOL goes in while the PDA is still a plain
    // system account, a 0-lamport system transfer wsol->vault syncs both sides, and
    // InitializeAccount3 then sets the native amount = lamports - rent (no SyncNative).
    let vault_rent = rent_min(vault.data_len())?;
    let wsol_rent = rent_min(token_acc::LEN)?;
    let wb = [wsol_bump];
    let wseeds = [Seed::from(SEED_WSOL), Seed::from(&vk), Seed::from(&wb)];
    let wsg = [Signer::from(&wseeds)];
    let s0 = vault.lamports();
    if sd == side::BUY {
        mv(vault, wsol, amount_in)?;
        req!(vault.lamports() >= vault_rent, err::INSUFFICIENT_FUNDS);
        sys_transfer(wsol, vault, 0, &wsg)?;
    }
    if !native {
        sys_transfer(relayer, wsol, wsol_rent, &[])?;
        sys_space_owner(wsol, token_acc::LEN, &TOKEN_PROGRAM, &wsg)?;
        let mut x = [0u8; 33];
        x[0] = 18; // InitializeAccount3
        x[1..].copy_from_slice(&vk);
        let metas = [InstructionAccount::writable(wsol.address()), InstructionAccount::readonly(wsol_mint.address())];
        token_cpi(tp, &x, &metas, &[wsol, wsol_mint], &[])?;
    }

    // --- the swap: router runs with the vault (and, for native buys, the temp PDA) as signer ---
    with_vault_signer(vault, |vs| {
        if native {
            route_cpi(router, route_accs, router_data, &[vault.address(), wsol.address()], &[vs[0].clone(), Signer::from(&wseeds)])
        } else {
            route_cpi(router, route_accs, router_data, &[vault.address()], vs)
        }
    })?;

    // --- settle: everything comes back to the vault ---
    let t1 = check_token_acc(vtok, m, &vk)?;
    if native {
        // Unspent SOL back to the vault; the PDA ends empty (and is gone after the tx).
        sys_transfer(wsol, vault, wsol.lamports(), &wsg)?;
        req!(wsol.lamports() == 0 && wsol.owned_by(&Address::new_from_array(SYSTEM_PROGRAM)) && wsol.data_len() == 0, err::TOKEN_ACCOUNT_TAMPERED);
    } else {
        check_token_acc(wsol, &WSOL_MINT, &vk)?;
        // CloseAccount: wSOL balance + rent -> vault, then give the relayer its rent back.
        let metas = [
            InstructionAccount::writable(wsol.address()),
            InstructionAccount::writable(vault.address()),
            InstructionAccount::readonly_signer(vault.address()),
        ];
        with_vault_signer(vault, |sg| token_cpi(tp, &[9], &metas, &[wsol, vault, vault], sg))?;
        mv(vault, relayer, wsol_rent)?;
    }
    let s1 = vault.lamports();
    let (sol_moved, fee);
    if sd == side::BUY {
        let lost = s0.saturating_sub(s1);
        req!(lost <= amount_in, err::OVERSPENT);
        let got = t1.saturating_sub(t0);
        req!(got >= min_out, err::SLIPPAGE);
        if let Some((sr, tr)) = venue {
            req!(venue_price_ok(sd, sr, tr, lost, got, slip), err::SLIPPAGE);
        }
        sol_moved = lost;
        fee = bps(lost, fee_bps);
        let st = spent_today + lost;
        s[session::SPENT_TODAY..session::SPENT_TODAY + 8].copy_from_slice(&st.to_le_bytes());
    } else {
        let sold = t0.checked_sub(t1).ok_or(e(err::OVERSPENT))?;
        req!(sold <= amount_in, err::OVERSPENT);
        let out = s1.checked_sub(s0).ok_or(e(err::SLIPPAGE))?;
        req!(out >= min_out, err::SLIPPAGE);
        if let Some((sr, tr)) = venue {
            req!(venue_price_ok(sd, sr, tr, out, sold, slip), err::SLIPPAGE);
        }
        if let Some(la) = la {
            launch_guard(pid, la, vault, mint, sold, false)?;
        }
        sol_moved = out;
        fee = bps(out, fee_bps);
    }
    mv(vault, treasury, fee)?;
    req!(vault.lamports() >= vault_rent, err::INSUFFICIENT_FUNDS);
    let vol = rd_u64(s, session::VOLUME).saturating_add(sol_moved);
    s[session::VOLUME..session::VOLUME + 8].copy_from_slice(&vol.to_le_bytes());
    let tr = rd_u64(s, session::TRADES).saturating_add(1);
    s[session::TRADES..session::TRADES + 8].copy_from_slice(&tr.to_le_bytes());
    if is_mandate {
        track_position(s, m, sd, t1)?;
    }
    Ok(())
}

// ---------- Enshrinc Launch ----------
//
// A dev launches a pump.fun coin whose creator is their vault, so the dev wallet holds the
// coin from the first block and creator fees can only be collected through this program.
// The dev's rules (daily outflow limit as % of supply, optional withdrawal lock) live in the
// launch PDA, bind only the launching vault, and can only be tightened.

#[inline(always)]
fn launched(vault: &AccountView) -> bool {
    let v = data(vault);
    v[0] == DISC_VAULT && v[vault::LAUNCHES] != 0
}

fn rd_u16(d: &[u8], o: usize) -> u16 {
    u16::from_le_bytes([d[o], d[o + 1]])
}

/// Enforce the launch rules for `amount` of `mint` leaving `vault` (a sell or a withdrawal).
/// `la` must be the mint's launch PDA; if no launch exists for the mint, or it was launched
/// by another vault, nothing is restricted.
fn launch_guard(pid: &Address, la: &AccountView, vault: &AccountView, mint: &AccountView, amount: u64, withdraw: bool) -> ProgramResult {
    let mk = key(mint);
    if !la.owned_by(pid) {
        let (addr, _) = pda(&[SEED_LAUNCH, mk], pid)?;
        req!(addr == *la.address(), err::BAD_PDA);
        return Ok(());
    }
    // A DISC_LAUNCH account only ever exists at its mint's PDA (launch_create checks it).
    owned(la, pid, DISC_LAUNCH, launch::LEN)?;
    let l = data_mut(la);
    req!(rd_32(l, launch::MINT) == mk, err::BAD_PDA);
    if rd_32(l, launch::VAULT) != key(vault) {
        return Ok(());
    }
    req!(!withdraw || l[launch::NO_WITHDRAW] == 0, err::LAUNCH_LOCKED);
    let md = data(mint);
    req!(md.len() >= 82, err::BAD_MINT);
    let limit = launch_limit(rd_u64(md, 36), rd_u16(l, launch::SELL_BPS));
    let day = (Clock::get()?.unix_timestamp / DAY) as u64;
    if rd_u64(l, launch::DAY) != day {
        l[launch::DAY..launch::DAY + 8].copy_from_slice(&day.to_le_bytes());
        l[launch::OUT_TODAY..launch::OUT_TODAY + 8].fill(0);
    }
    let today = rd_u64(l, launch::OUT_TODAY).checked_add(amount).ok_or(e(err::MATH))?;
    req!(today <= limit, err::LAUNCH_LIMIT);
    l[launch::OUT_TODAY..launch::OUT_TODAY + 8].copy_from_slice(&today.to_le_bytes());
    let total = rd_u64(l, launch::OUT_TOTAL).saturating_add(amount);
    l[launch::OUT_TOTAL..launch::OUT_TOTAL + 8].copy_from_slice(&total.to_le_bytes());
    Ok(())
}

/// Launch a pump.fun coin (`create_v2`) with the vault as creator, authorised by a session
/// key like a buy: the vault pays the creation rent (at most `budget`, counted against the
/// key's per-trade and daily limits) through the temp PDA ["wsol", vault]. The dev's first
/// buy is a normal `session_swap` in the same transaction.
///
/// Accounts: 0 session_key (s), 1 relayer (s,w), 2 config, 3 vault (w), 4 session (w),
/// 5 payer (w, PDA ["wsol", vault]), 6 launch (w, PDA ["launch", mint]), 7 launch_cfg,
/// 8 system, 9 pump program, 10.. the 16 `create_v2` accounts (user = payer).
/// Data: payer_bump u8, budget u64, sell_bps u16, no_withdraw u8, create_v2 data.
fn launch_create(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [sk, relayer, cfg, vault, sess, payer, la, lcfg, _sys, pump_prog] = accs::<10>(a)?;
    let ra = &a[10..];
    req!(d.len() >= 12 + 8, err::BAD_INSTRUCTION);
    let (pbump, budget, sell_bps, no_wd) = (d[0], rd_u64(d, 1), rd_u16(d, 9), d[11]);
    let cd = &d[12..];
    req!(sell_bps <= 10_000 && no_wd <= 1, err::BAD_RULES);

    owned(vault, pid, DISC_VAULT, vault::LEN)?;
    owned(lcfg, pid, DISC_LAUNCH_CFG, launch_cfg::LEN)?;
    let (s, spent_today) = session_gate(pid, sk, relayer, cfg, vault, sess, ROUTE_PUMP_FUN, pump_prog, budget)?;
    let now = Clock::get()?.unix_timestamp;

    req!(cd[..8] == pump_create::DISC && ra.len() == pump_create::N_ACCOUNTS, err::LAUNCH_BAD_COIN);
    req!(ra[pump_create::A_USER].address() == payer.address(), err::LAUNCH_BAD_COIN);
    for x in ra {
        req!(!x.owned_by(pid) && x.address() != relayer.address() && x.address() != vault.address(), err::FOREIGN_VAULT_ACCOUNT);
    }

    let vk = *key(vault);
    let pb = [pbump];
    let pseeds = [Seed::from(SEED_WSOL), Seed::from(&vk), Seed::from(&pb)];
    let s0 = vault.lamports();
    // Same dance as session_swap: direct move into the still-system-owned PDA, then a
    // 0-lamport system transfer so the next CPI sees both sides balanced.
    mv(vault, payer, budget)?;
    req!(vault.lamports() >= rent_min(vault::LEN)?, err::INSUFFICIENT_FUNDS);
    sys_transfer(payer, vault, 0, &[Signer::from(&pseeds)])?;
    route_cpi(pump_prog, ra, cd, &[payer.address()], &[Signer::from(&pseeds)])?;

    // The coin pump just made: its curve (pump enforces ["bonding-curve", mint]) names the
    // vault as creator, so creator fees accrue to ["creator-vault", vault] in pump.
    let curve = &ra[pump_create::A_CURVE];
    req!(curve.owned_by(&Address::new_from_array(PUMP_FUN)), err::LAUNCH_BAD_COIN);
    let c = data(curve);
    req!(c.len() >= pump::QUOTE_MINT + 32 && c[..8] == pump::CURVE_DISC, err::LAUNCH_BAD_COIN);
    req!(rd_32(c, pump_create::CREATOR) == &vk && c[pump_create::MAYHEM] == 0 && c[pump::COMPLETE] == 0, err::LAUNCH_BAD_COIN);

    let mk = *key(&ra[pump_create::A_MINT]);
    let (addr, bump) = pda(&[SEED_LAUNCH, &mk], pid)?;
    req!(addr == *la.address(), err::BAD_PDA);
    let lb = [bump];
    create_pda_by(payer, &pseeds, la, launch::LEN, pid.as_array(), &[Seed::from(SEED_LAUNCH), Seed::from(&mk), Seed::from(&lb)])?;
    let l = data_mut(la);
    l[0] = DISC_LAUNCH;
    l[launch::BUMP] = bump;
    l[launch::NO_WITHDRAW] = no_wd;
    l[launch::SELL_BPS..launch::SELL_BPS + 2].copy_from_slice(&sell_bps.to_le_bytes());
    l[launch::VAULT..launch::VAULT + 32].copy_from_slice(&vk);
    l[launch::MINT..launch::MINT + 32].copy_from_slice(&mk);
    l[launch::CREATED_AT..launch::CREATED_AT + 8].copy_from_slice(&now.to_le_bytes());

    // Unspent budget back; the PDA ends empty.
    sys_transfer(payer, vault, payer.lamports(), &[Signer::from(&pseeds)])?;
    req!(payer.lamports() == 0 && payer.data_len() == 0, err::TOKEN_ACCOUNT_TAMPERED);
    let spent = s0.saturating_sub(vault.lamports());
    req!(spent <= budget, err::OVERSPENT);
    let st = spent_today + spent;
    s[session::SPENT_TODAY..session::SPENT_TODAY + 8].copy_from_slice(&st.to_le_bytes());

    // Mark the vault; it never pays a larger buyback share than the one live at its launches.
    let bps = rd_u16(data(lcfg), launch_cfg::BPS);
    let v = data_mut(vault);
    let cap = if v[vault::LAUNCHES] == 0 { bps } else { bps.min(rd_u16(v, vault::BUYBACK_CAP)) };
    v[vault::LAUNCHES] = 1;
    v[vault::BUYBACK_CAP..vault::BUYBACK_CAP + 2].copy_from_slice(&cap.to_le_bytes());
    Ok(())
}

/// Tighten a launch's rules (lower the daily limit, lock withdrawals). Never loosens.
/// The guardian may sign: it can only restrict. [guardian (s), vault, launch (w)]
/// data: sell_bps u16, no_withdraw u8
fn launch_tighten(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [g, vault, la] = accs::<3>(a)?;
    signer(g)?;
    owned(vault, pid, DISC_VAULT, vault::LEN)?;
    req!(rd_32(data(vault), vault::GUARDIAN) == key(g), err::UNAUTHORIZED);
    owned(la, pid, DISC_LAUNCH, launch::LEN)?;
    req!(d.len() == 3, err::BAD_INSTRUCTION);
    let l = data_mut(la);
    req!(rd_32(l, launch::VAULT) == key(vault), err::BAD_ACCOUNT);
    let (bps, lock) = (rd_u16(d, 0), d[2]);
    req!(lock <= 1, err::BAD_RULES);
    req!(bps <= rd_u16(l, launch::SELL_BPS) && lock >= l[launch::NO_WITHDRAW], err::LAUNCH_LOOSEN);
    l[launch::SELL_BPS..launch::SELL_BPS + 2].copy_from_slice(&bps.to_le_bytes());
    l[launch::NO_WITHDRAW] = lock;
    Ok(())
}

fn buyback_signer<R>(lcfg: &AccountView, f: impl FnOnce(&[Signer]) -> R) -> R {
    let b = [data(lcfg)[launch_cfg::BUYBACK_BUMP]];
    let seeds = [Seed::from(SEED_BUYBACK), Seed::from(&b)];
    f(&[Signer::from(&seeds)])
}

fn check_buyback(pid: &Address, lcfg: &AccountView, bb: &AccountView) -> ProgramResult {
    owned(lcfg, pid, DISC_LAUNCH_CFG, launch_cfg::LEN)?;
    let b = [data(lcfg)[launch_cfg::BUYBACK_BUMP]];
    let addr = Address::create_program_address(&[SEED_BUYBACK, &b], pid).map_err(|_| e(err::BAD_PDA))?;
    req!(addr == *bb.address(), err::BAD_PDA);
    Ok(())
}

/// Collect the vault's pump.fun creator fees into the vault (pump `collect_creator_fee`,
/// signed by the vault). The buyback share, min(live share, the vault's launch-time share),
/// goes to the buyback PDA. Anyone may call: the money only moves to fixed places.
/// [vault (w), launch_cfg, buyback (w), creator_vault (w), system, event_authority, pump]
fn launch_claim(pid: &Address, a: &[AccountView]) -> ProgramResult {
    let [vault, lcfg, bb, cv, sys, ea, pump_prog] = accs::<7>(a)?;
    owned(vault, pid, DISC_VAULT, vault::LEN)?;
    check_buyback(pid, lcfg, bb)?;
    req!(*key(pump_prog) == PUMP_FUN && *key(sys) == SYSTEM_PROGRAM, err::BAD_ROUTE);
    let v0 = vault.lamports();
    let metas = [
        InstructionAccount::writable_signer(vault.address()),
        InstructionAccount::writable(cv.address()),
        InstructionAccount::readonly(sys.address()),
        InstructionAccount::readonly(ea.address()),
        InstructionAccount::readonly(pump_prog.address()),
    ];
    let ix = InstructionView { program_id: pump_prog.address(), data: &pump_create::COLLECT_FEE, accounts: &metas };
    with_vault_signer(vault, |sg| invoke_signed(&ix, &[vault, cv, sys, ea, pump_prog], sg))?;
    let got = vault.lamports().checked_sub(v0).ok_or(e(err::OVERSPENT))?;
    let v = data(vault);
    let share = if launched(vault) { rd_u16(data(lcfg), launch_cfg::BPS).min(rd_u16(v, vault::BUYBACK_CAP)) } else { 0 };
    mv(vault, bb, bps(got, share))
}

/// Admin: create / update the launch config. [admin (s,w), config, launch_cfg (w), buyback (w), system]
/// data: buyback_bps u16, enshrinc_mint[32] (zero = unchanged; once set it can't change).
fn launch_admin(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [admin, cfg, lcfg, bb, _sys] = accs::<5>(a)?;
    signer(admin)?;
    owned(cfg, pid, DISC_CONFIG, config::LEN)?;
    req!(rd_32(data(cfg), config::ADMIN) == key(admin), err::UNAUTHORIZED);
    req!(d.len() == 34, err::BAD_INSTRUCTION);
    let bps_new = rd_u16(d, 0);
    req!(bps_new <= MAX_BUYBACK_BPS, err::BAD_RULES);
    if !lcfg.owned_by(pid) {
        let (addr, bump) = pda(&[SEED_LAUNCH_CFG], pid)?;
        req!(addr == *lcfg.address(), err::BAD_PDA);
        let b = [bump];
        create_pda(admin, lcfg, launch_cfg::LEN, pid.as_array(), &[Seed::from(SEED_LAUNCH_CFG), Seed::from(&b)])?;
        let (bba, bbb) = pda(&[SEED_BUYBACK], pid)?;
        req!(bba == *bb.address(), err::BAD_PDA);
        let c = data_mut(lcfg);
        c[0] = DISC_LAUNCH_CFG;
        c[launch_cfg::BUMP] = bump;
        c[launch_cfg::BUYBACK_BUMP] = bbb;
    }
    check_buyback(pid, lcfg, bb)?;
    // The buyback PDA is a plain system account; keep it rent-exempt so any share can land.
    let need = rent_min(0)?;
    if bb.lamports() < need {
        sys_transfer(admin, bb, need - bb.lamports(), &[])?;
    }
    let c = data_mut(lcfg);
    c[launch_cfg::BPS..launch_cfg::BPS + 2].copy_from_slice(&bps_new.to_le_bytes());
    let m = &d[2..34];
    if m != [0u8; 32] {
        let cur = rd_32(c, launch_cfg::MINT);
        req!(*cur == [0u8; 32] || cur == m, err::UNAUTHORIZED);
        c[launch_cfg::MINT..launch_cfg::MINT + 32].copy_from_slice(m);
    }
    Ok(())
}

/// Buy $ENSHRINC with buyback SOL on pump.fun (curve, native SOL) or PumpSwap (temp wSOL)
/// and burn every token the buyback account holds. Relayer only; the fill must be within
/// `BUYBACK_SLIP_BPS` of the venue's reserve price and at least `min_out`.
///
/// Accounts: 0 relayer (s,w), 1 config, 2 launch_cfg, 3 buyback (w), 4 bb_wsol (w, PDA
/// ["buyback_wsol"]), 5 wsol_mint, 6 bb_token (w, owner = buyback), 7 mint (w),
/// 8 mint token program, 9 SPL Token, 10 system, 11 router, 12.. route accounts.
/// Data: route u8, amount_in u64, min_out u64, wsol_bump u8, router data.
fn buyback_burn(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [relayer, cfg, lcfg, bb, bw, wsol_mint, bt, mint, mtp, tp, _sys, router] = accs::<12>(a)?;
    let ra = &a[12..];
    req!(d.len() >= 18, err::BAD_INSTRUCTION);
    let (route, amount_in, min_out, wbump) = (d[0], rd_u64(d, 1), rd_u64(d, 9), d[17]);
    let rdata = &d[18..];
    signer(relayer)?;
    owned(cfg, pid, DISC_CONFIG, config::LEN)?;
    req!(rd_32(data(cfg), config::RELAYER) == key(relayer), err::UNAUTHORIZED);
    check_buyback(pid, lcfg, bb)?;
    let m = key(mint);
    req!(rd_32(data(lcfg), launch_cfg::MINT) == m && *m != [0u8; 32], err::BAD_MINT);
    req!(route != ROUTE_JUPITER && route_program(route) == Some(*key(router)), err::ROUTE_NOT_ALLOWED);
    req!(*key(tp) == TOKEN_PROGRAM && *key(wsol_mint) == WSOL_MINT && mint.owned_by(mtp.address()), err::BAD_ACCOUNT);
    let bbk = *key(bb);
    let rent0 = rent_min(0)?;
    req!(amount_in > 0 && bb.lamports().saturating_sub(rent0) >= amount_in, err::INSUFFICIENT_FUNDS);
    for x in ra {
        req!(!x.owned_by(pid) && x.address() != relayer.address(), err::FOREIGN_VAULT_ACCOUNT);
    }
    let (sr, tr) = direct_reserves(route, side::BUY, ra, rdata, m, bb, bb)?;
    let t0 = check_token_acc(bt, m, &bbk)?;
    let s0 = bb.lamports();
    let wb = [wbump];
    let wseeds = [Seed::from(SEED_BUYBACK_WSOL), Seed::from(&wb)];
    let amm = route == ROUTE_PUMP_SWAP;
    if amm {
        // temp wSOL account owned by the buyback PDA, funded with the input + its rent
        let wrent = rent_min(token_acc::LEN)?;
        buyback_signer(lcfg, |sg| sys_transfer(bb, bw, amount_in + wrent, sg))?;
        sys_space_owner(bw, token_acc::LEN, &TOKEN_PROGRAM, &[Signer::from(&wseeds)])?;
        let mut x = [0u8; 33];
        x[0] = 18; // InitializeAccount3
        x[1..].copy_from_slice(&bbk);
        let metas = [InstructionAccount::writable(bw.address()), InstructionAccount::readonly(wsol_mint.address())];
        token_cpi(tp, &x, &metas, &[bw, wsol_mint], &[])?;
    }
    buyback_signer(lcfg, |sg| route_cpi(router, ra, rdata, &[bb.address()], sg))?;
    if amm {
        check_token_acc(bw, &WSOL_MINT, &bbk)?;
        let metas = [InstructionAccount::writable(bw.address()), InstructionAccount::writable(bb.address()), InstructionAccount::readonly_signer(bb.address())];
        buyback_signer(lcfg, |sg| token_cpi(tp, &[9], &metas, &[bw, bb, bb], sg))?;
    }
    let lost = s0.saturating_sub(bb.lamports());
    req!(lost <= amount_in && bb.lamports() >= rent0, err::OVERSPENT);
    let t1 = check_token_acc(bt, m, &bbk)?;
    let got = t1.saturating_sub(t0);
    req!(got >= min_out && venue_price_ok(side::BUY, sr, tr, lost, got, BUYBACK_SLIP_BPS), err::SLIPPAGE);
    // Burn everything the buyback holds.
    let mut x = [0u8; 9];
    x[0] = 8; // Burn
    x[1..].copy_from_slice(&t1.to_le_bytes());
    let metas = [InstructionAccount::writable(bt.address()), InstructionAccount::writable(mint.address()), InstructionAccount::readonly_signer(bb.address())];
    buyback_signer(lcfg, |sg| token_cpi(mtp, &x, &metas, &[bt, mint, bb], sg))
}

// ---------- Lend your bag ----------
//
// The owner funds a mandate (a separate PDA trading account) from the vault under terms
// signed with SHRINCS: trader key, payout address, amount, share of profit, session rules.
// The trader trades it through `session_swap`; nothing in it can leave except back to the
// vault and the trader's share, which is paid only when no position is open (realized
// profit) and only above the high-water mark.

fn mandate_pos_find(s: &[u8], m: &[u8; 32]) -> Option<usize> {
    (0..s[mandate::N_POS] as usize).find(|&i| rd_32(s, mandate::POS + 32 * i) == m)
}

fn mandate_pos_remove(s: &mut [u8], i: usize) {
    let n = s[mandate::N_POS] as usize - 1;
    let (at, last) = (mandate::POS + 32 * i, mandate::POS + 32 * n);
    s.copy_within(last..last + 32, at);
    s[last..last + 32].fill(0);
    s[mandate::N_POS] = n as u8;
}

/// Buy: the mint becomes an open position. Sell that empties the token account: closed.
fn track_position(s: &mut [u8], m: &[u8; 32], sd: u8, left: u64) -> ProgramResult {
    let at = mandate_pos_find(s, m);
    if sd == side::BUY && at.is_none() {
        let n = s[mandate::N_POS] as usize;
        req!(n < MAX_POSITIONS, err::MANDATE_FULL);
        s[mandate::POS + 32 * n..mandate::POS + 32 * n + 32].copy_from_slice(m);
        s[mandate::N_POS] = n as u8 + 1;
    } else if let (side::SELL, 0, Some(i)) = (sd, left, at) {
        mandate_pos_remove(s, i);
    }
    Ok(())
}

fn load_mandate<'a>(pid: &Address, md: &'a AccountView) -> Result<&'a mut [u8], ProgramError> {
    owned(md, pid, DISC_MANDATE, mandate::LEN)?;
    Ok(data_mut(md))
}

/// Pay the trader's share of realized profit above the high-water mark. `soft`: skip
/// (rather than fail) when the payout account can't take it, so closing never blocks.
fn mandate_pay(md: &AccountView, payout: &AccountView, soft: bool) -> ProgramResult {
    let s = data_mut(md);
    req!(rd_32(s, mandate::PAYOUT) == key(payout), err::BAD_ACCOUNT);
    req!(s[mandate::N_POS] == 0, err::MANDATE_OPEN);
    let equity = md.lamports().saturating_sub(rent_min(mandate::LEN)?);
    let pay = mandate_due(equity, rd_u64(s, mandate::HWM), rd_u16(s, mandate::SHARE_BPS));
    if pay == 0 {
        return Ok(());
    }
    if soft && (payout.executable() || payout.lamports().saturating_add(pay) < rent_min(payout.data_len())?) {
        return Ok(());
    }
    mv(md, payout, pay)?;
    s[mandate::HWM..mandate::HWM + 8].copy_from_slice(&(equity - pay).to_le_bytes());
    let paid = rd_u64(s, mandate::PAID).saturating_add(pay);
    s[mandate::PAID..mandate::PAID + 8].copy_from_slice(&paid.to_le_bytes());
    Ok(())
}

/// SHRINCS-signed. The vault funds the mandate with `amount` plus its rent (rent comes back
/// to the vault on close). [vault (w), sigbuf (w), authority (w), mandate (w), system]
/// data: trader_key[32], payout[32], amount u64, share_bps u16, rules
fn mandate_create(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [vault, buf, authority, md, _sys] = accs::<5>(a)?;
    req!(d.len() > mandate::P_RULES, err::BAD_INSTRUCTION);
    let sk = &d[..32];
    let amount = rd_u64(d, 64);
    let share = rd_u16(d, 72);
    let r = &d[mandate::P_RULES..];
    check_rules(r).ok_or(e(err::BAD_RULES))?;
    req!(amount > 0 && share <= MAX_SHARE_BPS, err::BAD_RULES);
    owned(vault, pid, DISC_VAULT, vault::LEN)?;
    let (addr, bump) = pda(&[SEED_MANDATE, key(vault), sk], pid)?;
    req!(addr == *md.address(), err::BAD_PDA);
    req!(&d[32..64] != key(md).as_slice() && &d[32..64] != key(vault).as_slice(), err::BAD_ACCOUNT);
    req!(md.data_len() == 0 && md.owned_by(&Address::new_from_array(SYSTEM_PROGRAM)), err::BAD_ACCOUNT);
    let b = [bump];
    let vk = *key(vault);
    let seeds = [Seed::from(SEED_MANDATE), Seed::from(&vk), Seed::from(sk), Seed::from(&b)];
    // Same dance as launch_create: direct move into the still-system-owned PDA, a 0-lamport
    // system transfer so the next CPI sees both sides balanced, then allocate + assign.
    mv(vault, md, rent_min(mandate::LEN)?.checked_add(amount).ok_or(e(err::MATH))?)?;
    req!(vault.lamports() >= rent_min(vault::LEN)?, err::INSUFFICIENT_FUNDS);
    sys_transfer(md, vault, 0, &[Signer::from(&seeds)])?;
    sys_space_owner(md, mandate::LEN, pid.as_array(), &[Signer::from(&seeds)])?;
    // Anything pre-sent to the address counts as deposit, so it is never paid out as profit.
    let deposit = md.lamports() - rent_min(mandate::LEN)?;
    let s = data_mut(md);
    s[0] = DISC_MANDATE;
    s[session::BUMP] = bump;
    write_rules(s, r);
    s[session::VAULT..session::VAULT + 32].copy_from_slice(key(vault));
    s[session::KEY..session::KEY + 32].copy_from_slice(sk);
    s[session::RENT_PAYER..session::RENT_PAYER + 32].copy_from_slice(&vk);
    s[mandate::PAYOUT..mandate::PAYOUT + 32].copy_from_slice(&d[32..64]);
    s[mandate::SHARE_BPS..mandate::SHARE_BPS + 2].copy_from_slice(&share.to_le_bytes());
    s[mandate::HWM..mandate::HWM + 8].copy_from_slice(&deposit.to_le_bytes());
    s[mandate::DEPOSIT..mandate::DEPOSIT + 8].copy_from_slice(&deposit.to_le_bytes());
    s[mandate::CREATED_AT..mandate::CREATED_AT + 8].copy_from_slice(&Clock::get()?.unix_timestamp.to_le_bytes());
    authorize(pid, vault, buf, authority, action::CREATE_MANDATE, &[d])
}

/// Pay the trader's due share. Anyone may call: the share only goes to the signed payout
/// address, and only when no position is open. [mandate (w), payout (w), config]
fn mandate_settle(pid: &Address, a: &[AccountView]) -> ProgramResult {
    let [md, payout, cfg] = accs::<3>(a)?;
    not_paused(pid, cfg)?;
    let s = load_mandate(pid, md)?;
    req!(s[mandate::CLOSED] == 0, err::MANDATE_CLOSED);
    mandate_pay(md, payout, false)
}

/// Close a mandate: the guardian at any time, anyone once it has expired. With no position
/// open the trader is paid their due share first; then all SOL goes back to the vault.
/// Open positions stay in the mandate's token accounts until `mandate_sweep` moves them to
/// the vault. Never paused. [signer, vault (w), mandate (w), payout (w)]
fn mandate_close(pid: &Address, a: &[AccountView]) -> ProgramResult {
    let [g, vault, md, payout] = accs::<4>(a)?;
    owned(vault, pid, DISC_VAULT, vault::LEN)?;
    let s = load_mandate(pid, md)?;
    req!(rd_32(s, session::VAULT) == key(vault), err::BAD_ACCOUNT);
    req!(s[mandate::CLOSED] == 0, err::MANDATE_CLOSED);
    let expired = Clock::get()?.unix_timestamp >= rd_u64(s, session::RULES + rules::EXPIRES_AT) as i64;
    req!(expired || (g.is_signer() && rd_32(data(vault), vault::GUARDIAN) == key(g)), err::UNAUTHORIZED);
    let flat = s[mandate::N_POS] == 0;
    if flat {
        mandate_pay(md, payout, true)?;
    }
    s[mandate::CLOSED] = 1;
    let back = md.lamports().saturating_sub(rent_min(mandate::LEN)?);
    mv(md, vault, back)?;
    if flat {
        close(md, vault)?;
    }
    Ok(())
}

/// After close: move one open position to the vault's token account and close the
/// mandate's (rent to the vault); the last sweep closes the mandate. Anyone may call:
/// everything only goes to the vault.
/// [mandate (w), vault (w), from (w, mandate token account), mint, to (w, vault token account),
/// token_program]
fn mandate_sweep(pid: &Address, a: &[AccountView]) -> ProgramResult {
    let [md, vault, from, mint, to, tp] = accs::<6>(a)?;
    let s = load_mandate(pid, md)?;
    req!(s[mandate::CLOSED] == 1, err::MANDATE_CLOSED);
    req!(rd_32(s, session::VAULT) == key(vault), err::BAD_ACCOUNT);
    let tpk = *key(tp);
    req!((tpk == TOKEN_PROGRAM || tpk == TOKEN_2022_PROGRAM) && mint.owned_by(tp.address()) && mint.data_len() >= 82, err::BAD_MINT);
    let m = *key(mint);
    let amount = check_token_acc(from, &m, key(md))?;
    check_token_acc(to, &m, key(vault))?;
    let mut x = [0u8; 10];
    x[0] = 12; // TransferChecked
    x[1..9].copy_from_slice(&amount.to_le_bytes());
    x[9] = data(mint)[44];
    let metas = [
        InstructionAccount::writable(from.address()),
        InstructionAccount::readonly(mint.address()),
        InstructionAccount::writable(to.address()),
        InstructionAccount::readonly_signer(md.address()),
    ];
    with_vault_signer(md, |sg| token_cpi(tp, &x, &metas, &[from, mint, to, md], sg))?;
    let metas = [InstructionAccount::writable(from.address()), InstructionAccount::writable(vault.address()), InstructionAccount::readonly_signer(md.address())];
    with_vault_signer(md, |sg| token_cpi(tp, &[9], &metas, &[from, vault, md], sg))?;
    if let Some(i) = mandate_pos_find(s, &m) {
        mandate_pos_remove(s, i);
    }
    if s[mandate::N_POS] == 0 {
        close(md, vault)?;
    }
    Ok(())
}

// ---------- Stealth ----------
//
// Sub-wallets ["stealth", vault, i] are trading accounts of the vault. The relayer spreads the
// vault's SOL over them (only while the owner has Stealth on) and gathers it back; session
// keys of the vault trade from them under the vault's rules. Nothing leaves a sub-wallet
// except back to its vault or by a SHRINCS signature of the vault's key; pause never blocks
// gathering or withdrawing.

/// Guardian switches Stealth on/off. [guardian (s), vault (w)] data: on u8
fn stealth_set(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [g, vault] = accs::<2>(a)?;
    signer(g)?;
    owned(vault, pid, DISC_VAULT, vault::LEN)?;
    req!(d.len() == 1 && d[0] <= 1, err::BAD_INSTRUCTION);
    let v = data_mut(vault);
    req!(rd_32(v, vault::GUARDIAN) == key(g), err::UNAUTHORIZED);
    v[vault::STEALTH] = d[0];
    Ok(())
}

/// The vault's sub-wallet `sub` (checked against its PDA when it doesn't exist yet).
fn load_sub(pid: &Address, vault: &AccountView, sub: &AccountView) -> ProgramResult {
    owned(sub, pid, DISC_STEALTH, stealth::LEN)?;
    req!(rd_32(data(sub), stealth::VAULT) == key(vault), err::BAD_ACCOUNT);
    Ok(())
}

/// Relayer moves `amount` of the vault's SOL into its sub-wallet `index` (created on first
/// use, rent from the vault). Only with Stealth on, not while paused.
/// [relayer (s), config, vault (w), sub (w), system] data: index u8, amount u64
fn stealth_fund(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [relayer, cfg, vault, sub, _sys] = accs::<5>(a)?;
    signer(relayer)?;
    not_paused(pid, cfg)?;
    req!(rd_32(data(cfg), config::RELAYER) == key(relayer), err::UNAUTHORIZED);
    owned(vault, pid, DISC_VAULT, vault::LEN)?;
    req!(data(vault)[vault::STEALTH] == 1, err::STEALTH_OFF);
    req!(d.len() == 9, err::BAD_INSTRUCTION);
    let (index, amount) = (d[0], rd_u64(d, 1));
    let vrent = rent_min(vault::LEN)?;
    if sub.owned_by(pid) {
        load_sub(pid, vault, sub)?;
        mv(vault, sub, amount)?;
    } else {
        let vk = *key(vault);
        let ib = [index];
        let (addr, bump) = pda(&[SEED_STEALTH, &vk, &ib], pid)?;
        req!(addr == *sub.address(), err::BAD_PDA);
        req!(sub.data_len() == 0 && sub.owned_by(&Address::new_from_array(SYSTEM_PROGRAM)), err::BAD_ACCOUNT);
        let b = [bump];
        let seeds = [Seed::from(SEED_STEALTH), Seed::from(&vk), Seed::from(&ib), Seed::from(&b)];
        // Same dance as mandate_create: direct move into the still-system-owned PDA, a
        // 0-lamport system transfer so the next CPI sees both sides balanced, then allocate + assign.
        let srent = rent_min(stealth::LEN)?;
        let top = srent.saturating_sub(sub.lamports());
        mv(vault, sub, amount.checked_add(top).ok_or(e(err::MATH))?)?;
        sys_transfer(sub, vault, 0, &[Signer::from(&seeds)])?;
        sys_space_owner(sub, stealth::LEN, pid.as_array(), &[Signer::from(&seeds)])?;
        let s = data_mut(sub);
        s[0] = DISC_STEALTH;
        s[stealth::BUMP] = bump;
        s[stealth::INDEX] = index;
        s[stealth::VAULT..stealth::VAULT + 32].copy_from_slice(&vk);
    }
    req!(vault.lamports() >= vrent, err::INSUFFICIENT_FUNDS);
    Ok(())
}

/// Gather a sub-wallet back into its vault: the vault's guardian or the relayer, never paused.
/// SOL: [signer (s), config, vault (w), sub (w)] data: close u8 (1 = all lamports, account closed).
/// Tokens: the same + [from (w, sub's token account), mint, to (w, vault's token account),
/// token_program]: moves the whole balance and closes `from` (rent to the vault). data: 0.
fn stealth_collect(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [g, cfg, vault, sub] = accs::<4>(a)?;
    signer(g)?;
    owned(vault, pid, DISC_VAULT, vault::LEN)?;
    load_sub(pid, vault, sub)?;
    owned(cfg, pid, DISC_CONFIG, config::LEN)?;
    let gk = key(g);
    req!(gk == rd_32(data(vault), vault::GUARDIAN) || gk == rd_32(data(cfg), config::RELAYER), err::UNAUTHORIZED);
    req!(d.len() == 1 && d[0] <= 1, err::BAD_INSTRUCTION);
    if a.len() == 4 {
        if d[0] == 1 {
            return close(sub, vault);
        }
        let back = sub.lamports().saturating_sub(rent_min(stealth::LEN)?);
        return mv(sub, vault, back);
    }
    let [from, mint, to, tp] = accs::<4>(&a[4..])?;
    let tpk = *key(tp);
    req!((tpk == TOKEN_PROGRAM || tpk == TOKEN_2022_PROGRAM) && mint.owned_by(tp.address()) && mint.data_len() >= 82, err::BAD_MINT);
    let m = *key(mint);
    let amount = check_token_acc(from, &m, key(sub))?;
    check_token_acc(to, &m, key(vault))?;
    let mut x = [0u8; 10];
    x[0] = 12; // TransferChecked
    x[1..9].copy_from_slice(&amount.to_le_bytes());
    x[9] = data(mint)[44];
    let metas = [
        InstructionAccount::writable(from.address()),
        InstructionAccount::readonly(mint.address()),
        InstructionAccount::writable(to.address()),
        InstructionAccount::readonly_signer(sub.address()),
    ];
    with_vault_signer(sub, |sg| token_cpi(tp, &x, &metas, &[from, mint, to, sub], sg))?;
    let metas = [InstructionAccount::writable(from.address()), InstructionAccount::writable(vault.address()), InstructionAccount::readonly_signer(sub.address())];
    with_vault_signer(sub, |sg| token_cpi(tp, &[9], &metas, &[from, vault, sub], sg))
}

/// SHRINCS withdrawal straight from a sub-wallet, signed by the vault's key. Never paused.
/// SOL: [vault (w), sigbuf (w), authority (w), sub (w), recipient (w)]
/// tokens: [vault (w), sigbuf (w), authority (w), sub (w), sub_token (w), mint, destination (w), token_program]
/// data: amount u64
fn stealth_withdraw(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [vault, buf, authority, sub, x4] = accs::<5>(a)?;
    req!(d.len() == 8, err::BAD_INSTRUCTION);
    owned(vault, pid, DISC_VAULT, vault::LEN)?;
    load_sub(pid, vault, sub)?;
    let amount = rd_u64(d, 0);
    if a.len() == 5 {
        authorize(pid, vault, buf, authority, action::STEALTH_WITHDRAW_SOL, &[key(sub), key(x4), d])?;
        let left = sub.lamports().checked_sub(amount).ok_or(e(err::INSUFFICIENT_FUNDS))?;
        req!(left >= rent_min(stealth::LEN)?, err::INSUFFICIENT_FUNDS);
        return mv(sub, x4, amount);
    }
    let [mint, dest, tp] = accs::<3>(&a[5..])?;
    let tpk = *key(tp);
    req!(tpk == TOKEN_PROGRAM || tpk == TOKEN_2022_PROGRAM, err::BAD_TOKEN_PROGRAM);
    req!(mint.owned_by(tp.address()) && mint.data_len() >= 82, err::BAD_MINT);
    authorize(pid, vault, buf, authority, action::STEALTH_WITHDRAW_SPL, &[key(sub), key(mint), key(dest), d])?;
    let mut x = [0u8; 10];
    x[0] = 12; // TransferChecked
    x[1..9].copy_from_slice(d);
    x[9] = data(mint)[44];
    let metas = [
        InstructionAccount::writable(x4.address()),
        InstructionAccount::readonly(mint.address()),
        InstructionAccount::writable(dest.address()),
        InstructionAccount::readonly_signer(sub.address()),
    ];
    let ix = InstructionView { program_id: tp.address(), data: &x, accounts: &metas };
    with_vault_signer(sub, |sg| invoke_signed(&ix, &[x4, mint, dest, sub], sg))
}

// ---------- Inheritance (dead man's switch) ----------
//
// The owner signs a plan with SHRINCS: heir, inactivity window (30-365 days), assets. Every
// SHRINCS action moves the vault's nonce; the plan remembers the nonce it last saw and when.
// Once the window has passed with no new nonce, anyone may move the planned assets of the
// vault (and of its Stealth sub-wallets) to the heir. Only SHRINCS can set, change, cancel
// or prolong the plan: session keys and the guardian can't. Nothing here reads `Config`, so
// pause never blocks a claim.

/// The vault's plan (must belong to `vault`).
fn load_plan<'a>(pid: &Address, vault: &AccountView, plan: &'a AccountView) -> Result<&'a mut [u8], ProgramError> {
    owned(plan, pid, DISC_INHERIT, inherit::LEN)?;
    let p = data_mut(plan);
    req!(rd_32(p, inherit::VAULT) == key(vault), err::BAD_ACCOUNT);
    Ok(p)
}

/// The owner was active: remember the vault's current nonce and now.
fn plan_touch(p: &mut [u8], vault: &AccountView) -> ProgramResult {
    let nonce = rd_u64(data(vault), vault::NONCE);
    p[inherit::SEEN_NONCE..inherit::SEEN_NONCE + 8].copy_from_slice(&nonce.to_le_bytes());
    p[inherit::LAST_ACTIVE..inherit::LAST_ACTIVE + 8].copy_from_slice(&Clock::get()?.unix_timestamp.to_le_bytes());
    Ok(())
}

/// A SHRINCS action happened since the plan last looked (and the plan isn't executing yet):
/// restart the window from now. Returns whether it did.
fn plan_refresh(p: &mut [u8], vault: &AccountView) -> Result<bool, ProgramError> {
    if p[inherit::EXECUTING] != 0 || rd_u64(p, inherit::SEEN_NONCE) == rd_u64(data(vault), vault::NONCE) {
        return Ok(false);
    }
    plan_touch(p, vault)?;
    Ok(true)
}

/// SHRINCS-signed: create or replace the vault's plan (not once claims started). The plan's
/// rent comes from the vault and goes back to it on cancel.
/// [vault (w), sigbuf (w), authority (w), plan (w), system] data: plan blob (see `inherit`)
fn inherit_set(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [vault, buf, authority, plan, _sys] = accs::<5>(a)?;
    check_inherit_plan(d).ok_or(e(err::BAD_RULES))?;
    owned(vault, pid, DISC_VAULT, vault::LEN)?;
    let vk = *key(vault);
    req!(d[..32] != vk && &d[..32] != key(plan).as_slice(), err::BAD_ACCOUNT);
    if plan.owned_by(pid) {
        let p = load_plan(pid, vault, plan)?;
        req!(p[inherit::EXECUTING] == 0, err::INHERIT_EXECUTING);
    } else {
        let (addr, bump) = pda(&[SEED_INHERIT, &vk], pid)?;
        req!(addr == *plan.address(), err::BAD_PDA);
        req!(plan.data_len() == 0 && plan.owned_by(&Address::new_from_array(SYSTEM_PROGRAM)), err::BAD_ACCOUNT);
        let b = [bump];
        let seeds = [Seed::from(SEED_INHERIT), Seed::from(&vk), Seed::from(&b)];
        // Same dance as mandate_create: direct move into the still-system-owned PDA, a
        // 0-lamport system transfer so the next CPI sees both sides balanced, then allocate + assign.
        let top = rent_min(inherit::LEN)?.saturating_sub(plan.lamports());
        mv(vault, plan, top)?;
        req!(vault.lamports() >= rent_min(vault::LEN)?, err::INSUFFICIENT_FUNDS);
        sys_transfer(plan, vault, 0, &[Signer::from(&seeds)])?;
        sys_space_owner(plan, inherit::LEN, pid.as_array(), &[Signer::from(&seeds)])?;
        let p = data_mut(plan);
        p[0] = DISC_INHERIT;
        p[inherit::BUMP] = bump;
        p[inherit::VAULT..inherit::VAULT + 32].copy_from_slice(&vk);
        p[inherit::CREATED_AT..inherit::CREATED_AT + 8].copy_from_slice(&Clock::get()?.unix_timestamp.to_le_bytes());
    }
    authorize(pid, vault, buf, authority, action::INHERIT_SET, &[d])?;
    let p = data_mut(plan);
    p[inherit::MODE] = d[inherit::P_MODE];
    p[inherit::N] = d[inherit::P_N];
    p[inherit::DAYS..inherit::DAYS + 2].copy_from_slice(&d[inherit::P_DAYS..inherit::P_DAYS + 2]);
    p[inherit::HEIR..inherit::HEIR + 32].copy_from_slice(&d[..32]);
    p[inherit::ASSETS..inherit::LEN].fill(0);
    p[inherit::ASSETS..inherit::ASSETS + d.len() - inherit::P_ASSETS].copy_from_slice(&d[inherit::P_ASSETS..]);
    plan_touch(p, vault)
}

/// SHRINCS-signed: delete the plan (rent back to the vault). Not once claims started.
/// [vault (w), sigbuf (w), authority (w), plan (w)]
fn inherit_cancel(pid: &Address, a: &[AccountView]) -> ProgramResult {
    let [vault, buf, authority, plan] = accs::<4>(a)?;
    let p = load_plan(pid, vault, plan)?;
    req!(p[inherit::EXECUTING] == 0, err::INHERIT_EXECUTING);
    authorize(pid, vault, buf, authority, action::INHERIT_CANCEL, &[])?;
    close(plan, vault)
}

/// SHRINCS-signed "I'm alive": restart the window now. [vault (w), sigbuf (w), authority (w), plan (w)]
fn inherit_alive(pid: &Address, a: &[AccountView]) -> ProgramResult {
    let [vault, buf, authority, plan] = accs::<4>(a)?;
    let p = load_plan(pid, vault, plan)?;
    req!(p[inherit::EXECUTING] == 0, err::INHERIT_EXECUTING);
    authorize(pid, vault, buf, authority, action::INHERIT_ALIVE, &[])?;
    plan_touch(p, vault)
}

/// Anyone: record SHRINCS activity the plan hasn't seen yet (restarts the window from now).
/// [vault, plan (w)]
fn inherit_ping(pid: &Address, a: &[AccountView]) -> ProgramResult {
    let [vault, plan] = accs::<2>(a)?;
    owned(vault, pid, DISC_VAULT, vault::LEN)?;
    let p = load_plan(pid, vault, plan)?;
    plan_refresh(p, vault)?;
    Ok(())
}

/// Anyone, after the window: move one planned asset of the vault or of one of its Stealth
/// sub-wallets (`source`) to the heir. If the owner signed anything since the plan last
/// looked, this only restarts the window (and succeeds without paying out). Never paused.
/// SOL: [vault (w), plan (w), source (w), heir (w)] data: 0. Everything above rent moves.
/// Token: [vault (w), plan (w), source (w), dest (w, heir's token account), from (w, source's
/// token account), mint, token_program, launch (w; only for vaults that launched a coin)]
/// data: 1. The whole balance moves; Enshrinc Launch rules still apply.
fn inherit_claim(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [vault, plan, source, dest] = accs::<4>(a)?;
    req!(d.len() == 1 && d[0] <= inherit::CLAIM_TOKEN, err::BAD_INSTRUCTION);
    owned(vault, pid, DISC_VAULT, vault::LEN)?;
    let p = load_plan(pid, vault, plan)?;
    if plan_refresh(p, vault)? {
        return Ok(());
    }
    let now = Clock::get()?.unix_timestamp;
    req!(now >= inherit_due_at(rd_u64(p, inherit::LAST_ACTIVE) as i64, rd_u16(p, inherit::DAYS)), err::INHERIT_NOT_DUE);
    p[inherit::EXECUTING] = 1;
    if source.address() != vault.address() {
        load_sub(pid, vault, source)?;
    }
    let heir = *rd_32(p, inherit::HEIR);
    let allowed = |m: &[u8; 32]| p[inherit::MODE] == inherit::MODE_ALL || (0..p[inherit::N] as usize).any(|i| rd_32(p, inherit::ASSETS + 32 * i) == m);
    if d[0] == inherit::CLAIM_SOL {
        req!(allowed(&WSOL_MINT), err::INHERIT_ASSET);
        req!(*key(dest) == heir, err::BAD_ACCOUNT);
        let amount = source.lamports().saturating_sub(rent_min(source.data_len())?);
        return mv(source, dest, amount);
    }
    let [from, mint, tp] = accs::<3>(&a[4..])?;
    let tpk = *key(tp);
    req!((tpk == TOKEN_PROGRAM || tpk == TOKEN_2022_PROGRAM) && mint.owned_by(tp.address()) && mint.data_len() >= 82, err::BAD_MINT);
    let m = *key(mint);
    req!(allowed(&m), err::INHERIT_ASSET);
    let amount = check_token_acc(from, &m, key(source))?;
    {
        let t = data(dest);
        req!(dest.owned_by(tp.address()) && t.len() >= token_acc::LEN && *rd_32(t, token_acc::MINT) == m && *rd_32(t, token_acc::OWNER) == heir, err::BAD_ACCOUNT);
    }
    if launched(vault) {
        launch_guard(pid, a.get(7).ok_or(ProgramError::NotEnoughAccountKeys)?, vault, mint, amount, true)?;
    }
    if amount == 0 {
        return Ok(());
    }
    let mut x = [0u8; 10];
    x[0] = 12; // TransferChecked
    x[1..9].copy_from_slice(&amount.to_le_bytes());
    x[9] = data(mint)[44];
    let metas = [
        InstructionAccount::writable(from.address()),
        InstructionAccount::readonly(mint.address()),
        InstructionAccount::writable(dest.address()),
        InstructionAccount::readonly_signer(source.address()),
    ];
    with_vault_signer(source, |sg| token_cpi(tp, &x, &metas, &[from, mint, dest, source], sg))
}
