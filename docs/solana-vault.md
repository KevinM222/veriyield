# Solana USDC vault

This is the keeper-first Solana USDC vault. PR 1 added deposit, withdraw, shares, and Kamino supply. PR 2 added the capped rebalance path. PR 3 adds the in-program timelock, Squads setup scripts, and a verifiable-build path. Later PRs add the CRE receiver, app integration, fuzzing, devnet, and internal review.

The program lives in `programs/veriyield-vault`. It is not deployed. The checked-in program id is a local test id. The real id is chosen at deploy time after Kevin's go-ahead. Program keypairs stay gitignored.

## Instructions

| Instruction | Who | Notes |
| --- | --- | --- |
| `initialize_vault` | admin | Pins USDC mint, Kamino market and reserve, sets guardian and deposit cap |
| `init_vault_ctoken` | admin | Creates the vault cToken account for the pinned reserve |
| `deposit` | user | USDC in, shares out, `min_shares_out` |
| `withdraw` | user | Exact assets out, `max_shares_in` |
| `redeem` | user | Burns shares for USDC, `min_assets_out` |
| `keeper_rebalance` | keeper or admin | `direction` Invest or Divest, `amount` in USDC |
| `invest_idle` / `divest` | admin | Same capped path. Divest fails if the vault does not hold enough cTokens for `amount` |
| `propose_config` | admin | Queues a keeper, guardian, deposit-cap increase, rebalance-limit, or unpause change |
| `execute_config` | admin | Applies a proposal after its delay |
| `cancel_config` | admin | Cancels a pending proposal |
| `set_deposit_cap` | admin | Immediate only when the new cap is lower |
| `remove_keeper` | guardian or admin | Immediate emergency removal |
| `pause` | guardian or admin | Immediate. Blocks deposits and invest |

Callers must refresh Scope prices in the same transaction before deposit, withdraw, redeem, or rebalance.

## Timelock

Sensitive changes are propose-then-execute. The admin can cancel.

| Action | Delay |
| --- | --- |
| Set or change keeper | 72h |
| Change guardian | 72h |
| Change rebalance limits | 72h |
| Increase deposit cap | 48h |
| Unpause | 48h |

Pause, keeper removal, and lowering the deposit cap stay immediate.

## Rebalance caps

Keeper and admin calls share one window:

- At most 25% of current total assets per 24h window
- 1 hour cooldown between successful rebalances
- Per-call maximum set by the admin
- Invest must leave `min_idle_buffer` USDC idle
- Invest is blocked while paused; divest is allowed while paused
- Divest rejects with `InsufficientVaultAssets` when the cTokens needed for `amount` exceed the vault cToken balance. The window counts the requested amount only after that check passes.

The window starts on the first successful rebalance and resets once 24 hours have elapsed from that start. A fixed window can allow up to twice the cap across a window boundary, about 50% of assets within an hour or two.

## Internal rebalance function

`instructions::liquidity::rebalance` is the shared path. `keeper_rebalance`, `invest_idle`, `divest`, and a future CRE `on_report` should all call it.

Borsh report payload:

| Field | Type | Notes |
| --- | --- | --- |
| `direction` | `u8` | `0` Invest, `1` Divest |
| `amount` | `u64` little-endian | USDC amount for both directions |

Account list, in order, matching `KeeperRebalance`:

1. `caller` signer
2. `vault`
3. `vault_authority`
4. `vault_usdc`
5. `vault_ctoken`
6. `klend_program`
7. `reserve`
8. `lending_market`
9. `lending_market_authority`
10. `liquidity_mint`
11. `liquidity_supply`
12. `collateral_mint`
13. `scope_prices`
14. `instructions_sysvar`
15. `token_program`

## Squads

Install the isolated Squads dependencies with `npm install --prefix scripts/squads`. `npm run squads:setup` is a dry run. It reads `SOLANA_RPC_URL`, `SQUADS_MEMBER_1`, `SQUADS_MEMBER_2`, `SQUADS_MEMBER_3`, `SQUADS_CREATE_KEY`, and `SQUADS_CREATOR`. It builds a 2-of-3 autonomous multisig with a 72h time lock (`configAuthority` null). It sends only when both `--send` and `SQUADS_ALLOW_SEND=1` are set, and only then reads keypair paths from `SQUADS_CREATOR_KEYPAIR` and `SQUADS_CREATE_KEYPAIR`. Do not commit those files.

The vault PDA at index 0 is the account that should become the program upgrade authority and, later, the vault admin.

`npm run vault:transfer-authority` prints the upgrade-authority transfer. It sends only with `--send` and `VAULT_ALLOW_SEND=1`.

## Verifiable build

```bash
npm run build:vault:verifiable
```

That runs `anchor build --verifiable` and needs Docker. After a reviewed commit is deployed, compare the on-chain executable hash with the hash from that commit:

```bash
solana-verify get-program-hash --url "$SOLANA_RPC_URL" "$VAULT_PROGRAM_ID"
solana-verify verify-from-repo --url "$SOLANA_RPC_URL" --program-id "$VAULT_PROGRAM_ID" "$REPO_URL" --commit-hash "$REVIEWED_COMMIT" --library-name veriyield_vault --mount-path programs/veriyield-vault
```

The hashes must match before the upgrade authority moves to Squads.

## App view

`/solana` shows the vault when `SOLANA_VAULT_PROGRAM_ID` and `SOLANA_VAULT_ADDRESS` are set. If either is unset, the page says Not deployed yet. Deposit, withdraw, and redeem stay preview-only while the signing flags are off.

## How to run

```bash
npm run build:vault
npm run test:vault
npm run test:vault-app
npm run test:vault-fuzz
```

`npm test` runs the vault UI tests. `npm run test:vault` runs the program tests and the fork simulation. `npm run test:vault-app` runs the vault JavaScript tests, including the simulation file at `tests/vault/vaultSimulate.test.mjs`. `npm run test:vault-fuzz` runs a bounded sequence fuzzer on the local Kamino fork. A longer run is `FUZZ_ITERS=200 npm run test:vault-fuzz`. Rust `proptest` cases cover the share, cToken, and window math. A Crucible harness lives in `fuzz/veriyield-vault`; its LiteSVM cannot load the pinned klend binary, so the sequence fuzzer uses the same LiteSVM as the vault fork tests.
```

## Later PRs

1. CRE receiver
2. App integration
3. Sequence fuzzing
4. Devnet rehearsal
5. Internal security review

## Known limitations

- The program admin is still a single key until the Squads vault is wired in.
- One pinned Kamino reserve.
- No vault fees.
- The local program id is not the deploy id.
