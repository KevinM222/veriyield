use anchor_lang::prelude::*;

use crate::constants::*;
use crate::errors::VaultError;
use crate::events::{ConfigEvent, KeeperEvent, ProposalEvent};
use crate::state::{ConfigProposal, Vault};

#[derive(Accounts)]
#[instruction(action: u8)]
pub struct ProposeConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,

    #[account(
        seeds = [VAULT_SEED, vault.usdc_mint.as_ref()],
        bump = vault.bump,
        has_one = admin @ VaultError::UnauthorizedAdmin
    )]
    pub vault: Account<'info, Vault>,

    #[account(
        init,
        payer = admin,
        space = 8 + ConfigProposal::INIT_SPACE,
        seeds = [PROPOSAL_SEED, vault.key().as_ref(), &[action]],
        bump
    )]
    pub proposal: Account<'info, ConfigProposal>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(action: u8)]
pub struct ExecuteConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,

    #[account(
        mut,
        seeds = [VAULT_SEED, vault.usdc_mint.as_ref()],
        bump = vault.bump,
        has_one = admin @ VaultError::UnauthorizedAdmin
    )]
    pub vault: Account<'info, Vault>,

    #[account(
        mut,
        close = admin,
        seeds = [PROPOSAL_SEED, vault.key().as_ref(), &[action]],
        bump = proposal.bump,
        has_one = vault @ VaultError::InvalidProposal
    )]
    pub proposal: Account<'info, ConfigProposal>,

    /// CHECK: Squads multisig for a new admin. Checked only on set-admin.
    pub admin_multisig: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(action: u8)]
pub struct CancelConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,

    #[account(
        seeds = [VAULT_SEED, vault.usdc_mint.as_ref()],
        bump = vault.bump,
        has_one = admin @ VaultError::UnauthorizedAdmin
    )]
    pub vault: Account<'info, Vault>,

    #[account(
        mut,
        close = admin,
        seeds = [PROPOSAL_SEED, vault.key().as_ref(), &[action]],
        bump = proposal.bump,
        has_one = vault @ VaultError::InvalidProposal
    )]
    pub proposal: Account<'info, ConfigProposal>,
}

fn delay_for(vault: &Vault, action: u8) -> Result<i64> {
    match action {
        ACTION_INCREASE_DEPOSIT_CAP | ACTION_UNPAUSE => Ok(vault.deposit_delay_secs),
        ACTION_SET_KEEPER | ACTION_SET_GUARDIAN | ACTION_SET_REBALANCE_LIMITS | ACTION_SET_ADMIN => {
            Ok(vault.config_delay_secs)
        }
        _ => err!(VaultError::InvalidProposal),
    }
}

fn validate_proposal(
    vault: &Vault,
    action: u8,
    pubkey_value: Pubkey,
    u64_a: u64,
    u64_b: u64,
) -> Result<()> {
    match action {
        ACTION_SET_KEEPER => {
            require!(pubkey_value != Pubkey::default(), VaultError::InvalidKeeper);
        }
        ACTION_SET_GUARDIAN => {
            require!(
                pubkey_value != Pubkey::default(),
                VaultError::InvalidGuardian
            );
        }
        ACTION_SET_ADMIN => {
            require!(pubkey_value != Pubkey::default(), VaultError::InvalidAdmin);
        }
        ACTION_INCREASE_DEPOSIT_CAP => {
            require!(u64_a > vault.deposit_cap, VaultError::InvalidDepositCap);
        }
        ACTION_SET_REBALANCE_LIMITS => {
            require!(u64_a > 0, VaultError::InvalidRebalanceMax);
            require!(u64_b > 0, VaultError::InvalidIdleBuffer);
        }
        ACTION_UNPAUSE => {
            require!(vault.paused, VaultError::InvalidProposal);
        }
        _ => return err!(VaultError::InvalidProposal),
    }
    Ok(())
}

