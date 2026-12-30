//! Shared rebalance window math. Keeper, admin, and a future CRE receiver
//! all go through this accounting so none of them can bypass the caps.

use crate::constants::{BPS_DENOMINATOR, REBALANCE_CAP_BPS, REBALANCE_COOLDOWN_SECS, REBALANCE_WINDOW_SECS};
use crate::errors::VaultError;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WindowState {
    pub start_ts: i64,
    pub moved: u64,
    pub last_rebalance_ts: i64,
    pub tvl_snapshot: u64,
    pub last_observed_tvl: u64,
}

pub fn window_cap(total_assets: u64) -> Result<u64, VaultError> {
    let cap = (total_assets as u128)
        .checked_mul(REBALANCE_CAP_BPS as u128)
        .ok_or(VaultError::MathOverflow)?
        .checked_div(BPS_DENOMINATOR as u128)
        .ok_or(VaultError::MathOverflow)?;
    let cap = u64::try_from(cap).map_err(|_| VaultError::MathOverflow)?;
    if cap == 0 && total_assets > 0 {
        return Ok(1);
    }
    Ok(cap)
}

pub fn cooldown_ready(now: i64, last_rebalance_ts: i64) -> Result<(), VaultError> {
    if last_rebalance_ts == 0 {
        return Ok(());
    }
    let elapsed = now
        .checked_sub(last_rebalance_ts)
        .ok_or(VaultError::MathOverflow)?;
    if elapsed < REBALANCE_COOLDOWN_SECS {
        return Err(VaultError::RebalanceCooldown);
    }
    Ok(())
}

fn window_expired(now: i64, state: WindowState) -> Result<bool, VaultError> {
    if state.start_ts == 0 {
        return Ok(true);
    }
    // A new window cannot start until 24h after the previous window's last move.
    let anchor = if state.last_rebalance_ts == 0 {
        state.start_ts
    } else {
        state.last_rebalance_ts
    };
    Ok(now.checked_sub(anchor).ok_or(VaultError::MathOverflow)? >= REBALANCE_WINDOW_SECS)
}

/// Open a window and snapshot TVL before a deposit or donation can inflate it.
pub fn observe_tvl(now: i64, mut state: WindowState, tvl_before: u64, tvl_after: u64) -> Result<WindowState, VaultError> {
    if window_expired(now, state)? {
        state.start_ts = now;
        state.moved = 0;
        // Snapshot the last observed accounted assets. A deposit that opens a
        // new window must not size the cap from the deposit itself. The first
        // observation has no prior accounted assets, so it uses the deposit.
        state.tvl_snapshot = if state.last_observed_tvl > 0 {
            state.last_observed_tvl
        } else {
            tvl_before
        };
        if state.tvl_snapshot == 0 {
            state.tvl_snapshot = tvl_after;
        }
    }
    state.last_observed_tvl = tvl_after;
    Ok(state)
}

/// Apply one rebalance. The cap uses min(window snapshot, live TVL).
pub fn apply_window(
    now: i64,
    state: WindowState,
    amount: u64,
    total_assets: u64,
) -> Result<WindowState, VaultError> {
    if amount == 0 {
        return Err(VaultError::ZeroAmount);
    }
    cooldown_ready(now, state.last_rebalance_ts)?;

    let mut next = state;
    if window_expired(now, state)? {
        next.start_ts = now;
        next.moved = 0;
        // Do not size a window from live TVL that no vault instruction has
        // observed. A donation into an empty vault must not raise the cap.
        next.tvl_snapshot = state.last_observed_tvl;
    }

    let next_moved = next.moved.checked_add(amount).ok_or(VaultError::MathOverflow)?;
    // Caller passes min(accounted assets, live real TVL). The snapshot is
    // the other cap input, so the base is min(snapshot, accounted, live TVL).
    let cap_base = next.tvl_snapshot.min(total_assets);
    let cap = window_cap(cap_base)?;
    if next_moved > cap {
        return Err(VaultError::RebalanceCapExceeded);
    }

    next.moved = next_moved;
    next.last_rebalance_ts = now;
    next.last_observed_tvl = total_assets;
    Ok(next)
}

