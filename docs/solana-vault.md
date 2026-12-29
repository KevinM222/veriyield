# Solana USDC vault (PR 1)

This is the first of seven planned PRs for a non-custodial Solana USDC vault. Launch uses keeper-first automation later; Chainlink CRE replaces the keeper after launch. The yield venue is Kamino Lend main-market USDC, supply-only.

The program lives in `programs/veriyield-vault`. It is not deployed. The checked-in program id is a local test id. The real id is chosen at deploy time after Kevin's go-ahead. Program keypairs stay gitignored.

## Instructions

| Instruction | Who | Notes |
| --- | --- | --- |
| `initialize_vault` | admin | Pins USDC mint, Kamino market and reserve, sets guardian and deposit cap, creates a classic SPL share mint with no freeze authority |
| `init_vault_ctoken` | admin | Creates the vault cToken account for the pinned reserve |
| `deposit` | user | USDC in, shares out, `min_shares_out` |
| `withdraw` | user | Exact assets out to the user's USDC account, `max_shares_in` |
| `redeem` | user | Burns shares for USDC to the user's account, `min_assets_out` |
| `invest_idle` | admin | Moves idle USDC into Kamino. Placeholder for the keeper PR |
| `divest` | admin | Redeems cTokens back to idle USDC. Placeholder for the keeper PR |
| `pause` / `unpause` | guardian or admin / admin | Pause blocks deposits and investing. Withdrawals stay open |
| `set_guardian` / `set_deposit_cap` | admin | Immediate in this PR. Timelock comes later |

Callers must refresh Scope prices in the same transaction before deposit, withdraw, redeem, invest, or divest. The program then CPIs `refresh_reserve` before reading the exchange rate or moving funds.

On every Kamino call the vault checks the passed liquidity supply vault, collateral mint, and Scope prices against both the pinned constants and the addresses stored in the reserve account. If Kamino migrates any of those accounts, the instruction fails closed.

## Share math

Total assets = idle USDC + vault cTokens valued at the refreshed reserve rate.

Shares use an ERC-4626 virtual offset (`10^3` virtual shares and `1` virtual asset). Deposits round shares down. Redemptions round assets down. Withdrawals round shares burned up. Zero amounts are rejected.

## How to run

Host unit and property tests do not need the SBF toolchain:

```bash
cd programs/veriyield-vault
cargo test -p veriyield-vault --lib
```

Build and the full vault suite:

```bash
npm run build:vault
npm run test:vault
```

`test:vault` builds the program, runs the Rust share-math tests, then runs LiteSVM fork tests in `tests/vault/vaultFork.test.mjs`. Those tests load the real klend, Scope, and token programs plus the main-market accounts in `tests/fixtures/kamino-fork`. `npm test` does not run the vault suite, so the existing JS CI path stays independent of the Rust toolchain.

Refresh fixtures only when needed:

```bash
SOLANA_RPC_URL=... npm run snapshot:kamino-fork
```

The snapshot script reads `SOLANA_RPC_URL` from the environment. Do not commit an RPC URL.

## Later PRs

1. Keeper rebalance instruction with caps, cooldown, and a permissioned keeper
2. Squads multisig, timelock, and upgrade-authority transfer
3. App integration
4. Sequence fuzzing
5. Devnet rehearsal
6. Internal security review

## Known limitations

- Invest and divest are admin-only placeholders.
- Guardian and cap changes are not timelocked yet.
- One pinned Kamino reserve.
- No vault fees.
- Withdrawals fail with `KaminoLiquidityShortfall` when the reserve cannot pay the needed USDC.
- The local program id is not the deploy id.
