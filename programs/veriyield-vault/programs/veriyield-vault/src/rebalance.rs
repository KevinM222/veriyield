//! Shared rebalance window math. Keeper, admin, and a future CRE receiver
//! all go through this accounting so none of them can bypass the caps.

use crate::constants::{BPS_DENOMINATOR, REBALANCE_CAP_BPS, REBALANCE_COOLDOWN_SECS, REBALANCE_WINDOW_SECS};
use crate::errors::VaultError;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WindowState {
    pub start_ts: i64,
    pub moved: u64,
    pub last_rebalance_ts: i64,
}

pub fn window_cap(total_assets: u64) -> Result<u64, VaultError> {
    let cap = (total_assets as u128)
        .checked_mul(REBALANCE_CAP_BPS as u128)
        .ok_or(VaultError::MathOverflow)?
        .checked_div(BPS_DENOMINATOR as u128)
        .ok_or(VaultError::MathOverflow)?;
    u64::try_from(cap).map_err(|_| VaultError::MathOverflow)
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

/// Apply one rebalance to the 24h window. The window starts on the first
/// move and resets once 24h have elapsed from that start.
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

    let mut start_ts = state.start_ts;
    let mut moved = state.moved;
    if start_ts == 0 || now.checked_sub(start_ts).ok_or(VaultError::MathOverflow)? >= REBALANCE_WINDOW_SECS
    {
        start_ts = now;
        moved = 0;
    }

    let next_moved = moved.checked_add(amount).ok_or(VaultError::MathOverflow)?;
    let cap = window_cap(total_assets)?;
    if next_moved > cap {
        return Err(VaultError::RebalanceCapExceeded);
    }

    Ok(WindowState {
        start_ts,
        moved: next_moved,
        last_rebalance_ts: now,
    })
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

    #[test]
    fn cap_is_twenty_five_percent() {
        assert_eq!(window_cap(10_000_000).unwrap(), 2_500_000);
        assert_eq!(window_cap(1).unwrap(), 0);
    }

    #[test]
    fn window_accumulates_until_cap() {
        let first = apply_window(
            1_000,
            WindowState {
                start_ts: 0,
                moved: 0,
                last_rebalance_ts: 0,
            },
            2_000_000,
            10_000_000,
        )
        .unwrap();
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
    fn window_resets_after_twenty_four_hours() {
        let first = apply_window(
            1_000,
            WindowState {
                start_ts: 0,
                moved: 0,
                last_rebalance_ts: 0,
            },
            2_500_000,
            10_000_000,
        )
        .unwrap();
        let reset = apply_window(1_000 + REBALANCE_WINDOW_SECS, first, 2_500_000, 10_000_000).unwrap();
        assert_eq!(reset.start_ts, 1_000 + REBALANCE_WINDOW_SECS);
        assert_eq!(reset.moved, 2_500_000);
    }

    #[test]
    fn cooldown_blocks_until_one_hour() {
        let first = apply_window(
            5_000,
            WindowState {
                start_ts: 0,
                moved: 0,
                last_rebalance_ts: 0,
            },
            1,
            10_000,
        )
        .unwrap();
        let err = apply_window(5_000 + REBALANCE_COOLDOWN_SECS - 1, first, 1, 10_000).unwrap_err();
        assert_eq!(err, VaultError::RebalanceCooldown);
        apply_window(5_000 + REBALANCE_COOLDOWN_SECS, first, 1, 10_000).unwrap();
    }

    proptest::proptest! {
        #[test]
        fn window_never_exceeds_cap_and_cooldown_holds(
            first in 1u64..1_000_000,
            second in 1u64..1_000_000,
            total in 1u64..10_000_000,
            gap in 0i64..200_000,
        ) {
            let start = WindowState { start_ts: 0, moved: 0, last_rebalance_ts: 0 };
            let Ok(after_first) = apply_window(10_000, start, first, total) else {
                return Ok(());
            };
            prop_assert!(after_first.moved <= window_cap(total).unwrap());
            let later = 10_000 + gap;
            match apply_window(later, after_first, second, total) {
                Ok(next) => {
                    prop_assert!(gap >= REBALANCE_COOLDOWN_SECS);
                    if later < after_first.start_ts + REBALANCE_WINDOW_SECS {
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
