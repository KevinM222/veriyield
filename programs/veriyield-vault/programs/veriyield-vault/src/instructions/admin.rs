use anchor_lang::prelude::*;

use crate::constants::*;
use crate::errors::VaultError;
use crate::events::{KeeperEvent, PauseEvent};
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

/// Lowering the deposit cap is immediate. Increases go through `propose_config`.
pub fn set_deposit_cap(ctx: Context<AdminConfig>, deposit_cap: u64) -> Result<()> {
    require!(deposit_cap > 0, VaultError::InvalidDepositCap);
    require!(
        deposit_cap < ctx.accounts.vault.deposit_cap,
        VaultError::DepositCapNotLower
    );
    ctx.accounts.vault.deposit_cap = deposit_cap;
    emit!(crate::events::ConfigEvent {
        vault: ctx.accounts.vault.key(),
        actor: ctx.accounts.admin.key(),
        action: 255,
        pubkey_value: Pubkey::default(),
        u64_value: deposit_cap,
    });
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

/// Devnet rehearsal only. The 72h config delay cannot elapse in one run, and
/// the mainnet binary does not include this instruction.
#[cfg(feature = "devnet")]
pub fn devnet_set_rebalance_limits(
    ctx: Context<AdminConfig>,
    max_per_call: u64,
    min_idle_buffer: u64,
) -> Result<()> {
    require!(max_per_call > 0, VaultError::InvalidRebalanceMax);
    require!(min_idle_buffer > 0, VaultError::InvalidIdleBuffer);
    ctx.accounts.vault.rebalance_max_per_call = max_per_call;
    ctx.accounts.vault.min_idle_buffer = min_idle_buffer;
    emit!(crate::events::ConfigEvent {
        vault: ctx.accounts.vault.key(),
        actor: ctx.accounts.admin.key(),
        action: ACTION_SET_REBALANCE_LIMITS,
        pubkey_value: Pubkey::default(),
        u64_value: max_per_call,
    });
    Ok(())
}

/// Removal is immediate for the admin and the guardian. Adding or changing
/// the keeper goes through `propose_config`.
pub fn remove_keeper(ctx: Context<GuardianPause>) -> Result<()> {
    let signer = ctx.accounts.guardian.key();
    require!(
        signer == ctx.accounts.vault.guardian || signer == ctx.accounts.vault.admin,
        VaultError::UnauthorizedGuardian
    );
    ctx.accounts.vault.keeper = Pubkey::default();
    emit!(KeeperEvent {
        vault: ctx.accounts.vault.key(),
        actor: signer,
        keeper: Pubkey::default(),
    });
    Ok(())
}

