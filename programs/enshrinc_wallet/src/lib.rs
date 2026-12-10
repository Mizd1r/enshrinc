//! Enshrinc wallet: a Solana vault that only a SHRINCS signature can spend from.
//!
//! Phase-0 skeleton: `create_vault`, signature buffer (chunked upload), `withdraw_sol`,
//! `withdraw_spl`. Every outflow verifies a SHRINCS signature (BIP draft v0.2.0) over
//! `program_id ‖ vault ‖ action ‖ nonce ‖ params` with SHRINCS context `enshrinc:v1`.
//!
//! Stateful-leaf safety: a WOTS+C leaf must never sign two different messages. A
//! signature becomes public the moment it is written to a buffer, even if the final
//! withdraw never lands. Therefore a stateful leaf is *reserved and burned on-chain*
//! when the buffer is opened (`vault.next_leaf` moves past it), before the browser
//! signs. A burned leaf can never be accepted again, so no leaf is ever valid for two
//! messages. Reservation needs the guardian's signature (anti-griefing); the stateless
//! path needs no reservation, so the guardian can never block a withdrawal.
use anchor_lang::prelude::*;
use anchor_lang::solana_program::{instruction::Instruction, program::invoke_signed};
use shrincs_verify::{hash::sha256v, sf_budget, sf_leaf_counter, verify, SigKind};

declare_id!("4LfFcKa64LYV1LkRz4AAedANypQfXz1qCgRn8TFJbPDD");

/// SHRINCS `ctx` (domain separation) for every Enshrinc signature.
pub const DOMAIN: &[u8] = b"enshrinc:v1";
pub const ACTION_WITHDRAW_SOL: u8 = 1;
pub const ACTION_WITHDRAW_SPL: u8 = 2;
/// `SigBuffer.leaf` value for buffers without a stateful reservation.
pub const NO_LEAF: u64 = u64::MAX;
pub const MAX_SIG_LEN: u32 = 5777;
/// SHRINCS spec revision this program verifies (BIP draft v0.2.0 @ shrincs-bip 4a01ad5).
/// Stored per vault so a future spec change can keep old vaults on their verifier.
pub const SCHEME_SHRINCS_V0_2_0: u8 = 1;
pub const SIGBUF_HDR: usize = 8 + core::mem::size_of::<SigBuffer>();

pub const TOKEN: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const TOKEN22: Pubkey = pubkey!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");

/// Vault id = sha256(pubkey ‖ guardian ‖ shape ‖ depth). Binding all four into the PDA
/// means nobody can pre-create a user's vault with a different guardian or structure.
pub fn vault_id(pk: &[u8; 48], guardian: &Pubkey, shape: u8, depth: u8) -> [u8; 32] {
    sha256v(&[b"enshrinc:vault:v1", pk, guardian.as_ref(), &[shape, depth]])
}

/// The exact bytes a SHRINCS key signs for an action.
pub fn action_message(vault: &Pubkey, action: u8, nonce: u64, params: &[u8]) -> Vec<u8> {
    let mut m = Vec::with_capacity(73 + params.len());
    m.extend_from_slice(crate::ID.as_ref());
    m.extend_from_slice(vault.as_ref());
    m.push(action);
    m.extend_from_slice(&nonce.to_le_bytes());
    m.extend_from_slice(params);
    m
}

#[program]
pub mod enshrinc_wallet {
    use super::*;

    pub fn create_vault(
        ctx: Context<CreateVault>,
        id: [u8; 32],
        shrincs_pubkey: [u8; 48],
        sf_shape: u8,
        sf_depth: u8,
    ) -> Result<()> {
        require!(sf_depth > 0 && sf_budget(sf_shape, sf_depth) > 0, E::BadStructure);
        let guardian = ctx.accounts.guardian.key();
        require!(id == vault_id(&shrincs_pubkey, &guardian, sf_shape, sf_depth), E::BadVaultId);
        let v = &mut ctx.accounts.vault;
        v.id = id;
        v.shrincs_pubkey = shrincs_pubkey;
        v.guardian = guardian;
        v.sf_shape = sf_shape;
        v.sf_depth = sf_depth;
        v.bump = ctx.bumps.vault;
        v.scheme = SCHEME_SHRINCS_V0_2_0;
        v.nonce = 0;
        v.next_leaf = 0;
        emit!(VaultCreated { vault: v.key(), guardian });
        Ok(())
    }

