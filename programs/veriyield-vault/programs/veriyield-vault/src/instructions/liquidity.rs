use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::constants::*;
use crate::errors::VaultError;
use crate::events::RebalanceEvent;
use crate::kamino::{
    ctoken_value, ctokens_needed_for_liquidity, deposit_idle_cpi, load_reserve_view, redeem_ctokens_cpi,
    refresh_reserve_cpi, validate_kamino_accounts, KaminoAccounts,
};
use crate::rebalance::{apply_window, invest_leaves_buffer, WindowState};
use crate::state::Vault;

/// Borsh enum used by `keeper_rebalance` and the future CRE report payload.
/// Invest = 0, Divest = 1.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq)]
pub enum RebalanceDirection {
    Invest,
    Divest,
}

impl RebalanceDirection {
    pub fn as_u8(self) -> u8 {
        match self {
            Self::Invest => 0,
            Self::Divest => 1,
        }
    }
}

#[derive(Accounts)]
pub struct AdminLiquidity<'info> {
    pub admin: Signer<'info>,

    #[account(
        mut,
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
        token::authority = vault_authority,
        token::mint = USDC_COLLATERAL_MINT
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

/// Same account list as `AdminLiquidity`, except the signer is `caller`.
/// A future CRE `on_report` should reuse this list and call `rebalance`.
#[derive(Accounts)]
pub struct KeeperRebalance<'info> {
    pub caller: Signer<'info>,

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

pub struct RebalanceAccounts<'a, 'info> {
    pub vault: &'a mut Account<'info, Vault>,
    pub vault_usdc: &'a mut Account<'info, TokenAccount>,
    pub vault_ctoken: &'a mut Account<'info, TokenAccount>,
    pub kamino: KaminoAccounts<'info>,
}

impl<'info> AdminLiquidity<'info> {
    fn kamino(&self) -> KaminoAccounts<'info> {
        kamino_from(
            &self.klend_program,
            &self.reserve,
            &self.lending_market,
            &self.lending_market_authority,
            &self.liquidity_mint,
            &self.liquidity_supply,
            &self.collateral_mint,
            &self.vault_usdc,
            &self.vault_ctoken,
            &self.token_program,
            &self.instructions_sysvar,
            &self.scope_prices,
            &self.vault_authority,
        )
    }
}

impl<'info> KeeperRebalance<'info> {
    fn kamino(&self) -> KaminoAccounts<'info> {
        kamino_from(
            &self.klend_program,
            &self.reserve,
            &self.lending_market,
            &self.lending_market_authority,
            &self.liquidity_mint,
            &self.liquidity_supply,
            &self.collateral_mint,
            &self.vault_usdc,
            &self.vault_ctoken,
            &self.token_program,
            &self.instructions_sysvar,
            &self.scope_prices,
            &self.vault_authority,
        )
    }
}

fn kamino_from<'info>(
    klend_program: &UncheckedAccount<'info>,
    reserve: &UncheckedAccount<'info>,
    lending_market: &UncheckedAccount<'info>,
    lending_market_authority: &UncheckedAccount<'info>,
    liquidity_mint: &Account<'info, Mint>,
    liquidity_supply: &UncheckedAccount<'info>,
    collateral_mint: &UncheckedAccount<'info>,
    vault_usdc: &Account<'info, TokenAccount>,
    vault_ctoken: &Account<'info, TokenAccount>,
    token_program: &Program<'info, Token>,
    instructions_sysvar: &UncheckedAccount<'info>,
    scope_prices: &UncheckedAccount<'info>,
    vault_authority: &UncheckedAccount<'info>,
) -> KaminoAccounts<'info> {
    KaminoAccounts {
        klend_program: klend_program.to_account_info(),
        reserve: reserve.to_account_info(),
        lending_market: lending_market.to_account_info(),
        lending_market_authority: lending_market_authority.to_account_info(),
        liquidity_mint: liquidity_mint.to_account_info(),
        liquidity_supply: liquidity_supply.to_account_info(),
        collateral_mint: collateral_mint.to_account_info(),
        vault_usdc: vault_usdc.to_account_info(),
        vault_ctoken: vault_ctoken.to_account_info(),
        token_program: token_program.to_account_info(),
        instructions_sysvar: instructions_sysvar.to_account_info(),
        scope_prices: scope_prices.to_account_info(),
        vault_authority: vault_authority.to_account_info(),
    }
}

