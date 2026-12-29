//! VeriYield non-custodial Solana USDC vault.
//!
//! Later PRs add Squads plus timelock, the CRE receiver, app integration,
//! fuzzing, and devnet rehearsal. Rebalances go through one capped path.

use anchor_lang::prelude::*;

pub mod constants;
pub mod errors;
pub mod events;
pub mod instructions;
pub mod kamino;
pub mod math;
pub mod rebalance;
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

    pub fn withdraw(ctx: Context<UserVault>, assets: u64, max_shares_in: u64) -> Result<()> {
        instructions::withdraw(ctx, assets, max_shares_in)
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

    pub fn set_keeper(ctx: Context<AdminConfig>, keeper: Pubkey) -> Result<()> {
        instructions::set_keeper(ctx, keeper)
    }

    pub fn remove_keeper(ctx: Context<GuardianPause>) -> Result<()> {
        instructions::remove_keeper(ctx)
    }

    pub fn set_rebalance_limits(
        ctx: Context<AdminConfig>,
        max_per_call: u64,
        min_idle_buffer: u64,
    ) -> Result<()> {
        instructions::set_rebalance_limits(ctx, max_per_call, min_idle_buffer)
    }

    pub fn keeper_rebalance(
        ctx: Context<KeeperRebalance>,
        direction: RebalanceDirection,
        amount: u64,
    ) -> Result<()> {
        instructions::keeper_rebalance(ctx, direction, amount)
    }
}
