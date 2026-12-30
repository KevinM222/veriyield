//! Original Kamino CPI helpers. Instruction bytes come from the pinned
//! `klend-interface` crate. kVault source is BUSL and is not copied.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::program::invoke_signed;
use klend_interface::{
    instructions::{
        deposit::{deposit_reserve_liquidity, DepositReserveLiquidityAccounts},
        refresh::{refresh_reserve, RefreshReserveAccounts},
        withdraw::{redeem_reserve_collateral, RedeemReserveCollateralAccounts},
    },
    pda,
    state::{from_account_data, Reserve},
};

use crate::constants::*;
use crate::errors::VaultError;
use crate::math::{ctokens_to_liquidity, liquidity_to_ctokens_up, reserve_total_liquidity};

/// Compact view of the fields this vault needs. The full `Reserve` account is
/// 8616 bytes and must not be copied onto the SBF stack.
#[derive(Clone, Copy)]
pub struct ReserveView {
    pub available_liquidity: u64,
    pub queued_collateral: u64,
    pub scope_price_index: u16,
    pub borrowed_sf: u128,
    pub protocol_fees_sf: u128,
    pub referrer_fees_sf: u128,
    pub pending_referrer_fees_sf: u128,
    pub collateral_supply: u64,
}

pub struct KaminoAccounts<'info> {
    pub klend_program: AccountInfo<'info>,
    pub reserve: AccountInfo<'info>,
    pub lending_market: AccountInfo<'info>,
    pub lending_market_authority: AccountInfo<'info>,
    pub liquidity_mint: AccountInfo<'info>,
    pub liquidity_supply: AccountInfo<'info>,
    pub collateral_mint: AccountInfo<'info>,
    pub vault_usdc: AccountInfo<'info>,
    pub vault_ctoken: AccountInfo<'info>,
    pub token_program: AccountInfo<'info>,
    pub instructions_sysvar: AccountInfo<'info>,
    pub scope_prices: AccountInfo<'info>,
    pub vault_authority: AccountInfo<'info>,
}

fn reserve_view(reserve: &Reserve) -> ReserveView {
    ReserveView {
        available_liquidity: reserve.available_liquidity(),
        queued_collateral: reserve.withdraw_queue.queued_collateral_amount,
        scope_price_index: reserve.config.token_info.scope_configuration.price_chain[0],
        borrowed_sf: reserve.borrowed_amount(),
        protocol_fees_sf: reserve.accumulated_protocol_fees(),
        referrer_fees_sf: reserve.accumulated_referrer_fees(),
        pending_referrer_fees_sf: u128::from(reserve.liquidity.pending_referrer_fees_sf),
        collateral_supply: reserve.collateral_total_supply(),
    }
}

