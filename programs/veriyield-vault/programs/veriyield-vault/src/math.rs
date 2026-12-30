//! ERC-4626-style share math. Rounding favors the vault.

use crate::constants::{VIRTUAL_ASSETS, VIRTUAL_SHARES};
use crate::errors::VaultError;

pub fn convert_to_shares(
    assets: u64,
    total_assets: u64,
    total_shares: u64,
) -> Result<u64, VaultError> {
    if assets == 0 {
        return Err(VaultError::ZeroAmount);
    }
    let numerator = (assets as u128)
        .checked_mul(total_shares as u128 + VIRTUAL_SHARES as u128)
        .ok_or(VaultError::MathOverflow)?;
    let denominator = total_assets as u128 + VIRTUAL_ASSETS as u128;
    let shares = numerator
        .checked_div(denominator)
        .ok_or(VaultError::MathOverflow)?;
    u64::try_from(shares).map_err(|_| VaultError::MathOverflow)
}

pub fn convert_to_assets(
    shares: u64,
    total_assets: u64,
    total_shares: u64,
) -> Result<u64, VaultError> {
    if shares == 0 {
        return Err(VaultError::ZeroAmount);
    }
    let numerator = (shares as u128)
        .checked_mul(total_assets as u128 + VIRTUAL_ASSETS as u128)
        .ok_or(VaultError::MathOverflow)?;
    let denominator = total_shares as u128 + VIRTUAL_SHARES as u128;
    let assets = numerator
        .checked_div(denominator)
        .ok_or(VaultError::MathOverflow)?;
    u64::try_from(assets).map_err(|_| VaultError::MathOverflow)
}

/// Shares to burn for an exact asset withdrawal, rounded up.
pub fn convert_to_shares_up(
    assets: u64,
    total_assets: u64,
    total_shares: u64,
) -> Result<u64, VaultError> {
    if assets == 0 {
        return Err(VaultError::ZeroAmount);
    }
    let numerator = (assets as u128)
        .checked_mul(total_shares as u128 + VIRTUAL_SHARES as u128)
        .ok_or(VaultError::MathOverflow)?;
    let denominator = total_assets as u128 + VIRTUAL_ASSETS as u128;
    let shares = numerator
        .checked_add(denominator - 1)
        .ok_or(VaultError::MathOverflow)?
        .checked_div(denominator)
        .ok_or(VaultError::MathOverflow)?;
    u64::try_from(shares).map_err(|_| VaultError::MathOverflow)
}

pub fn sf_floor(value_sf: u128) -> u128 {
    value_sf >> crate::constants::FRACTION_BITS
}

/// Total reserve liquidity: available + borrowed - protocol/referrer/pending fees.
pub fn reserve_total_liquidity(
    available: u64,
    borrowed_sf: u128,
    protocol_fees_sf: u128,
    referrer_fees_sf: u128,
    pending_referrer_fees_sf: u128,
) -> Result<u64, VaultError> {
    let total = (available as u128)
        .checked_add(sf_floor(borrowed_sf))
        .ok_or(VaultError::MathOverflow)?
        .checked_sub(sf_floor(protocol_fees_sf))
        .ok_or(VaultError::MathOverflow)?
        .checked_sub(sf_floor(referrer_fees_sf))
        .ok_or(VaultError::MathOverflow)?
        .checked_sub(sf_floor(pending_referrer_fees_sf))
        .ok_or(VaultError::MathOverflow)?;
    u64::try_from(total).map_err(|_| VaultError::MathOverflow)
}

/// Value cTokens in underlying USDC, rounded down.
pub fn ctokens_to_liquidity(
    ctokens: u64,
    total_liquidity: u64,
    collateral_supply: u64,
) -> Result<u64, VaultError> {
    if ctokens == 0 {
        return Ok(0);
    }
    if collateral_supply == 0 || total_liquidity == 0 {
        return Ok(ctokens);
    }
    let liquidity = (ctokens as u128)
        .checked_mul(total_liquidity as u128)
        .ok_or(VaultError::MathOverflow)?
        .checked_div(collateral_supply as u128)
        .ok_or(VaultError::MathOverflow)?;
    u64::try_from(liquidity).map_err(|_| VaultError::MathOverflow)
}

/// cTokens needed to redeem `liquidity` USDC, rounded up.
pub fn liquidity_to_ctokens_up(
    liquidity: u64,
    total_liquidity: u64,
    collateral_supply: u64,
) -> Result<u64, VaultError> {
    if liquidity == 0 {
        return Ok(0);
    }
    if collateral_supply == 0 || total_liquidity == 0 {
        return Ok(liquidity);
    }
    let numerator = (liquidity as u128)
        .checked_mul(collateral_supply as u128)
        .ok_or(VaultError::MathOverflow)?;
    let denominator = total_liquidity as u128;
    let ctokens = numerator
        .checked_add(denominator - 1)
        .ok_or(VaultError::MathOverflow)?
        .checked_div(denominator)
        .ok_or(VaultError::MathOverflow)?;
    u64::try_from(ctokens).map_err(|_| VaultError::MathOverflow)
}

