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
    let need = rent_min(space)?;
    let have = target.lamports();
    let signers = [Signer::from(seeds)];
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
        return invoke_signed(&ix, &[payer, target], &signers);
    }
    if need > have {
        sys_transfer(payer, target, need - have, &[])?;
    }
    sys_space_owner(target, space, owner, &signers)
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

/// Sign CPIs as the vault PDA.
fn with_vault_signer<R>(vault: &AccountView, f: impl FnOnce(&[Signer]) -> R) -> R {
    let v = data(vault);
    let id: [u8; 32] = *rd_32(v, vault::ID);
    let b = [v[vault::BUMP]];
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

/// [vault (w), sigbuf (w), authority (w), vault_token (w), mint, destination (w), token_program]
/// data: amount u64
fn withdraw_spl(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [vault, buf, authority, from, mint, dest, tp] = accs::<7>(a)?;
    req!(d.len() == 8, err::BAD_INSTRUCTION);
    let tpk = *key(tp);
    req!(tpk == TOKEN_PROGRAM || tpk == TOKEN_2022_PROGRAM, err::BAD_TOKEN_PROGRAM);
    req!(mint.owned_by(tp.address()) && mint.data_len() >= 82, err::BAD_MINT);
    let decimals = data(mint)[44];
    authorize(pid, vault, buf, authority, action::WITHDRAW_SPL, &[key(mint), key(dest), d])?;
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

fn load_session<'a>(pid: &Address, vault: &AccountView, sess: &'a AccountView) -> Result<&'a mut [u8], ProgramError> {
    owned(sess, pid, DISC_SESSION, session::LEN)?;
    let s = data_mut(sess);
    req!(rd_32(s, session::VAULT) == key(vault), err::BAD_ACCOUNT);
    Ok(s)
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

#[inline(never)]
fn route_cpi(router: &AccountView, vault: &AccountView, route: &[AccountView], data: &[u8], payer: Option<(&AccountView, &[Seed])>) -> ProgramResult {
    req!(route.len() <= MAX_ROUTE, err::BAD_INSTRUCTION);
    let mut metas = [const { MaybeUninit::<InstructionAccount>::uninit() }; MAX_ROUTE];
    for (m, x) in metas.iter_mut().zip(route) {
        let pda_signer = x.address() == vault.address() || payer.is_some_and(|(p, _)| x.address() == p.address());
        m.write(InstructionAccount::new(x.address(), x.is_writable(), x.is_signer() || pda_signer));
    }
    // SAFETY: the first route.len() entries were initialised above.
    let metas = unsafe { core::slice::from_raw_parts(metas.as_ptr() as *const InstructionAccount, route.len()) };
    let ix = InstructionView { program_id: router.address(), data, accounts: metas };
    with_vault_signer(vault, |sg| match payer {
        Some((_, seeds)) => route_invoke(&ix, route, &[sg[0].clone(), Signer::from(seeds)]),
        None => route_invoke(&ix, route, sg),
    })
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
fn direct_reserves(route: u8, sd: u8, ra: &[AccountView], d: &[u8], m: &[u8; 32], vault: &AccountView, wsol: &AccountView) -> Result<(u64, u64), ProgramError> {
    req!(d.len() >= 8, err::BAD_ROUTE);
    let disc: &[u8] = &d[..8];
    if route == ROUTE_PUMP_FUN {
        let ok = if sd == side::BUY { disc == pump::BUY_V3 || disc == pump::BUY_EXACT_QUOTE_IN_V3 } else { disc == pump::SELL_V3 };
        req!(ok && ra.len() == pump::N_ACCOUNTS, err::BAD_ROUTE);
        req!(key(&ra[pump::A_BASE_MINT]) == m && *key(&ra[pump::A_QUOTE_MINT]) == WSOL_MINT, err::BAD_ROUTE);
        // SOL-paired curves pay native SOL from the signer: on buys that is the temp PDA
        // (still a plain system account), on sells the curve credits the vault directly.
        let user = if sd == side::BUY { wsol } else { vault };
        req!(ra[pump::A_USER].address() == user.address(), err::BAD_ROUTE);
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
        req!(ra[amm::A_USER].address() == vault.address(), err::BAD_ROUTE);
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

/// Swap SOL <-> one token inside the vault, authorised by a session key.
///
/// Accounts: 0 session_key (s), 1 relayer (s,w), 2 config, 3 vault (w), 4 session (w),
/// 5 wsol_tmp (w, PDA ["wsol", vault]), 6 wsol_mint, 7 vault_token (w), 8 mint,
/// 9 treasury (w), 10 token_program (SPL Token), 11 system, 12 router, 13.. route accounts.
///
/// Data: side u8, route u8, fee_bps u16, amount_in u64, min_out u64, quote_out u64,
/// wsol_bump u8, router_ix_data...
fn session_swap(pid: &Address, a: &[AccountView], d: &[u8]) -> ProgramResult {
    let [sk, relayer, cfg, vault, sess, wsol, wsol_mint, vtok, mint, treasury, tp, _sys, router] = accs::<13>(a)?;
    let route_accs = &a[13..];
    req!(d.len() >= 29, err::BAD_INSTRUCTION);
    let (sd, route) = (d[0], d[1]);
    let fee_bps = u16::from_le_bytes([d[2], d[3]]);
    let amount_in = rd_u64(d, 4);
    let min_out = rd_u64(d, 12);
    let quote_out = rd_u64(d, 20);
    let wsol_bump = d[28];
    let router_data = &d[29..];
    req!(sd == side::BUY || sd == side::SELL, err::BAD_INSTRUCTION);

    // --- who may trade ---
    signer(sk)?;
    signer(relayer)?;
    not_paused(pid, cfg)?;
    let c = data(cfg);
    req!(rd_32(c, config::RELAYER) == key(relayer), err::UNAUTHORIZED);
    req!(rd_32(c, config::TREASURY) == key(treasury), err::BAD_ACCOUNT);
    owned(vault, pid, DISC_VAULT, vault::LEN)?;
    let s = load_session(pid, vault, sess)?;
    req!(rd_32(s, session::KEY) == key(sk), err::UNAUTHORIZED);
    let r = &s[session::RULES..session::RULES + rules::MAX_LEN];

    // --- rules ---
    let now = Clock::get()?.unix_timestamp;
    req!(now < rd_u64(r, rules::EXPIRES_AT) as i64, err::SESSION_EXPIRED);
    req!(r[rules::ROUTES] & route != 0, err::ROUTE_NOT_ALLOWED);
    req!(route_program(route) == Some(*key(router)), err::ROUTE_NOT_ALLOWED);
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
    let per_trade = rd_u64(r, rules::PER_TRADE);
    let daily = rd_u64(r, rules::DAILY);
    let day = (now / DAY) as u64;
    if rd_u64(s, session::DAY) != day {
        s[session::DAY..session::DAY + 8].copy_from_slice(&day.to_le_bytes());
        s[session::SPENT_TODAY..session::SPENT_TODAY + 8].fill(0);
    }
    let spent_today = rd_u64(s, session::SPENT_TODAY);
    if sd == side::BUY {
        req!(amount_in <= per_trade, err::PER_TRADE_LIMIT);
        req!(spent_today.checked_add(amount_in).ok_or(e(err::MATH))? <= daily, err::DAILY_LIMIT);
    }

    // --- accounts the router may touch ---
    let vk = *key(vault);
    // pump.fun curve buys spend native SOL from a system-owned signer: the temp PDA, which
    // then stays a plain system account instead of becoming a wSOL token account.
    let native = route == ROUTE_PUMP_FUN && sd == side::BUY;
    let venue = if route == ROUTE_JUPITER { None } else { Some(direct_reserves(route, sd, route_accs, router_data, m, vault, wsol)?) };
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
    let vault_rent = rent_min(vault::LEN)?;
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
    route_cpi(router, vault, route_accs, router_data, if native { Some((wsol, &wseeds[..])) } else { None })?;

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
        sol_moved = out;
        fee = bps(out, fee_bps);
    }
    mv(vault, treasury, fee)?;
    req!(vault.lamports() >= vault_rent, err::INSUFFICIENT_FUNDS);
    let vol = rd_u64(s, session::VOLUME).saturating_add(sol_moved);
    s[session::VOLUME..session::VOLUME + 8].copy_from_slice(&vol.to_le_bytes());
    let tr = rd_u64(s, session::TRADES).saturating_add(1);
    s[session::TRADES..session::TRADES + 8].copy_from_slice(&tr.to_le_bytes());
    Ok(())
}
