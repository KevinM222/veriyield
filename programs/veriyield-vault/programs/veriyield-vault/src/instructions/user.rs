use anchor_lang::prelude::*;
use anchor_spl::token::{self, Burn, Mint, MintTo, Token, TokenAccount, Transfer};

use crate::constants::*;
use crate::errors::VaultError;
use crate::events::{DepositEvent, WithdrawEvent};
use crate::kamino::{
    ctoken_value, ctokens_for_liquidity, load_reserve_view, redeem_ctokens_cpi, refresh_reserve_cpi,
    validate_kamino_accounts, KaminoAccounts,
};
use crate::math::{convert_to_assets, convert_to_shares, convert_to_shares_up, total_assets};
use crate::state::Vault;

#[derive(Accounts)]
pub struct UserVault<'info> {
    pub user: Signer<'info>,

    #[account(
        mut,
        seeds = [VAULT_SEED, vault.usdc_mint.as_ref()],
        bump = vault.bump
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
        seeds = [SHARE_MINT_SEED, vault.usdc_mint.as_ref()],
        bump = vault.share_mint_bump,
        address = vault.share_mint @ VaultError::InvalidShareMint
    )]
    pub share_mint: Account<'info, Mint>,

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
        token::authority = vault_authority,
        token::mint = USDC_COLLATERAL_MINT
    )]
    pub vault_ctoken: Account<'info, TokenAccount>,

    #[account(
        mut,
        token::mint = vault.usdc_mint,
        token::authority = user
    )]
    pub user_usdc: Account<'info, TokenAccount>,

    #[account(
        mut,
        token::mint = share_mint,
        token::authority = user
    )]
    pub user_shares: Account<'info, TokenAccount>,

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
    /// CHECK: Scope prices feed pinned on the reserve.
    pub scope_prices: UncheckedAccount<'info>,
    /// CHECK: instructions sysvar required by klend CPIs.
    #[account(address = klend_interface::SYSVAR_INSTRUCTIONS_ID)]
    pub instructions_sysvar: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

impl<'info> UserVault<'info> {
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

    fn refresh_and_total_assets(&self) -> Result<(u64, u64)> {
        let kamino = self.kamino();
        validate_kamino_accounts(&kamino)?;
        refresh_reserve_cpi(&kamino)?;
        let reserve = load_reserve_view(&self.reserve.to_account_info())?;
        let idle = self.vault_usdc.amount;
        let ctoken_assets = ctoken_value(&reserve, self.vault_ctoken.amount)?;
        Ok((total_assets(idle, ctoken_assets)?, self.share_mint.supply))
    }
}

