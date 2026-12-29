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