    /// Open a buffer for one signature. `leaf = Some(c)` reserves (and burns) stateful
    /// leaf `c >= vault.next_leaf`; it requires the guardian to sign.
    pub fn open_sig_buffer(
        ctx: Context<OpenSigBuffer>,
        msg_hash: [u8; 32],
        sig_len: u32,
        leaf: Option<u64>,
    ) -> Result<()> {
        require!(sig_len > 0 && sig_len <= MAX_SIG_LEN, E::BadSigLen);
        let v = &mut ctx.accounts.vault;
        let reserved = match leaf {
            None => NO_LEAF,
            Some(c) => {
                let g = ctx.accounts.guardian.as_ref().ok_or(E::GuardianRequired)?;
                require_keys_eq!(g.key(), v.guardian, E::GuardianRequired);
                require!(c >= v.next_leaf, E::LeafUsed);
                require!(c < sf_budget(v.sf_shape, v.sf_depth) && c != NO_LEAF, E::LeafOutOfRange);
                v.next_leaf = c + 1;
                c
            }
        };
        let mut b = ctx.accounts.sig_buffer.load_init()?;
        b.vault = v.key();
        b.authority = ctx.accounts.authority.key();
        b.msg_hash = msg_hash;
        b.leaf = reserved;
        b.sig_len = sig_len;
        b.bump = ctx.bumps.sig_buffer;
        emit!(SigBufferOpened { vault: v.key(), leaf: reserved, msg_hash });
        Ok(())
    }

    pub fn write_sig_buffer(ctx: Context<WriteSigBuffer>, offset: u32, data: Vec<u8>) -> Result<()> {
        let len = ctx.accounts.sig_buffer.load()?.sig_len as usize;
        let end = (offset as usize).checked_add(data.len()).ok_or(E::BadOffset)?;
        require!(end <= len, E::BadOffset);
        let ai = ctx.accounts.sig_buffer.to_account_info();
        let mut d = ai.try_borrow_mut_data()?;
        d[SIGBUF_HDR + offset as usize..SIGBUF_HDR + end].copy_from_slice(&data);
        Ok(())
    }

    /// Abandon a buffer and refund its rent. A reserved leaf stays burned.
    pub fn close_sig_buffer(_ctx: Context<CloseSigBuffer>) -> Result<()> {
        Ok(())
    }

    pub fn withdraw_sol(ctx: Context<WithdrawSol>, amount: u64) -> Result<()> {
        let recipient = ctx.accounts.recipient.key();
        let mut params = [0u8; 40];
        params[..32].copy_from_slice(recipient.as_ref());
        params[32..].copy_from_slice(&amount.to_le_bytes());
        authorize(&mut ctx.accounts.vault, &ctx.accounts.sig_buffer, &ctx.accounts.authority, ACTION_WITHDRAW_SOL, &params)?;

        let vi = ctx.accounts.vault.to_account_info();
        let min = Rent::get()?.minimum_balance(vi.data_len());
        let left = vi.lamports().checked_sub(amount).ok_or(E::InsufficientFunds)?;
        require!(left >= min, E::InsufficientFunds);
        **vi.try_borrow_mut_lamports()? = left;
        let ri = ctx.accounts.recipient.to_account_info();
        **ri.try_borrow_mut_lamports()? = ri.lamports().checked_add(amount).ok_or(E::InsufficientFunds)?;
        emit!(Withdrawn { vault: vi.key(), mint: Pubkey::default(), to: recipient, amount, nonce: ctx.accounts.vault.nonce - 1 });
        Ok(())
    }