pub fn total_assets(idle_usdc: u64, ctoken_value: u64) -> Result<u64, VaultError> {
    idle_usdc
        .checked_add(ctoken_value)
        .ok_or(VaultError::MathOverflow)
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    #[test]
    fn first_deposit_uses_virtual_offset() {
        let shares = convert_to_shares(1_000_000, 0, 0).unwrap();
        assert_eq!(shares, 1_000_000 * VIRTUAL_SHARES);
    }

    #[test]
    fn rejects_zero_amounts() {
        assert_eq!(convert_to_shares(0, 0, 0), Err(VaultError::ZeroAmount));
        assert_eq!(convert_to_assets(0, 1, 1), Err(VaultError::ZeroAmount));
        assert_eq!(convert_to_shares_up(0, 1, 1), Err(VaultError::ZeroAmount));
    }

    #[test]
    fn deposit_rounds_shares_down() {
        let shares = convert_to_shares(1, 3, 3).unwrap();
        let assets_back = convert_to_assets(shares.max(1), 4, 3 + shares).unwrap_or(0);
        assert!(assets_back <= 1);
    }

    #[test]
    fn inflation_attack_cannot_zero_victim_shares() {
        // Attacker deposits 1 unit, donates 1_000_000, victim deposits 1_000_000.
        let attacker_shares = convert_to_shares(1, 0, 0).unwrap();
        let total_assets_after_donation = 1 + 1_000_000;
        let victim_shares =
            convert_to_shares(1_000_000, total_assets_after_donation, attacker_shares).unwrap();
        assert!(victim_shares > 0, "victim shares must not round to zero");
        let victim_assets = convert_to_assets(
            victim_shares,
            total_assets_after_donation + 1_000_000,
            attacker_shares + victim_shares,
        )
        .unwrap();
        assert!(
            victim_assets > 500_000,
            "victim should keep most of the deposit, got {victim_assets}"
        );
    }

    #[test]
    fn ctoken_valuation_rounds_down() {
        assert_eq!(ctokens_to_liquidity(10, 100, 50).unwrap(), 20);
        assert_eq!(liquidity_to_ctokens_up(20, 100, 50).unwrap(), 10);
        assert_eq!(liquidity_to_ctokens_up(21, 100, 50).unwrap(), 11);
    }

    proptest! {
        #[test]
        fn deposit_then_redeem_never_profits(
            assets in 1u64..1_000_000_000,
            total_assets in 0u64..1_000_000_000,
            total_shares in 0u64..1_000_000_000,
        ) {
            let shares = convert_to_shares(assets, total_assets, total_shares).unwrap();
            if shares == 0 {
                return Ok(());
            }
            let redeemed = convert_to_assets(
                shares,
                total_assets + assets,
                total_shares + shares,
            ).unwrap();
            prop_assert!(redeemed <= assets);
        }

        #[test]
        fn withdraw_round_trip_does_not_underpay_vault(
            assets in 1u64..1_000_000,
            total_assets in 1u64..1_000_000_000,
            total_shares in 1u64..1_000_000_000,
        ) {
            prop_assume!(assets <= total_assets);
            let shares = convert_to_shares_up(assets, total_assets, total_shares).unwrap();
            prop_assume!(shares > 0 && shares <= total_shares);
            let paid = convert_to_assets(shares, total_assets, total_shares).unwrap();
            prop_assert!(paid >= assets || paid + 1 >= assets);
        }

        #[test]
        fn convert_to_shares_and_assets_round_in_vault_favor(
            assets in 1u64..1_000_000,
            shares in 1u64..1_000_000,
            total_assets in 0u64..1_000_000_000,
            total_shares in 0u64..1_000_000_000,
        ) {
            let minted = convert_to_shares(assets, total_assets, total_shares).unwrap();
            if minted > 0 {
                let back = convert_to_assets(
                    minted,
                    total_assets + assets,
                    total_shares + minted,
                ).unwrap();
                prop_assert!(back <= assets);
            }
            let burned = convert_to_shares_up(assets.min(total_assets.max(1)), total_assets.max(1), total_shares.max(1)).unwrap();
            if burned > 0 && burned <= total_shares.max(1) {
                let paid = convert_to_assets(burned, total_assets.max(1), total_shares.max(1)).unwrap();
                prop_assert!(paid + 1 >= assets.min(total_assets.max(1)));
            }
            let redeemed = convert_to_assets(shares, total_assets.max(1), total_shares.max(shares)).unwrap();
            prop_assert!(redeemed <= total_assets.max(1) || total_shares == 0);
        }

        #[test]
        fn ctoken_conversions_round_trip_without_creating_value(
            ctokens in 1u64..1_000_000,
            liquidity in 1u64..1_000_000,
            total_liquidity in 1u64..1_000_000_000,
            collateral_supply in 1u64..1_000_000_000,
        ) {
            let valued = ctokens_to_liquidity(ctokens, total_liquidity, collateral_supply).unwrap();
            let needed = liquidity_to_ctokens_up(liquidity, total_liquidity, collateral_supply).unwrap();
            let covered = ctokens_to_liquidity(needed, total_liquidity, collateral_supply).unwrap();
            prop_assert!(covered >= liquidity || needed == u64::MAX);
            let needed_for_value = liquidity_to_ctokens_up(valued.max(1), total_liquidity, collateral_supply).unwrap();
            prop_assert!(needed_for_value <= ctokens || valued == 0);
        }

        #[test]
        fn share_price_rises_when_assets_increase(
            extra in 1u64..1_000_000,
            total_assets in 1u64..1_000_000,
            total_shares in 1u64..1_000_000,
        ) {
            let before = convert_to_assets(total_shares, total_assets, total_shares).unwrap();
            let after = convert_to_assets(total_shares, total_assets + extra, total_shares).unwrap();
            prop_assert!(after >= before);
        }
    }
}