pub fn validate_kamino_accounts(accounts: &KaminoAccounts) -> Result<ReserveView> {
    require_keys_eq!(
        accounts.klend_program.key(),
        KLEND_PROGRAM_ID,
        VaultError::InvalidKlendProgram
    );
    require_keys_eq!(
        accounts.reserve.key(),
        KAMINO_USDC_RESERVE,
        VaultError::InvalidReserve
    );
    require_keys_eq!(
        accounts.lending_market.key(),
        KAMINO_MAIN_MARKET,
        VaultError::InvalidMarket
    );
    require_keys_eq!(
        accounts.liquidity_mint.key(),
        USDC_MINT,
        VaultError::InvalidMint
    );
    require_keys_eq!(
        accounts.lending_market_authority.key(),
        KAMINO_MARKET_AUTHORITY,
        VaultError::InvalidKaminoAccount
    );
    require_keys_eq!(
        accounts.liquidity_supply.key(),
        USDC_LIQUIDITY_SUPPLY,
        VaultError::InvalidKaminoAccount
    );
    require_keys_eq!(
        accounts.collateral_mint.key(),
        USDC_COLLATERAL_MINT,
        VaultError::InvalidKaminoAccount
    );
    require_keys_eq!(
        *accounts.reserve.owner,
        KLEND_PROGRAM_ID,
        VaultError::InvalidReserve
    );
    require_keys_eq!(
        *accounts.lending_market.owner,
        KLEND_PROGRAM_ID,
        VaultError::InvalidMarket
    );

    let (expected_authority, _) =
        pda::lending_market_authority(&KLEND_PROGRAM_ID, &KAMINO_MAIN_MARKET);
    require_keys_eq!(
        accounts.lending_market_authority.key(),
        expected_authority,
        VaultError::InvalidKaminoAccount
    );

    let data = accounts.reserve.try_borrow_data()?;
    let reserve = from_account_data::<Reserve>(&data).map_err(|_| VaultError::InvalidReserve)?;
    require_keys_eq!(
        reserve.lending_market,
        KAMINO_MAIN_MARKET,
        VaultError::InvalidMarket
    );
    require_keys_eq!(
        reserve.liquidity.mint_pubkey,
        USDC_MINT,
        VaultError::InvalidMint
    );
    // Fail closed if Kamino migrates these accounts: the live reserve data
    // must still name the pinned supply vault, collateral mint, and Scope feed.
    require_keys_eq!(
        reserve.liquidity.supply_vault,
        USDC_LIQUIDITY_SUPPLY,
        VaultError::InvalidKaminoAccount
    );
    require_keys_eq!(
        reserve.liquidity.supply_vault,
        accounts.liquidity_supply.key(),
        VaultError::InvalidKaminoAccount
    );
    require_keys_eq!(
        reserve.collateral.mint_pubkey,
        USDC_COLLATERAL_MINT,
        VaultError::InvalidKaminoAccount
    );
    require_keys_eq!(
        reserve.collateral.mint_pubkey,
        accounts.collateral_mint.key(),
        VaultError::InvalidKaminoAccount
    );
    require_keys_eq!(
        reserve.config.token_info.scope_configuration.price_feed,
        SCOPE_PRICES,
        VaultError::InvalidScopePrices
    );
    require_keys_eq!(
        accounts.scope_prices.key(),
        reserve.config.token_info.scope_configuration.price_feed,
        VaultError::InvalidScopePrices
    );
    require_keys_eq!(
        accounts.scope_prices.key(),
        SCOPE_PRICES,
        VaultError::InvalidScopePrices
    );
    require_keys_eq!(
        *accounts.scope_prices.owner,
        SCOPE_PROGRAM_ID,
        VaultError::InvalidScopeAccount
    );
    require_keys_eq!(
        *accounts.liquidity_supply.owner,
        TOKEN_PROGRAM_ID,
        VaultError::InvalidKaminoAccount
    );
    let view = reserve_view(reserve);
    require_fresh_scope(&accounts.scope_prices, view.scope_price_index)?;
    Ok(view)
}

const TOKEN_PROGRAM_ID: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const SCOPE_PRICES_HEADER: usize = 8 + 32;
const DATED_PRICE_SIZE: usize = 56;

fn require_fresh_scope(scope_prices: &AccountInfo, index: u16) -> Result<()> {
    require!(index != u16::MAX, VaultError::InvalidScopePrices);
    let data = scope_prices.try_borrow_data()?;
    let offset = SCOPE_PRICES_HEADER
        .checked_add((index as usize).checked_mul(DATED_PRICE_SIZE).ok_or(VaultError::MathOverflow)?)
        .ok_or(VaultError::MathOverflow)?;
    require!(
        data.len() >= offset + DATED_PRICE_SIZE,
        VaultError::InvalidScopeAccount
    );
    let ts_offset = offset + 24;
    let updated = i64::from_le_bytes(data[ts_offset..ts_offset + 8].try_into().unwrap());
    let now = Clock::get()?.unix_timestamp;
    let age = now.checked_sub(updated).ok_or(VaultError::MathOverflow)?;
    require!(age >= 0 && age <= SCOPE_MAX_AGE_SECS, VaultError::StaleScopePrices);
    Ok(())
}

pub fn freely_available_liquidity(reserve: &ReserveView) -> Result<u64> {
    let queued = ctoken_value(reserve, reserve.queued_collateral)?;
    Ok(reserve.available_liquidity.saturating_sub(queued))
}

pub fn load_reserve_view(reserve_account: &AccountInfo) -> Result<ReserveView> {
    let data = reserve_account.try_borrow_data()?;
    let reserve = from_account_data::<Reserve>(&data).map_err(|_| VaultError::InvalidReserve)?;
    Ok(reserve_view(reserve))
}

pub fn refresh_reserve_cpi(accounts: &KaminoAccounts) -> Result<()> {
    let ix = refresh_reserve(RefreshReserveAccounts {
        reserve: accounts.reserve.key(),
        lending_market: accounts.lending_market.key(),
        scope_prices: Some(accounts.scope_prices.key()),
    });
    invoke_signed(
        &ix,
        &[
            accounts.reserve.clone(),
            accounts.lending_market.clone(),
            accounts.klend_program.clone(),
            accounts.klend_program.clone(),
            accounts.klend_program.clone(),
            accounts.scope_prices.clone(),
            accounts.klend_program.clone(),
        ],
        &[],
    )?;
    Ok(())
}

