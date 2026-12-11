//! Test-only stand-in for a swap router. Data is a list of token-program ops:
//!   1 Transfer  from to auth amount:u64 pda:u8
//!   2 Approve   src delegate owner amount:u64
//!   3 SetOwner  acc owner new_owner
//!   4 Close     acc dest owner
//!   5 SysTransfer from to amount:u64   (system transfer; `from` must already be a signer)
//!   6 Lamports    from to amount:u64   (direct move out of an account this program owns)
//! Indices refer to this instruction's accounts. The token program is the first SPL Token
//! account in the list (account 0 if there is none).
//! `pda = 1` signs the authority as this program's PDA ["pool", bump] (bump = next byte).
//! Data may start with an 8-byte discriminator (first byte > 6), which is skipped, so the
//! same mock can stand in for pump.fun / PumpSwap at their addresses.
//! Exactly pump.fun `collect_creator_fee` (8 bytes, no ops): moves everything above rent from
//! account 1 (the creator vault, owned by this program) to account 0, which must sign.
#![no_std]
#[cfg(any(target_os = "solana", target_arch = "bpf"))]
mod p {
    use pinocchio::{
        cpi::{invoke_signed, Seed, Signer},
        error::ProgramError,
        instruction::{InstructionAccount, InstructionView},
        AccountView, Address, ProgramResult,
    };
    pinocchio::program_entrypoint!(process, 64);
    pinocchio::no_allocator!();
    pinocchio::nostd_panic_handler!();

    fn u64at(d: &[u8], o: usize) -> u64 {
        u64::from_le_bytes(d[o..o + 8].try_into().unwrap())
    }

    pub fn process(_pid: &Address, a: &mut [AccountView], d: &[u8]) -> ProgramResult {
        const TOKEN: [u8; 32] = [
            6, 221, 246, 225, 215, 101, 161, 147, 217, 203, 225, 70, 206, 235, 121, 172, 28, 180, 133, 237, 95, 91, 55, 145, 58, 140, 245, 133, 126, 255, 0, 169,
        ];
        if d == [20, 22, 86, 123, 198, 28, 219, 132] {
            let (mut c, mut v) = (a[0], a[1]);
            if !c.is_signer() {
                return Err(ProgramError::MissingRequiredSignature);
            }
            let amt = v.lamports().saturating_sub(890_880);
            v.set_lamports(v.lamports() - amt);
            c.set_lamports(c.lamports() + amt);
            return Ok(());
        }
        let tp = a.iter().find(|x| *x.address().as_array() == TOKEN).unwrap_or(&a[0]);
        let mut i = if d.first().is_some_and(|&b| b > 6) { 8 } else { 0 };
        while i < d.len() {
            let op = d[i];
            match op {
                1 => {
                    let (f, t, au) = (&a[d[i + 1] as usize], &a[d[i + 2] as usize], &a[d[i + 3] as usize]);
                    let amt = u64at(d, i + 4);
                    let pda = d[i + 12];
                    let bump = [d[i + 13]];
                    let mut x = [0u8; 9];
                    x[0] = 3;
                    x[1..].copy_from_slice(&amt.to_le_bytes());
                    let m = [InstructionAccount::writable(f.address()), InstructionAccount::writable(t.address()), InstructionAccount::readonly_signer(au.address())];
                    let ix = InstructionView { program_id: tp.address(), data: &x, accounts: &m };
                    let seeds = [Seed::from(b"pool"), Seed::from(&bump)];
                    let s = [Signer::from(&seeds)];
                    invoke_signed(&ix, &[f, t, au], if pda == 1 { &s } else { &[] })?;
                    i += 14;
                }
                2 => {
                    let (s_, dl, o) = (&a[d[i + 1] as usize], &a[d[i + 2] as usize], &a[d[i + 3] as usize]);
                    let mut x = [0u8; 9];
                    x[0] = 4;
                    x[1..].copy_from_slice(&u64at(d, i + 4).to_le_bytes());
                    let m = [InstructionAccount::writable(s_.address()), InstructionAccount::readonly(dl.address()), InstructionAccount::readonly_signer(o.address())];
                    invoke_signed(&InstructionView { program_id: tp.address(), data: &x, accounts: &m }, &[s_, dl, o], &[])?;
                    i += 12;
                }
                3 => {
                    let (acc, o, n) = (&a[d[i + 1] as usize], &a[d[i + 2] as usize], &a[d[i + 3] as usize]);
                    let mut x = [0u8; 35];
                    x[0] = 6; // SetAuthority
                    x[1] = 2; // AccountOwner
                    x[2] = 1;
                    x[3..].copy_from_slice(n.address().as_ref());
                    let m = [InstructionAccount::writable(acc.address()), InstructionAccount::readonly_signer(o.address())];
                    invoke_signed(&InstructionView { program_id: tp.address(), data: &x, accounts: &m }, &[acc, o], &[])?;
                    i += 4;
                }
                4 => {
                    let (acc, dst, o) = (&a[d[i + 1] as usize], &a[d[i + 2] as usize], &a[d[i + 3] as usize]);
                    let m = [InstructionAccount::writable(acc.address()), InstructionAccount::writable(dst.address()), InstructionAccount::readonly_signer(o.address())];
                    invoke_signed(&InstructionView { program_id: tp.address(), data: &[9], accounts: &m }, &[acc, dst, o], &[])?;
                    i += 4;
                }
                5 => {
                    let (f, t) = (&a[d[i + 1] as usize], &a[d[i + 2] as usize]);
                    let mut x = [0u8; 12];
                    x[0] = 2;
                    x[4..12].copy_from_slice(&u64at(d, i + 3).to_le_bytes());
                    let m = [InstructionAccount::writable_signer(f.address()), InstructionAccount::writable(t.address())];
                    let sys = Address::new_from_array([0; 32]);
                    invoke_signed(&InstructionView { program_id: &sys, data: &x, accounts: &m }, &[f, t], &[])?;
                    i += 11;
                }
                6 => {
                    let (mut f, mut t) = (a[d[i + 1] as usize], a[d[i + 2] as usize]);
                    let amt = u64at(d, i + 3);
                    f.set_lamports(f.lamports() - amt);
                    t.set_lamports(t.lamports() + amt);
                    i += 11;
                }
                _ => return Err(ProgramError::InvalidInstructionData),
            }
        }
        Ok(())
    }
}