pub fn deposit(ctx: Context<UserVault>, assets: u64, min_shares_out: u64) -> Result<()> {
    require!(!ctx.accounts.vault.paused, VaultError::VaultPaused);
    require!(assets > 0, VaultError::ZeroAmount);
    require_keys_eq!(
        ctx.accounts.user_usdc.owner,
        ctx.accounts.user.key(),
        VaultError::InvalidTokenAccount
    );

    let (assets_before, shares_before) = ctx.accounts.refresh_and_total_assets()?;
    let reserve = load_reserve_view(&ctx.accounts.reserve.to_account_info())?;
    let kamino_value = ctoken_value(&reserve, ctx.accounts.vault_ctoken.amount)?;
    let tracked_value = ctoken_value(&reserve, ctx.accounts.vault.last_ctoken_amount)?;
    realize_kamino(
        &mut ctx.accounts.vault,
        ctx.accounts.vault_ctoken.amount,
        kamino_value,
        tracked_value,
        assets_before,
    )?;
    let projected = assets_before
        .checked_add(assets)
        .ok_or(VaultError::MathOverflow)?;
    require!(
        projected <= ctx.accounts.vault.deposit_cap,
        VaultError::DepositCapExceeded
    );

    // Inception is the dead-share supply left by initialize, not accounted assets.
    if shares_before == DEAD_SHARES {
        require!(assets >= MIN_FIRST_DEPOSIT, VaultError::FirstDepositTooSmall);
    }
    // At inception only dead shares exist, so donated idle USDC is ignored.
    // Later deposits price against real assets and the live share supply.
    let priced_assets = if shares_before == DEAD_SHARES { 0 } else { assets_before };
    let shares = convert_to_shares(assets, priced_assets, shares_before)?;
    require!(shares > 0, VaultError::ZeroShares);
    require!(shares >= min_shares_out, VaultError::SlippageExceeded);

    token::transfer(
        CpiContext::new(
            ctx.accounts.token_program.key(),
            Transfer {
                from: ctx.accounts.user_usdc.to_account_info(),
                to: ctx.accounts.vault_usdc.to_account_info(),
                authority: ctx.accounts.user.to_account_info(),
            },
        ),
        assets,
    )?;

    let seeds: &[&[u8]] = &[
        AUTHORITY_SEED,
        ctx.accounts.vault.usdc_mint.as_ref(),
        &[ctx.accounts.vault.authority_bump],
    ];
    token::mint_to(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            MintTo {
                mint: ctx.accounts.share_mint.to_account_info(),
                to: ctx.accounts.user_shares.to_account_info(),
                authority: ctx.accounts.vault_authority.to_account_info(),
            },
            &[seeds],
        ),
        shares,
    )?;

    let accounted_before = ctx.accounts.vault.accounted_assets;
    ctx.accounts.vault.accounted_assets = accounted_before
        .checked_add(assets)
        .ok_or(VaultError::MathOverflow)?;
    clamp_accounted(&mut ctx.accounts.vault, projected);
    let now = Clock::get()?.unix_timestamp;
    let observed = crate::rebalance::observe_tvl(
        now,
        crate::rebalance::WindowState {
            start_ts: ctx.accounts.vault.window_start_ts,
            moved: ctx.accounts.vault.window_moved,
            last_rebalance_ts: ctx.accounts.vault.last_rebalance_ts,
            tvl_snapshot: ctx.accounts.vault.window_tvl_snapshot,
            last_observed_tvl: ctx.accounts.vault.last_observed_tvl,
        },
        accounted_before,
        ctx.accounts.vault.accounted_assets,
    )?;
    ctx.accounts.vault.window_start_ts = observed.start_ts;
    ctx.accounts.vault.window_moved = observed.moved;
    ctx.accounts.vault.window_tvl_snapshot = observed.tvl_snapshot;
    ctx.accounts.vault.last_observed_tvl = observed.last_observed_tvl;

    emit!(DepositEvent {
        vault: ctx.accounts.vault.key(),
        user: ctx.accounts.user.key(),
        assets,
        shares,
        total_assets: projected,
    });
    Ok(())
}

fn observe_after_exit(vault: &mut Account<Vault>, tvl_before: u64, tvl_after: u64) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let observed = crate::rebalance::observe_tvl(
        now,
        crate::rebalance::WindowState {
            start_ts: vault.window_start_ts,
            moved: vault.window_moved,
            last_rebalance_ts: vault.last_rebalance_ts,
            tvl_snapshot: vault.window_tvl_snapshot,
            last_observed_tvl: vault.last_observed_tvl,
        },
        tvl_before,
        tvl_after,
    )?;
    vault.window_start_ts = observed.start_ts;
    vault.window_moved = observed.moved;
    vault.window_tvl_snapshot = observed.tvl_snapshot;
    vault.last_observed_tvl = observed.last_observed_tvl;
    Ok(())
}