pub fn invest_leaves_buffer(idle: u64, amount: u64, min_idle_buffer: u64) -> Result<(), VaultError> {
    let remaining = idle.checked_sub(amount).ok_or(VaultError::InsufficientVaultAssets)?;
    if remaining < min_idle_buffer {
        return Err(VaultError::IdleBufferBreached);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    fn empty() -> WindowState {
        WindowState {
            start_ts: 0,
            moved: 0,
            last_rebalance_ts: 0,
            tvl_snapshot: 0,
            last_observed_tvl: 0,
        }
    }

    #[test]
    fn cap_is_twenty_five_percent() {
        assert_eq!(window_cap(10_000_000).unwrap(), 2_500_000);
        assert_eq!(window_cap(1).unwrap(), 1);
    }

    #[test]
    fn window_accumulates_until_cap() {
        let opened = observe_tvl(1_000, empty(), 0, 10_000_000).unwrap();
        let first = apply_window(1_000, opened, 2_000_000, 10_000_000).unwrap();
        assert_eq!(first.moved, 2_000_000);
        let second = apply_window(1_000 + REBALANCE_COOLDOWN_SECS, first, 500_000, 10_000_000).unwrap();
        assert_eq!(second.moved, 2_500_000);
        let err = apply_window(
            1_000 + 2 * REBALANCE_COOLDOWN_SECS,
            second,
            1,
            10_000_000,
        )
        .unwrap_err();
        assert_eq!(err, VaultError::RebalanceCapExceeded);
    }

    #[test]
    fn window_reset_waits_for_twenty_four_hours_after_the_last_move() {
        let opened = observe_tvl(1_000, empty(), 0, 10_000_000).unwrap();
        let first = apply_window(1_000, opened, 2_500_000, 10_000_000).unwrap();
        let too_soon = apply_window(1_000 + REBALANCE_WINDOW_SECS - 1, first, 1, 10_000_000).unwrap_err();
        assert_eq!(too_soon, VaultError::RebalanceCapExceeded);
        let reset = apply_window(1_000 + REBALANCE_WINDOW_SECS, first, 2_500_000, 10_000_000).unwrap();
        assert_eq!(reset.moved, 2_500_000);
    }

    #[test]
    fn unobserved_live_tvl_cannot_open_a_rebalance_window() {
        let err = apply_window(1_000, empty(), 1, 9_000_000).unwrap_err();
        assert_eq!(err, VaultError::RebalanceCapExceeded);
    }

    #[test]
    fn deposit_sandwich_cannot_raise_the_window_cap() {
        let opened = observe_tvl(1_000, empty(), 0, 1_000_000).unwrap();
        let inflated = observe_tvl(1_100, opened, 1_000_000, 10_000_000).unwrap();
        assert_eq!(inflated.tvl_snapshot, 1_000_000);
        let err = apply_window(1_100, inflated, 2_500_000, 10_000_000).unwrap_err();
        assert_eq!(err, VaultError::RebalanceCapExceeded);
        apply_window(1_100, inflated, 250_000, 10_000_000).unwrap();
    }

    #[test]
    fn cooldown_blocks_until_one_hour() {
        let opened = observe_tvl(5_000, empty(), 0, 10_000).unwrap();
        let first = apply_window(5_000, opened, 1, 10_000).unwrap();
        let err = apply_window(5_000 + REBALANCE_COOLDOWN_SECS - 1, first, 1, 10_000).unwrap_err();
        assert_eq!(err, VaultError::RebalanceCooldown);
        apply_window(5_000 + REBALANCE_COOLDOWN_SECS, first, 1, 10_000).unwrap();
    }

    proptest::proptest! {
        #[test]
        fn window_never_exceeds_cap_and_cooldown_holds(
            first in 1u64..1_000_000,
            second in 1u64..1_000_000,
            total in 4u64..10_000_000,
            gap in 0i64..200_000,
        ) {
            let opened = observe_tvl(10_000, empty(), 0, total).unwrap();
            let Ok(after_first) = apply_window(10_000, opened, first, total) else {
                return Ok(());
            };
            prop_assert!(after_first.moved <= window_cap(total).unwrap());
            let later = 10_000 + gap;
            match apply_window(later, after_first, second, total) {
                Ok(next) => {
                    prop_assert!(gap >= REBALANCE_COOLDOWN_SECS);
                    if later < after_first.last_rebalance_ts + REBALANCE_WINDOW_SECS {
                        prop_assert!(next.moved <= window_cap(total).unwrap());
                    }
                }
                Err(VaultError::RebalanceCooldown) => {
                    prop_assert!(gap < REBALANCE_COOLDOWN_SECS);
                }
                Err(VaultError::RebalanceCapExceeded) => {
                    prop_assert!(gap >= REBALANCE_COOLDOWN_SECS);
                }
                Err(other) => prop_assert!(false, "unexpected {other:?}"),
            }
        }
    }

    #[test]
    fn idle_buffer_is_enforced() {
        assert_eq!(
            invest_leaves_buffer(1_000, 400, 700),
            Err(VaultError::IdleBufferBreached)
        );
        invest_leaves_buffer(1_000, 300, 700).unwrap();
    }
}