    pub fn withdraw_spl(mut ctx: Context<WithdrawSpl>, amount: u64) -> Result<()> {
        let a = &ctx.accounts;
        let (mint, dest, tp) = (a.mint.key(), a.destination.key(), a.token_program.key());
        require!(*a.mint.owner == tp, E::BadMint);
        let decimals = {
            let d = a.mint.try_borrow_data()?;
            require!(d.len() >= 82, E::BadMint);
            d[44]
        };
        let mut params = [0u8; 72];
        params[..32].copy_from_slice(mint.as_ref());
        params[32..64].copy_from_slice(dest.as_ref());
        params[64..].copy_from_slice(&amount.to_le_bytes());
        let ctx_accounts = &mut ctx.accounts;
        authorize(&mut ctx_accounts.vault, &ctx_accounts.sig_buffer, &ctx_accounts.authority, ACTION_WITHDRAW_SPL, &params)?;

        let vault_key = ctx_accounts.vault.key();
        let id = ctx_accounts.vault.id;
        let bump = [ctx_accounts.vault.bump];
        let seeds: &[&[u8]] = &[b"vault", &id, &bump];
        let mut data = Vec::with_capacity(10);
        data.push(12u8); // TransferChecked
        data.extend_from_slice(&amount.to_le_bytes());
        data.push(decimals);
        let ix = Instruction {
            program_id: tp,
            accounts: vec![
                AccountMeta::new(ctx_accounts.vault_token.key(), false),
                AccountMeta::new_readonly(mint, false),
                AccountMeta::new(dest, false),
                AccountMeta::new_readonly(vault_key, true),
            ],
            data,
        };
        invoke_signed(
            &ix,
            &[
                ctx_accounts.vault_token.to_account_info(),
                ctx_accounts.mint.to_account_info(),
                ctx_accounts.destination.to_account_info(),
                ctx_accounts.vault.to_account_info(),
            ],
            &[seeds],
        )?;
        emit!(Withdrawn { vault: vault_key, mint, to: dest, amount, nonce: ctx_accounts.vault.nonce - 1 });
        Ok(())
    }
}

/// Verify the buffered SHRINCS signature for `action(params)` at the vault's current
/// nonce, enforce the stateful-leaf reservation, and consume the nonce.
fn authorize<'info>(
    vault: &mut Account<'info, Vault>,
    buf: &AccountLoader<'info, SigBuffer>,
    authority: &UncheckedAccount<'info>,
    action: u8,
    params: &[u8],
) -> Result<()> {
    require!(vault.scheme == SCHEME_SHRINCS_V0_2_0, E::UnsupportedScheme);
    let vault_key = vault.key();
    let msg = action_message(&vault_key, action, vault.nonce, params);
    let hdr = buf.load()?;
    require_keys_eq!(hdr.vault, vault_key, E::BufferMismatch);
    require_keys_eq!(hdr.authority, authority.key(), E::BufferMismatch);
    require!(sha256v(&[&msg]) == hdr.msg_hash, E::MessageMismatch);
    let ai = buf.to_account_info();
    let data = ai.try_borrow_data()?;
    let sig = &data[SIGBUF_HDR..SIGBUF_HDR + hdr.sig_len as usize];
    match verify(&msg, sig, DOMAIN, &vault.shrincs_pubkey) {
        Ok(SigKind::Stateless) => {}
        Ok(SigKind::Stateful { leaf_height, leaf_index }) => {
            let c = sf_leaf_counter(vault.sf_shape, vault.sf_depth, leaf_height, leaf_index)
                .ok_or(E::LeafOutOfRange)?;
            require!(hdr.leaf != NO_LEAF && c == hdr.leaf, E::LeafNotReserved);
        }
        Err(_) => return err!(E::BadSignature),
    }
    vault.nonce = vault.nonce.checked_add(1).ok_or(E::NonceOverflow)?;
    Ok(())
}

#[account]
#[derive(InitSpace)]
pub struct Vault {
    pub id: [u8; 32],
    pub shrincs_pubkey: [u8; 48],
    /// Privy wallet. Can reserve stateful leaves (and, later, revoke session keys). Cannot move funds.
    pub guardian: Pubkey,
    pub sf_shape: u8,
    pub sf_depth: u8,
    pub bump: u8,
    /// SHRINCS spec revision (see `SCHEME_SHRINCS_V0_2_0`).
    pub scheme: u8,
    /// Incremented by every SHRINCS-authorised action; part of the signed message.
    pub nonce: u64,
    /// Next stateful leaf counter that may be reserved. Source of truth for every device.
    pub next_leaf: u64,
}