fn ensure_idle(
    ctx: &mut Context<UserVault>,
    needed: u64,
) -> Result<()> {
    ctx.accounts.vault_usdc.reload()?;
    if ctx.accounts.vault_usdc.amount >= needed {
        return Ok(());
    }
    let shortfall = needed
        .checked_sub(ctx.accounts.vault_usdc.amount)
        .ok_or(VaultError::MathOverflow)?;
    let kamino = ctx.accounts.kamino();
    refresh_reserve_cpi(&kamino)?;
    let reserve = load_reserve_view(&ctx.accounts.reserve.to_account_info())?;
    require!(
        crate::kamino::freely_available_liquidity(&reserve)? >= shortfall,
        VaultError::KaminoLiquidityShortfall
    );
    ctx.accounts.vault_ctoken.reload()?;
    let ctokens = ctokens_for_liquidity(&reserve, shortfall, ctx.accounts.vault_ctoken.amount)?;
    require!(ctokens > 0, VaultError::InsufficientVaultAssets);
    let seeds: &[&[u8]] = &[
        AUTHORITY_SEED,
        ctx.accounts.vault.usdc_mint.as_ref(),
        &[ctx.accounts.vault.authority_bump],
    ];
    redeem_ctokens_cpi(&kamino, ctokens, &[seeds])?;
    ctx.accounts.vault_usdc.reload()?;
    require!(
        ctx.accounts.vault_usdc.amount >= needed,
        VaultError::KaminoLiquidityShortfall
    );
    Ok(())
}

pub(crate) fn clamp_accounted(vault: &mut Vault, real_assets: u64) {
    if vault.accounted_assets > real_assets {
        vault.accounted_assets = real_assets;
    }
}

pub(crate) fn realize_kamino(
    vault: &mut Vault,
    ctoken_amount: u64,
    kamino_value: u64,
    tracked_kamino_value: u64,
    real_assets: u64,
) -> Result<()> {
    // A larger balance is an outside donation. Credit only the mark move on
    // the cTokens that were already tracked. The donated tokens themselves
    // are not yield. A smaller outside balance credits nothing.
    let observed = if ctoken_amount == vault.last_ctoken_amount {
        Some(kamino_value)
    } else if ctoken_amount > vault.last_ctoken_amount && vault.last_ctoken_amount > 0 {
        Some(tracked_kamino_value)
    } else {
        None
    };
    if let Some(current) = observed {
        if current > vault.last_kamino_value {
            let gain = current - vault.last_kamino_value;
            vault.accounted_assets = vault
                .accounted_assets
                .checked_add(gain)
                .ok_or(VaultError::MathOverflow)?;
        } else if current < vault.last_kamino_value {
            let loss = vault.last_kamino_value - current;
            vault.accounted_assets = vault.accounted_assets.saturating_sub(loss);
        }
    }
    vault.last_kamino_value = kamino_value;
    vault.last_ctoken_amount = ctoken_amount;
    clamp_accounted(vault, real_assets);
    Ok(())
}

/// Record the post-CPI cToken position after the mark was realized on the
/// previous balance. A later instruction can then see a mark move again.
pub(crate) fn sync_kamino_position(vault: &mut Vault, ctoken_amount: u64, kamino_value: u64) {
    vault.last_ctoken_amount = ctoken_amount;
    vault.last_kamino_value = kamino_value;
}

