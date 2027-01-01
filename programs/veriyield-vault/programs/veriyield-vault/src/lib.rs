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

#[cfg(not(feature = "devnet"))]
declare_id!("Hg8sRWsUU5BsY2S3BJ3AwzwkesysVYjZTY6vR12QNQUL");
#[cfg(feature = "devnet")]
include!(concat!(env!("OUT_DIR"), "/devnet_program_id.rs"));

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

    /// `amount` is USDC to restore as idle liquidity, not a cToken quantity.
    pub fn divest(ctx: Context<AdminLiquidity>, amount: u64) -> Result<()> {
        instructions::divest(ctx, amount)
    }

    pub fn pause(ctx: Context<GuardianPause>) -> Result<()> {
        instructions::pause(ctx)
    }

    pub fn set_deposit_cap(ctx: Context<AdminConfig>, deposit_cap: u64) -> Result<()> {
        instructions::set_deposit_cap(ctx, deposit_cap)
    }

    pub fn remove_keeper(ctx: Context<GuardianPause>) -> Result<()> {
        instructions::remove_keeper(ctx)
    }

    /// Devnet rehearsal only. Absent from the mainnet binary.
    #[cfg(feature = "devnet")]
    pub fn devnet_set_rebalance_limits(
        ctx: Context<AdminConfig>,
        max_per_call: u64,
        min_idle_buffer: u64,
    ) -> Result<()> {
        instructions::devnet_set_rebalance_limits(ctx, max_per_call, min_idle_buffer)
    }

    pub fn propose_config(
        ctx: Context<ProposeConfig>,
        action: u8,
        pubkey_value: Pubkey,
        u64_a: u64,
        u64_b: u64,
    ) -> Result<()> {
        instructions::propose_config(ctx, action, pubkey_value, u64_a, u64_b)
    }

    pub fn execute_config(ctx: Context<ExecuteConfig>, action: u8) -> Result<()> {
        instructions::execute_config(ctx, action)
    }

    pub fn cancel_config(ctx: Context<CancelConfig>, action: u8) -> Result<()> {
        instructions::cancel_config(ctx, action)
    }

    pub fn keeper_rebalance(
        ctx: Context<KeeperRebalance>,
        direction: RebalanceDirection,
        amount: u64,
    ) -> Result<()> {
        instructions::keeper_rebalance(ctx, direction, amount)
    }
}

#[cfg(test)]
mod pin_tests {
    use super::*;

    #[test]
    fn default_build_keeps_mainnet_pins() {
        #[cfg(not(feature = "devnet"))]
        {
            assert_eq!(
                constants::USDC_MINT,
                pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v")
            );
            assert_eq!(
                constants::KLEND_PROGRAM_ID,
                pubkey!("KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD")
            );
        }
    }
}
