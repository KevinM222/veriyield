use anchor_lang::prelude::*;

use crate::constants::*;

#[account]
#[derive(InitSpace)]
pub struct Vault {
    /// Admin authority. Later PRs replace this with the Squads vault and
    /// put guardian/cap/admin changes behind a timelock.
    pub admin: Pubkey,
    /// Immediate pause authority. Withdrawals stay open while paused.
    pub guardian: Pubkey,
    pub usdc_mint: Pubkey,
    pub share_mint: Pubkey,
    pub kamino_market: Pubkey,
    pub kamino_reserve: Pubkey,
    pub deposit_cap: u64,
    pub paused: bool,
    pub bump: u8,
    pub authority_bump: u8,
    pub share_mint_bump: u8,
    pub vault_usdc_bump: u8,
    pub vault_ctoken_bump: u8,
    /// Permissioned keeper. Default pubkey means no keeper is set.
    /// Adding or changing the keeper is propose-then-execute. Removal stays
    /// immediate for the admin and the guardian.
    pub keeper: Pubkey,
    /// Per-call USDC maximum. Zero blocks rebalances until the admin sets it.
    pub rebalance_max_per_call: u64,
    /// Idle USDC that invest must leave behind for withdrawals.
    pub min_idle_buffer: u64,
    /// Start of the current 24h rebalance window. Zero means no window yet.
    pub window_start_ts: i64,
    /// USDC moved by keeper and admin rebalances inside the current window.
    pub window_moved: u64,
    /// Unix timestamp of the last successful rebalance. Zero means none yet.
    pub last_rebalance_ts: i64,
    /// Delay applied to keeper, guardian, rebalance-limit, and unpause proposals.
    pub config_delay_secs: i64,
    /// Delay applied to deposit-cap increases.
    pub deposit_delay_secs: i64,
    /// TVL snapshotted when the current rebalance window opened.
    pub window_tvl_snapshot: u64,
    /// Accounted assets observed at the end of the last vault instruction.
    /// Donations are excluded. Deposits, withdrawals, and realized Kamino
    /// value are included.
    pub last_observed_tvl: u64,
    /// User deposits minus withdrawals, plus realized Kamino yield.
    /// Used only to size the rebalance cap. Never used to price shares.
    pub accounted_assets: u64,
    /// Last observed Kamino cToken value, used to realize yield and loss.
    pub last_kamino_value: u64,
    /// Vault cToken balance at the last observation. A balance change is an
    /// invest, divest, or liquidity redeem, not a mark move.
    pub last_ctoken_amount: u64,
}

#[account]
#[derive(InitSpace)]
pub struct ConfigProposal {
    pub vault: Pubkey,
    pub action: u8,
    pub eta: i64,
    pub pubkey_value: Pubkey,
    pub u64_a: u64,
    pub u64_b: u64,
    pub bump: u8,
}

impl Vault {
    pub fn authority_seeds(&self) -> [&[u8]; 3] {
        [
            AUTHORITY_SEED,
            self.usdc_mint.as_ref(),
            std::slice::from_ref(&self.authority_bump),
        ]
    }
}