pub fn propose_config(
    ctx: Context<ProposeConfig>,
    action: u8,
    pubkey_value: Pubkey,
    u64_a: u64,
    u64_b: u64,
) -> Result<()> {
    validate_proposal(&ctx.accounts.vault, action, pubkey_value, u64_a, u64_b)?;
    let delay = delay_for(&ctx.accounts.vault, action)?;
    let now = Clock::get()?.unix_timestamp;
    let proposal = &mut ctx.accounts.proposal;
    proposal.vault = ctx.accounts.vault.key();
    proposal.action = action;
    proposal.eta = now.checked_add(delay).ok_or(VaultError::MathOverflow)?;
    proposal.pubkey_value = pubkey_value;
    proposal.u64_a = u64_a;
    proposal.u64_b = u64_b;
    proposal.bump = ctx.bumps.proposal;
    emit!(ProposalEvent {
        vault: proposal.vault,
        action,
        eta: proposal.eta,
        pubkey_value,
        u64_a,
        u64_b,
        cancelled: false,
    });
    Ok(())
}

pub fn execute_config(ctx: Context<ExecuteConfig>, action: u8) -> Result<()> {
    require!(
        ctx.accounts.proposal.action == action,
        VaultError::InvalidProposal
    );
    let now = Clock::get()?.unix_timestamp;
    require!(
        now >= ctx.accounts.proposal.eta,
        VaultError::TimelockNotElapsed
    );

    let pubkey_value = ctx.accounts.proposal.pubkey_value;
    let u64_a = ctx.accounts.proposal.u64_a;
    let u64_b = ctx.accounts.proposal.u64_b;
    validate_proposal(&ctx.accounts.vault, action, pubkey_value, u64_a, u64_b)?;

    let vault = &mut ctx.accounts.vault;
    match action {
        ACTION_SET_KEEPER => {
            vault.keeper = pubkey_value;
            emit!(KeeperEvent {
                vault: vault.key(),
                actor: ctx.accounts.admin.key(),
                keeper: pubkey_value,
            });
        }
        ACTION_SET_GUARDIAN => {
            vault.guardian = pubkey_value;
            emit!(ConfigEvent {
                vault: vault.key(),
                actor: ctx.accounts.admin.key(),
                action,
                pubkey_value,
                u64_value: 0,
            });
        }
        ACTION_SET_ADMIN => {
            #[cfg(not(feature = "insecure-test-admin"))]
            {
                require_keys_eq!(
                    *ctx.accounts.admin_multisig.owner,
                    SQUADS_PROGRAM_ID,
                    VaultError::InvalidAdmin
                );
                let (expected, _) = Pubkey::find_program_address(
                    &[
                        b"multisig",
                        ctx.accounts.admin_multisig.key().as_ref(),
                        b"vault",
                        &[0u8],
                    ],
                    &SQUADS_PROGRAM_ID,
                );
                require_keys_eq!(pubkey_value, expected, VaultError::InvalidAdmin);
            }
            vault.admin = pubkey_value;
            emit!(ConfigEvent {
                vault: vault.key(),
                actor: ctx.accounts.admin.key(),
                action,
                pubkey_value,
                u64_value: 0,
            });
        }
        ACTION_INCREASE_DEPOSIT_CAP => {
            vault.deposit_cap = u64_a;
            emit!(ConfigEvent {
                vault: vault.key(),
                actor: ctx.accounts.admin.key(),
                action,
                pubkey_value: Pubkey::default(),
                u64_value: u64_a,
            });
        }
        ACTION_SET_REBALANCE_LIMITS => {
            vault.rebalance_max_per_call = u64_a;
            vault.min_idle_buffer = u64_b;
            emit!(ConfigEvent {
                vault: vault.key(),
                actor: ctx.accounts.admin.key(),
                action,
                pubkey_value: Pubkey::default(),
                u64_value: u64_a,
            });
        }
        ACTION_UNPAUSE => {
            vault.paused = false;
            emit!(crate::events::UnpauseEvent {
                vault: vault.key(),
                actor: ctx.accounts.admin.key(),
            });
        }
        _ => return err!(VaultError::InvalidProposal),
    }
    Ok(())
}

pub fn cancel_config(ctx: Context<CancelConfig>, action: u8) -> Result<()> {
    require!(
        ctx.accounts.proposal.action == action,
        VaultError::InvalidProposal
    );
    emit!(ProposalEvent {
        vault: ctx.accounts.vault.key(),
        action,
        eta: ctx.accounts.proposal.eta,
        pubkey_value: ctx.accounts.proposal.pubkey_value,
        u64_a: ctx.accounts.proposal.u64_a,
        u64_b: ctx.accounts.proposal.u64_b,
        cancelled: true,
    });
    Ok(())
}