fn payout(
    ctx: &mut Context<UserVault>,
    shares: u64,
    assets: u64,
    min_assets_out: Option<u64>,
) -> Result<()> {
    if let Some(min_assets_out) = min_assets_out {
        require!(assets >= min_assets_out, VaultError::AssetsSlippageExceeded);
    }
    require!(
        ctx.accounts.user_usdc.owner == ctx.accounts.user.key(),
        VaultError::InvalidWithdrawDestination
    );
    // Realize the mark while the cToken balance still matches the last
    // observation. A liquidity redeem in ensure_idle changes that balance.
    ctx.accounts.vault_usdc.reload()?;
    ctx.accounts.vault_ctoken.reload()?;
    let reserve = load_reserve_view(&ctx.accounts.reserve.to_account_info())?;
    let kamino_before = ctoken_value(&reserve, ctx.accounts.vault_ctoken.amount)?;
    let tracked_before = ctoken_value(&reserve, ctx.accounts.vault.last_ctoken_amount)?;
    let real_before = total_assets(ctx.accounts.vault_usdc.amount, kamino_before)?;
    realize_kamino(
        &mut ctx.accounts.vault,
        ctx.accounts.vault_ctoken.amount,
        kamino_before,
        tracked_before,
        real_before,
    )?;
    ensure_idle(ctx, assets)?;

    token::burn(
        CpiContext::new(
            ctx.accounts.token_program.key(),
            Burn {
                mint: ctx.accounts.share_mint.to_account_info(),
                from: ctx.accounts.user_shares.to_account_info(),
                authority: ctx.accounts.user.to_account_info(),
            },
        ),
        shares,
    )?;

    let seeds: &[&[u8]] = &[
        AUTHORITY_SEED,
        ctx.accounts.vault.usdc_mint.as_ref(),
        &[ctx.accounts.vault.authority_bump],
    ];
    token::transfer(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            Transfer {
                from: ctx.accounts.vault_usdc.to_account_info(),
                to: ctx.accounts.user_usdc.to_account_info(),
                authority: ctx.accounts.vault_authority.to_account_info(),
            },
            &[seeds],
        ),
        assets,
    )?;

    ctx.accounts.share_mint.reload()?;
    ctx.accounts.vault_usdc.reload()?;
    ctx.accounts.vault_ctoken.reload()?;
    let reserve = load_reserve_view(&ctx.accounts.reserve.to_account_info())?;
    let remaining = total_assets(
        ctx.accounts.vault_usdc.amount,
        ctoken_value(&reserve, ctx.accounts.vault_ctoken.amount)?,
    )?;

    let kamino_value = ctoken_value(&reserve, ctx.accounts.vault_ctoken.amount)?;
    sync_kamino_position(
        &mut ctx.accounts.vault,
        ctx.accounts.vault_ctoken.amount,
        kamino_value,
    );
    ctx.accounts.vault.accounted_assets = ctx.accounts.vault.accounted_assets.saturating_sub(assets);
    clamp_accounted(&mut ctx.accounts.vault, remaining);
    let accounted_after = ctx.accounts.vault.accounted_assets;
    observe_after_exit(
        &mut ctx.accounts.vault,
        accounted_after.saturating_add(assets),
        accounted_after,
    )?;

    emit!(WithdrawEvent {
        vault: ctx.accounts.vault.key(),
        user: ctx.accounts.user.key(),
        assets,
        shares,
        total_assets: remaining,
    });
    Ok(())
}

pub fn redeem(mut ctx: Context<UserVault>, shares: u64, min_assets_out: u64) -> Result<()> {
    require!(shares > 0, VaultError::ZeroAmount);
    require!(
        ctx.accounts.user_shares.amount >= shares,
        VaultError::InsufficientShares
    );
    let (total, supply) = ctx.accounts.refresh_and_total_assets()?;
    let assets = convert_to_assets(shares, total, supply)?;
    require!(assets > 0, VaultError::ZeroAmount);
    payout(&mut ctx, shares, assets, Some(min_assets_out))
}

pub fn withdraw(mut ctx: Context<UserVault>, assets: u64, max_shares_in: u64) -> Result<()> {
    require!(assets > 0, VaultError::ZeroAmount);
    let (total, supply) = ctx.accounts.refresh_and_total_assets()?;
    require!(assets <= total, VaultError::InsufficientVaultAssets);
    let shares = convert_to_shares_up(assets, total, supply)?;
    require!(shares > 0, VaultError::ZeroAmount);
    require!(shares <= max_shares_in, VaultError::SlippageExceeded);
    require!(
        ctx.accounts.user_shares.amount >= shares,
        VaultError::InsufficientShares
    );
    payout(&mut ctx, shares, assets, None)
}