#[account(zero_copy)]
#[repr(C)]
pub struct SigBuffer {
    pub vault: Pubkey,
    pub authority: Pubkey,
    pub msg_hash: [u8; 32],
    pub leaf: u64,
    pub sig_len: u32,
    pub bump: u8,
    pub _pad: [u8; 3],
}

#[derive(Accounts)]
#[instruction(id: [u8; 32])]
pub struct CreateVault<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: any address; bound into the vault PDA
    pub guardian: UncheckedAccount<'info>,
    #[account(init, payer = payer, space = 8 + Vault::INIT_SPACE, seeds = [b"vault", id.as_ref()], bump)]
    pub vault: Account<'info, Vault>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(msg_hash: [u8; 32], sig_len: u32)]
pub struct OpenSigBuffer<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, seeds = [b"vault", vault.id.as_ref()], bump = vault.bump)]
    pub vault: Account<'info, Vault>,
    #[account(init, payer = authority, space = SIGBUF_HDR + sig_len as usize,
        seeds = [b"sigbuf", vault.key().as_ref(), authority.key().as_ref()], bump)]
    pub sig_buffer: AccountLoader<'info, SigBuffer>,
    pub guardian: Option<Signer<'info>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct WriteSigBuffer<'info> {
    pub authority: Signer<'info>,
    #[account(mut, constraint = sig_buffer.load()?.authority == authority.key() @ E::BufferMismatch)]
    pub sig_buffer: AccountLoader<'info, SigBuffer>,
}

#[derive(Accounts)]
pub struct CloseSigBuffer<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, close = authority, constraint = sig_buffer.load()?.authority == authority.key() @ E::BufferMismatch)]
    pub sig_buffer: AccountLoader<'info, SigBuffer>,
}

#[derive(Accounts)]
pub struct WithdrawSol<'info> {
    #[account(mut, seeds = [b"vault", vault.id.as_ref()], bump = vault.bump)]
    pub vault: Account<'info, Vault>,
    #[account(mut, close = authority)]
    pub sig_buffer: AccountLoader<'info, SigBuffer>,
    /// CHECK: must equal `sig_buffer.authority` (checked in `authorize`); receives the buffer rent
    #[account(mut)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: any recipient; bound by the SHRINCS signature
    #[account(mut)]
    pub recipient: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct WithdrawSpl<'info> {
    #[account(mut, seeds = [b"vault", vault.id.as_ref()], bump = vault.bump)]
    pub vault: Account<'info, Vault>,
    #[account(mut, close = authority)]
    pub sig_buffer: AccountLoader<'info, SigBuffer>,
    /// CHECK: must equal `sig_buffer.authority` (checked in `authorize`)
    #[account(mut)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: token account owned by the vault; the token program enforces it via the PDA signature
    #[account(mut)]
    pub vault_token: UncheckedAccount<'info>,
    /// CHECK: owner checked against token_program; bound by the signature
    pub mint: UncheckedAccount<'info>,
    /// CHECK: bound by the signature; validated by the token program
    #[account(mut)]
    pub destination: UncheckedAccount<'info>,
    /// CHECK: SPL Token or Token-2022 only
    #[account(constraint = token_program.key() == TOKEN || token_program.key() == TOKEN22 @ E::BadTokenProgram)]
    pub token_program: UncheckedAccount<'info>,
}

#[event]
pub struct VaultCreated {
    pub vault: Pubkey,
    pub guardian: Pubkey,
}
#[event]
pub struct SigBufferOpened {
    pub vault: Pubkey,
    pub leaf: u64,
    pub msg_hash: [u8; 32],
}
#[event]
pub struct Withdrawn {
    pub vault: Pubkey,
    pub mint: Pubkey,
    pub to: Pubkey,
    pub amount: u64,
    pub nonce: u64,
}

#[error_code]
pub enum E {
    BadStructure,
    BadVaultId,
    BadSigLen,
    GuardianRequired,
    LeafUsed,
    LeafOutOfRange,
    LeafNotReserved,
    BadOffset,
    BufferMismatch,
    MessageMismatch,
    BadSignature,
    NonceOverflow,
    InsufficientFunds,
    BadMint,
    BadTokenProgram,
    UnsupportedScheme,
}
