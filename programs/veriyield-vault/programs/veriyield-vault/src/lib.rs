//! VeriYield non-custodial Solana USDC vault.
//!
//! Later PRs add the keeper rebalance path, Squads plus timelock, app
//! integration, fuzzing, and devnet rehearsal. This program keeps those
//! slots: admin-only invest/divest, stored admin/guardian, and pinned
//! Kamino accounts.

use anchor_lang::prelude::*;

pub mod constants;
pub mod errors;
pub mod events;
pub mod instructions;
pub mod kamino;
pub mod math;
pub mod state;

use instructions::*;

declare_id!("Hg8sRWsUU5BsY2S3BJ3AwzwkesysVYjZTY6vR12QNQUL");

#[program]
pub mod veriyield_vault {
    use super::*;

    pub fn initialize_vault(
        ctx: Context<InitializeVault>,
        kamino_market: Pubkey,
        kamino_reserve: Pubkey,
        deposit_cap: u64,
    ) -> Result<()> {
        instructions::initialize_vault(ctx, kamino_market, kamino_reserve, deposit_cap)
    }

    pub fn init_vault_ctoken(ctx: Context<InitVaultCtoken>) -> Result<()> {
        instructions::init_vault_ctoken(ctx)
    }

    pub fn deposit(ctx: Context<UserVault>, assets: u64, min_shares_out: u64) -> Result<()> {
        instructions::deposit(ctx, assets, min_shares_out)
    }

    pub fn withdraw(ctx: Context<UserVault>, assets: u64, min_assets_out: u64) -> Result<()> {
        instructions::withdraw(ctx, assets, min_assets_out)
    }

    pub fn redeem(ctx: Context<UserVault>, shares: u64, min_assets_out: u64) -> Result<()> {
        instructions::redeem(ctx, shares, min_assets_out)
    }

    pub fn invest_idle(ctx: Context<AdminLiquidity>, amount: u64) -> Result<()> {
        instructions::invest_idle(ctx, amount)
    }

    pub fn divest(ctx: Context<AdminLiquidity>, ctoken_amount: u64) -> Result<()> {
        instructions::divest(ctx, ctoken_amount)
    }

    pub fn pause(ctx: Context<GuardianPause>) -> Result<()> {
        instructions::pause(ctx)
    }

    pub fn unpause(ctx: Context<AdminConfig>) -> Result<()> {
        instructions::unpause(ctx)
    }

    pub fn set_guardian(ctx: Context<AdminConfig>, new_guardian: Pubkey) -> Result<()> {
        instructions::set_guardian(ctx, new_guardian)
    }

    pub fn set_deposit_cap(ctx: Context<AdminConfig>, deposit_cap: u64) -> Result<()> {
        instructions::set_deposit_cap(ctx, deposit_cap)
    }
}
