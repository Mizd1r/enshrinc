//! Test-only stand-in for a swap router. Data is a list of token-program ops:
//!   1 Transfer  from to auth amount:u64 pda:u8
//!   2 Approve   src delegate owner amount:u64
//!   3 SetOwner  acc owner new_owner
//!   4 Close     acc dest owner
//! Indices refer to this instruction's accounts; account 0 is the token program.
//! `pda = 1` signs the authority as this program's PDA ["pool", bump] (bump = next byte).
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
        let tp = &a[0];
        let mut i = 0;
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
                _ => return Err(ProgramError::InvalidInstructionData),
            }
        }
        Ok(())
    }
}