pub fn deposit_idle_cpi(
    accounts: &KaminoAccounts,
    liquidity_amount: u64,
    signer_seeds: &[&[&[u8]]],
) -> Result<()> {
    if liquidity_amount == 0 {
        return Ok(());
    }
    refresh_reserve_cpi(accounts)?;
    let ix = deposit_reserve_liquidity(
        DepositReserveLiquidityAccounts {
            owner: accounts.vault_authority.key(),
            reserve: accounts.reserve.key(),
            lending_market: accounts.lending_market.key(),
            lending_market_authority: accounts.lending_market_authority.key(),
            reserve_liquidity_mint: accounts.liquidity_mint.key(),
            reserve_liquidity_supply: accounts.liquidity_supply.key(),
            reserve_collateral_mint: accounts.collateral_mint.key(),
            user_source_liquidity: accounts.vault_usdc.key(),
            user_destination_collateral: accounts.vault_ctoken.key(),
            liquidity_token_program: accounts.token_program.key(),
        },
        liquidity_amount,
    );
    invoke_signed(
        &ix,
        &[
            accounts.vault_authority.clone(),
            accounts.reserve.clone(),
            accounts.lending_market.clone(),
            accounts.lending_market_authority.clone(),
            accounts.liquidity_mint.clone(),
            accounts.liquidity_supply.clone(),
            accounts.collateral_mint.clone(),
            accounts.vault_usdc.clone(),
            accounts.vault_ctoken.clone(),
            accounts.token_program.clone(),
            accounts.token_program.clone(),
            accounts.instructions_sysvar.clone(),
            accounts.klend_program.clone(),
        ],
        signer_seeds,
    )?;
    Ok(())
}

pub fn redeem_ctokens_cpi(
    accounts: &KaminoAccounts,
    collateral_amount: u64,
    signer_seeds: &[&[&[u8]]],
) -> Result<()> {
    if collateral_amount == 0 {
        return Ok(());
    }
    refresh_reserve_cpi(accounts)?;
    let reserve = load_reserve_view(&accounts.reserve)?;
    require!(
        freely_available_liquidity(&reserve)? >= 1,
        VaultError::KaminoLiquidityShortfall
    );
    let ix = redeem_reserve_collateral(
        RedeemReserveCollateralAccounts {
            owner: accounts.vault_authority.key(),
            lending_market: accounts.lending_market.key(),
            reserve: accounts.reserve.key(),
            lending_market_authority: accounts.lending_market_authority.key(),
            reserve_liquidity_mint: accounts.liquidity_mint.key(),
            reserve_collateral_mint: accounts.collateral_mint.key(),
            reserve_liquidity_supply: accounts.liquidity_supply.key(),
            user_source_collateral: accounts.vault_ctoken.key(),
            user_destination_liquidity: accounts.vault_usdc.key(),
            liquidity_token_program: accounts.token_program.key(),
        },
        collateral_amount,
    );
    invoke_signed(
        &ix,
        &[
            accounts.vault_authority.clone(),
            accounts.lending_market.clone(),
            accounts.reserve.clone(),
            accounts.lending_market_authority.clone(),
            accounts.liquidity_mint.clone(),
            accounts.collateral_mint.clone(),
            accounts.liquidity_supply.clone(),
            accounts.vault_ctoken.clone(),
            accounts.vault_usdc.clone(),
            accounts.token_program.clone(),
            accounts.token_program.clone(),
            accounts.instructions_sysvar.clone(),
            accounts.klend_program.clone(),
        ],
        signer_seeds,
    )
    ?;
    Ok(())
}

pub fn ctoken_value(reserve: &ReserveView, ctoken_balance: u64) -> Result<u64> {
    let total = reserve_total_liquidity(
        reserve.available_liquidity,
        reserve.borrowed_sf,
        reserve.protocol_fees_sf,
        reserve.referrer_fees_sf,
        reserve.pending_referrer_fees_sf,
    )?;
    Ok(ctokens_to_liquidity(
        ctoken_balance,
        total,
        reserve.collateral_supply,
    )?)
}

pub fn ctokens_needed_for_liquidity(reserve: &ReserveView, liquidity: u64) -> Result<u64> {
    let total = reserve_total_liquidity(
        reserve.available_liquidity,
        reserve.borrowed_sf,
        reserve.protocol_fees_sf,
        reserve.referrer_fees_sf,
        reserve.pending_referrer_fees_sf,
    )?;
    Ok(liquidity_to_ctokens_up(
        liquidity,
        total,
        reserve.collateral_supply,
    )?)
}

pub fn ctokens_for_liquidity(
    reserve: &ReserveView,
    liquidity: u64,
    available_ctokens: u64,
) -> Result<u64> {
    let needed = ctokens_needed_for_liquidity(reserve, liquidity)?;
    require!(
        needed > 0 && needed <= available_ctokens,
        VaultError::InsufficientVaultAssets
    );
    Ok(needed)
}
