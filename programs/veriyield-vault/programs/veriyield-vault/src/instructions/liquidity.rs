use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::constants::*;
use crate::errors::VaultError;
use crate::events::InvestEvent;
use crate::kamino::{
    deposit_idle_cpi, redeem_ctokens_cpi, validate_kamino_accounts, KaminoAccounts,
};
use crate::state::Vault;

#[derive(Accounts)]
pub struct AdminLiquidity<'info> {
    pub admin: Signer<'info>,

    #[account(
        seeds = [VAULT_SEED, vault.usdc_mint.as_ref()],
        bump = vault.bump,
        has_one = admin @ VaultError::UnauthorizedAdmin
    )]
    pub vault: Account<'info, Vault>,

    /// CHECK: PDA authority.
    #[account(
        seeds = [AUTHORITY_SEED, vault.usdc_mint.as_ref()],
        bump = vault.authority_bump
    )]
    pub vault_authority: UncheckedAccount<'info>,

    #[account(
        mut,
        seeds = [VAULT_USDC_SEED, vault.usdc_mint.as_ref()],
        bump = vault.vault_usdc_bump,
        token::mint = vault.usdc_mint,
        token::authority = vault_authority
    )]
    pub vault_usdc: Account<'info, TokenAccount>,

    #[account(
        mut,
        seeds = [VAULT_CTOKEN_SEED, vault.usdc_mint.as_ref()],
        bump,
        token::authority = vault_authority
    )]
    pub vault_ctoken: Account<'info, TokenAccount>,

    /// CHECK: pinned klend program.
    pub klend_program: UncheckedAccount<'info>,
    /// CHECK: pinned reserve.
    #[account(mut)]
    pub reserve: UncheckedAccount<'info>,
    /// CHECK: pinned market.
    pub lending_market: UncheckedAccount<'info>,
    /// CHECK: market authority PDA.
    pub lending_market_authority: UncheckedAccount<'info>,
    #[account(address = USDC_MINT @ VaultError::InvalidMint)]
    pub liquidity_mint: Account<'info, Mint>,
    /// CHECK: reserve liquidity vault.
    #[account(mut)]
    pub liquidity_supply: UncheckedAccount<'info>,
    /// CHECK: reserve collateral mint.
    #[account(mut)]
    pub collateral_mint: UncheckedAccount<'info>,
    /// CHECK: Scope prices.
    pub scope_prices: UncheckedAccount<'info>,
    /// CHECK: instructions sysvar.
    #[account(address = klend_interface::SYSVAR_INSTRUCTIONS_ID)]
    pub instructions_sysvar: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

impl<'info> AdminLiquidity<'info> {
    fn kamino(&self) -> KaminoAccounts<'info> {
        KaminoAccounts {
            klend_program: self.klend_program.to_account_info(),
            reserve: self.reserve.to_account_info(),
            lending_market: self.lending_market.to_account_info(),
            lending_market_authority: self.lending_market_authority.to_account_info(),
            liquidity_mint: self.liquidity_mint.to_account_info(),
            liquidity_supply: self.liquidity_supply.to_account_info(),
            collateral_mint: self.collateral_mint.to_account_info(),
            vault_usdc: self.vault_usdc.to_account_info(),
            vault_ctoken: self.vault_ctoken.to_account_info(),
            token_program: self.token_program.to_account_info(),
            instructions_sysvar: self.instructions_sysvar.to_account_info(),
            scope_prices: self.scope_prices.to_account_info(),
            vault_authority: self.vault_authority.to_account_info(),
        }
    }
}

/// TODO(keeper PR): replace this admin-only path with a capped keeper
/// instruction (25% of assets / 24h and a one-hour cooldown). Until then
/// only the admin may move idle USDC into the pinned Kamino reserve.
pub fn invest_idle(ctx: Context<AdminLiquidity>, amount: u64) -> Result<()> {
    require!(!ctx.accounts.vault.paused, VaultError::VaultPaused);
    require!(amount > 0, VaultError::ZeroAmount);
    require!(
        ctx.accounts.vault_usdc.amount >= amount,
        VaultError::InsufficientVaultAssets
    );
    let kamino = ctx.accounts.kamino();
    validate_kamino_accounts(&kamino)?;
    let seeds: &[&[u8]] = &[
        AUTHORITY_SEED,
        ctx.accounts.vault.usdc_mint.as_ref(),
        &[ctx.accounts.vault.authority_bump],
    ];
    deposit_idle_cpi(&kamino, amount, &[seeds])?;
    emit!(InvestEvent {
        vault: ctx.accounts.vault.key(),
        admin: ctx.accounts.admin.key(),
        assets: amount,
        invested: true,
    });
    Ok(())
}

/// TODO(keeper PR): replace this admin-only path with the same capped
/// keeper/rebalancer limits used for invest. Divest stays available while
/// paused so idle USDC can be restored for user withdrawals.
pub fn divest(ctx: Context<AdminLiquidity>, ctoken_amount: u64) -> Result<()> {
    require!(ctoken_amount > 0, VaultError::ZeroAmount);
    require!(
        ctx.accounts.vault_ctoken.amount >= ctoken_amount,
        VaultError::InsufficientVaultAssets
    );
    let kamino = ctx.accounts.kamino();
    validate_kamino_accounts(&kamino)?;
    let seeds: &[&[u8]] = &[
        AUTHORITY_SEED,
        ctx.accounts.vault.usdc_mint.as_ref(),
        &[ctx.accounts.vault.authority_bump],
    ];
    redeem_ctokens_cpi(&kamino, ctoken_amount, &[seeds])?;
    emit!(InvestEvent {
        vault: ctx.accounts.vault.key(),
        admin: ctx.accounts.admin.key(),
        assets: ctoken_amount,
        invested: false,
    });
    Ok(())
}