/// Shared rebalance path for the keeper, the admin fallback, `invest_idle`,
/// `divest`, and a future CRE receiver. `amount` is USDC for both directions.
pub fn rebalance(
    mut accounts: RebalanceAccounts<'_, '_>,
    caller: Pubkey,
    direction: RebalanceDirection,
    amount: u64,
) -> Result<()> {
    require!(amount > 0, VaultError::ZeroAmount);
    require!(
        accounts.vault.rebalance_max_per_call > 0,
        VaultError::InvalidRebalanceMax
    );
    require!(
        amount <= accounts.vault.rebalance_max_per_call,
        VaultError::RebalanceMaxExceeded
    );
    if direction == RebalanceDirection::Invest {
        require!(!accounts.vault.paused, VaultError::VaultPaused);
    }

    validate_kamino_accounts(&accounts.kamino)?;
    refresh_reserve_cpi(&accounts.kamino)?;
    accounts.vault_usdc.reload()?;
    accounts.vault_ctoken.reload()?;
    let reserve = load_reserve_view(&accounts.kamino.reserve)?;
    let kamino_value = ctoken_value(&reserve, accounts.vault_ctoken.amount)?;
    let tracked_value = ctoken_value(&reserve, accounts.vault.last_ctoken_amount)?;
    let real_assets = crate::math::total_assets(accounts.vault_usdc.amount, kamino_value)?;
    crate::instructions::user::realize_kamino(
        &mut accounts.vault,
        accounts.vault_ctoken.amount,
        kamino_value,
        tracked_value,
        real_assets,
    )?;
    let assets = accounts.vault.accounted_assets.min(real_assets);

    let now = Clock::get()?.unix_timestamp;
    let next = apply_window(
        now,
        WindowState {
            start_ts: accounts.vault.window_start_ts,
            moved: accounts.vault.window_moved,
            last_rebalance_ts: accounts.vault.last_rebalance_ts,
            tvl_snapshot: accounts.vault.window_tvl_snapshot,
            last_observed_tvl: accounts.vault.last_observed_tvl,
        },
        amount,
        assets,
    )?;

    let seeds: &[&[u8]] = &[
        AUTHORITY_SEED,
        accounts.vault.usdc_mint.as_ref(),
        &[accounts.vault.authority_bump],
    ];

    match direction {
        RebalanceDirection::Invest => {
            invest_leaves_buffer(
                accounts.vault_usdc.amount,
                amount,
                accounts.vault.min_idle_buffer,
            )?;
            deposit_idle_cpi(&accounts.kamino, amount, &[seeds])?;
        }
        RebalanceDirection::Divest => {
            // Fail closed: a divest larger than the supplied position must not
            // redeem the remainder and still count the full request.
            let ctokens = ctokens_needed_for_liquidity(&reserve, amount)?;
            require!(
                ctokens > 0 && ctokens <= accounts.vault_ctoken.amount,
                VaultError::InsufficientVaultAssets
            );
            redeem_ctokens_cpi(&accounts.kamino, ctokens, &[seeds])?;
        }
    }

    accounts.vault_usdc.reload()?;
    accounts.vault_ctoken.reload()?;
    let reserve = load_reserve_view(&accounts.kamino.reserve)?;
    let kamino_after = ctoken_value(&reserve, accounts.vault_ctoken.amount)?;
    let real_after = crate::math::total_assets(accounts.vault_usdc.amount, kamino_after)?;
    crate::instructions::user::sync_kamino_position(
        &mut accounts.vault,
        accounts.vault_ctoken.amount,
        kamino_after,
    );
    crate::instructions::user::clamp_accounted(&mut accounts.vault, real_after);

    accounts.vault.window_start_ts = next.start_ts;
    accounts.vault.window_moved = next.moved;
    accounts.vault.last_rebalance_ts = next.last_rebalance_ts;
    accounts.vault.window_tvl_snapshot = next.tvl_snapshot;
    accounts.vault.last_observed_tvl = next.last_observed_tvl;

    if direction == RebalanceDirection::Invest {
        emit!(crate::events::InvestEvent {
            vault: accounts.vault.key(),
            admin: caller,
            assets: amount,
            invested: true,
        });
    }

    emit!(RebalanceEvent {
        vault: accounts.vault.key(),
        caller,
        direction: direction.as_u8(),
        amount,
        window_moved: next.moved,
        total_assets: assets,
    });
    Ok(())
}

fn require_keeper_or_admin(vault: &Vault, caller: Pubkey) -> Result<()> {
    let keeper_ok = vault.keeper != Pubkey::default() && caller == vault.keeper;
    require!(
        keeper_ok || caller == vault.admin,
        VaultError::UnauthorizedKeeper
    );
    Ok(())
}

pub fn keeper_rebalance(
    ctx: Context<KeeperRebalance>,
    direction: RebalanceDirection,
    amount: u64,
) -> Result<()> {
    require_keeper_or_admin(&ctx.accounts.vault, ctx.accounts.caller.key())?;
    let caller = ctx.accounts.caller.key();
    let kamino = ctx.accounts.kamino();
    rebalance(
        RebalanceAccounts {
            vault: &mut ctx.accounts.vault,
            vault_usdc: &mut ctx.accounts.vault_usdc,
            vault_ctoken: &mut ctx.accounts.vault_ctoken,
            kamino,
        },
        caller,
        direction,
        amount,
    )
}

/// Admin fallback. Routes through the same caps as `keeper_rebalance`.
pub fn invest_idle(ctx: Context<AdminLiquidity>, amount: u64) -> Result<()> {
    let caller = ctx.accounts.admin.key();
    let kamino = ctx.accounts.kamino();
    rebalance(
        RebalanceAccounts {
            vault: &mut ctx.accounts.vault,
            vault_usdc: &mut ctx.accounts.vault_usdc,
            vault_ctoken: &mut ctx.accounts.vault_ctoken,
            kamino,
        },
        caller,
        RebalanceDirection::Invest,
        amount,
    )
}

/// Admin fallback. `amount` is USDC to restore as idle liquidity.
/// Allowed while paused. Routes through the same caps as `keeper_rebalance`.
pub fn divest(ctx: Context<AdminLiquidity>, amount: u64) -> Result<()> {
    let caller = ctx.accounts.admin.key();
    let kamino = ctx.accounts.kamino();
    rebalance(
        RebalanceAccounts {
            vault: &mut ctx.accounts.vault,
            vault_usdc: &mut ctx.accounts.vault_usdc,
            vault_ctoken: &mut ctx.accounts.vault_ctoken,
            kamino,
        },
        caller,
        RebalanceDirection::Divest,
        amount,
    )
}
