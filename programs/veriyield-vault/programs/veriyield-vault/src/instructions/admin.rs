use anchor_lang::prelude::*;

use crate::constants::*;
use crate::errors::VaultError;
use crate::events::PauseEvent;
use crate::state::Vault;

#[derive(Accounts)]
pub struct AdminConfig<'info> {
    pub admin: Signer<'info>,

    #[account(
        mut,
        seeds = [VAULT_SEED, vault.usdc_mint.as_ref()],
        bump = vault.bump,
        has_one = admin @ VaultError::UnauthorizedAdmin
    )]
    pub vault: Account<'info, Vault>,
}

#[derive(Accounts)]
pub struct GuardianPause<'info> {
    pub guardian: Signer<'info>,

    #[account(
        mut,
        seeds = [VAULT_SEED, vault.usdc_mint.as_ref()],
        bump = vault.bump
    )]
    pub vault: Account<'info, Vault>,
}

/// TODO(timelock PR): guardian and deposit-cap changes will go through
/// Squads plus a timelock. They are immediate in this PR.
pub fn set_guardian(ctx: Context<AdminConfig>, new_guardian: Pubkey) -> Result<()> {
    require!(new_guardian != Pubkey::default(), VaultError::InvalidGuardian);
    ctx.accounts.vault.guardian = new_guardian;
    Ok(())
}

/// TODO(timelock PR): cap changes will be timelocked.
pub fn set_deposit_cap(ctx: Context<AdminConfig>, deposit_cap: u64) -> Result<()> {
    require!(deposit_cap > 0, VaultError::InvalidDepositCap);
    ctx.accounts.vault.deposit_cap = deposit_cap;
    Ok(())
}

pub fn pause(ctx: Context<GuardianPause>) -> Result<()> {
    let vault = &mut ctx.accounts.vault;
    let signer = ctx.accounts.guardian.key();
    require!(
        signer == vault.guardian || signer == vault.admin,
        VaultError::UnauthorizedGuardian
    );
    vault.paused = true;
    emit!(PauseEvent {
        vault: vault.key(),
        guardian: signer,
        paused: true,
    });
    Ok(())
}

/// TODO(timelock PR): unpause will require the timelock. The guardian can
/// pause immediately; unpause is admin-only for now.
pub fn unpause(ctx: Context<AdminConfig>) -> Result<()> {
    ctx.accounts.vault.paused = false;
    emit!(PauseEvent {
        vault: ctx.accounts.vault.key(),
        guardian: ctx.accounts.admin.key(),
        paused: false,
    });
    Ok(())
}
