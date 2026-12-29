# Solana USDC vault

This is the keeper-first Solana USDC vault. PR 1 added deposit, withdraw, shares, and Kamino supply. PR 2 adds the capped rebalance path. Later PRs add Squads plus timelock, the CRE receiver, app integration, fuzzing, devnet, and internal review.

The program lives in `programs/veriyield-vault`. It is not deployed. The checked-in program id is a local test id. The real id is chosen at deploy time after Kevin's go-ahead. Program keypairs stay gitignored.

## Instructions

| Instruction | Who | Notes |
| --- | --- | --- |
| `initialize_vault` | admin | Pins USDC mint, Kamino market and reserve, sets guardian and deposit cap, creates a classic SPL share mint with no freeze authority |
| `init_vault_ctoken` | admin | Creates the vault cToken account for the pinned reserve |
| `deposit` | user | USDC in, shares out, `min_shares_out` |
| `withdraw` | user | Exact assets out to the user's USDC account, `max_shares_in` |
| `redeem` | user | Burns shares for USDC to the user's account, `min_assets_out` |
| `keeper_rebalance` | keeper or admin | `direction` Invest or Divest, `amount` in USDC |
| `invest_idle` / `divest` | admin | Same capped path as `keeper_rebalance`. `divest` amount is USDC |
| `set_keeper` | admin | Sets the keeper. Adding a keeper will be timelocked in the Squads PR |
| `remove_keeper` | guardian or admin | Immediate emergency removal |
| `set_rebalance_limits` | admin | Per-call USDC max and minimum idle buffer |
| `pause` / `unpause` | guardian or admin / admin | Pause blocks deposits and invest. Divest and withdrawals stay open |
| `set_guardian` / `set_deposit_cap` | admin | Immediate until the timelock PR |

Callers must refresh Scope prices in the same transaction before deposit, withdraw, redeem, or rebalance. The program then CPIs `refresh_reserve` before reading the exchange rate or moving funds.

On every Kamino call the vault checks the passed liquidity supply vault, collateral mint, and Scope prices against both the pinned constants and the addresses stored in the reserve account. If Kamino migrates any of those accounts, the instruction fails closed.

## Rebalance caps

Keeper and admin calls share one window:

- At most 25% of current total assets per 24h window
- 1 hour cooldown between successful rebalances
- Per-call maximum set by the admin
- Invest must leave `min_idle_buffer` USDC idle
- Invest is blocked while paused; divest is allowed while paused

The window starts on the first successful rebalance and resets once 24 hours have elapsed from that start. `window_moved`, `window_start_ts`, and `last_rebalance_ts` live in vault state and use checked math.

## Internal rebalance function

`instructions::liquidity::rebalance` is the shared path. `keeper_rebalance`, `invest_idle`, `divest`, and a future CRE `on_report` should all call it. Do not add a second path that skips the caps.

Borsh report payload for a future Chainlink receiver:

| Field | Type | Notes |
| --- | --- | --- |
| `direction` | `u8` | `0` Invest, `1` Divest. Same encoding as `RebalanceDirection` |
| `amount` | `u64` little-endian | USDC amount for both directions |

Account list, in order, matching `KeeperRebalance`:

1. `caller` signer
2. `vault` writable PDA `[b"vault", usdc_mint]`
3. `vault_authority` PDA `[b"authority", usdc_mint]`
4. `vault_usdc` writable PDA `[b"vault-usdc", usdc_mint]`
5. `vault_ctoken` writable PDA `[b"vault-ctoken", usdc_mint]`
6. `klend_program`
7. `reserve` writable, pinned USDC reserve
8. `lending_market` pinned main market
9. `lending_market_authority`
10. `liquidity_mint` USDC
11. `liquidity_supply` writable
12. `collateral_mint` writable
13. `scope_prices`
14. `instructions_sysvar`
15. `token_program`

The CRE receiver is not in this PR. When it lands, it should authorize the forwarder, decode the payload above, and call `rebalance`.

## Share math

Total assets = idle USDC + vault cTokens valued at the refreshed reserve rate.

Shares use an ERC-4626 virtual offset (`10^3` virtual shares and `1` virtual asset). Deposits round shares down. Redemptions round assets down. Withdrawals round shares burned up. Zero amounts are rejected.

## How to run

```bash
npm run build:vault
npm run test:vault
```

`test:vault` builds the program, runs the Rust unit tests, then runs LiteSVM fork tests in `tests/vault/vaultFork.test.mjs`. `npm test` does not run the vault suite.

## Later PRs

1. Squads multisig, timelock, and upgrade-authority transfer
2. CRE receiver
3. App integration
4. Sequence fuzzing
5. Devnet rehearsal
6. Internal security review

## Known limitations

- Adding a keeper is not timelocked yet.
- Guardian, cap, and rebalance-limit changes are not timelocked yet.
- The 24h cap uses a window that starts on the first move and resets after 24h, not a sliding log of every transfer.
- One pinned Kamino reserve.
- No vault fees.
- The local program id is not the deploy id.
