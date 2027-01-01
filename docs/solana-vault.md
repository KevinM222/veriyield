# Solana USDC vault

This is the keeper-first Solana USDC vault. PR 1 added deposit, withdraw, shares, and Kamino supply. PR 2 added the capped rebalance path. PR 3 adds the in-program timelock, Squads setup scripts, and a verifiable-build path. Later PRs add the CRE receiver, app integration, fuzzing, devnet, and internal review.

The program lives in `programs/veriyield-vault`. It is not deployed. The checked-in program id is a local test id. The real id is chosen at deploy time after Kevin's go-ahead. Program keypairs stay gitignored.

## Instructions

| Instruction | Who | Notes |
| --- | --- | --- |
| `initialize_vault` | upgrade authority | Requires the program upgrade authority as signer. `admin_multisig` must be Squads-owned, and `admin` must be its vault PDA. Pins USDC mint, Kamino market and reserve, sets guardian and deposit cap |
| `init_vault_ctoken` | admin | Creates the vault cToken account for the pinned reserve |
| `deposit` | user | USDC in, shares out, `min_shares_out` |
| `withdraw` | user | Exact assets out, `max_shares_in` |
| `redeem` | user | Burns shares for USDC, `min_assets_out` |
| `keeper_rebalance` | keeper or admin | `direction` Invest or Divest, `amount` in USDC |
| `invest_idle` / `divest` | admin | Same capped path. `divest` `amount` is USDC, not cTokens |
| `propose_config` | admin | Queues a keeper, guardian, deposit-cap increase, rebalance-limit, or unpause change |
| `execute_config` | admin | Applies a proposal after its delay |
| `cancel_config` | admin | Cancels a pending proposal |
| `set_deposit_cap` | admin | Immediate only when the new cap is lower |
| `remove_keeper` | guardian or admin | Immediate emergency removal |
| `pause` | guardian or admin | Immediate. Blocks deposits and invest |

The program rejects Scope prices older than 180 seconds. Callers still refresh Scope in the same transaction so the on-chain age check can pass.

## Timelock

Sensitive changes are propose-then-execute. The admin can cancel.

| Action | Delay |
| --- | --- |
| Set or change keeper | 72h |
| Change guardian | 72h |
| Change rebalance limits | 72h |
| Increase deposit cap | 48h |
| Unpause | 48h |
| Change admin | 72h |

Pause, keeper removal, and lowering the deposit cap stay immediate.

## Rebalance caps

Keeper and admin calls share one window:

- At most 25% of `min(window snapshot, accounted assets, live real TVL)` per window. The snapshot is taken when the window opens, before a later deposit or donation can raise it
- 1 hour cooldown between successful rebalances
- Per-call maximum set by the admin
- Invest must leave `min_idle_buffer` USDC idle
- Invest is blocked while paused; divest is allowed while paused
- Divest rejects with `InsufficientVaultAssets` when the cTokens needed for `amount` exceed the vault cToken balance. The window counts the requested amount only after that check passes.

A new window cannot start until 24 hours after the previous window's last successful rebalance. Share mint decimals are 9, so 1 USDC mints about 2 shares at inception. The deposit cap is a TVL cap: yield and donations consume it. Direct cToken custody does not earn Kamino farm rewards. An exact `withdraw` near a full exit can fail on share rounding; `redeem` of the full share balance is the exit path. The vault view marks cTokens from the stored reserve and labels that mark unrefreshed.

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

Install the isolated Squads dependencies with `npm install --prefix scripts/squads`. `npm run squads:setup -- --role upgrade` and `npm run squads:setup -- --role admin` are dry runs. Each reads `SOLANA_RPC_URL`, `SQUADS_MEMBER_1`, `SQUADS_MEMBER_2`, `SQUADS_MEMBER_3`, `SQUADS_CREATE_KEY`, and `SQUADS_CREATOR`. Use a different create key for each Squad.

- Upgrade Squad: 2-of-3, 72h Squads time lock. Its vault PDA holds the program upgrade authority. An upgrade bypasses every in-program delay, so this Squad keeps the 72h lock.
- Admin Squad: 2-of-3, 0 Squads time lock. Its vault PDA holds vault admin and relies on the in-program 72h and 48h delays.
- Guardian: a separate fast key, or a low-threshold Squad that is never behind a time lock. Do not put pause behind either Squad.

`SOLANA_CLUSTER` must be `mainnet-beta` or `devnet`, and the RPC genesis hash must match. Members must be distinct. Setup sends only when both `--send` and `SQUADS_ALLOW_SEND=1` are set, and only then reads keypair paths from `SQUADS_CREATOR_KEYPAIR` and `SQUADS_CREATE_KEYPAIR`. Do not commit those files.

`initialize_vault` must run while the deployer still holds the program upgrade authority, and before that authority moves to the Upgrade Squad. `admin_multisig` must be owned by the Squads v4 program, and `admin` must be that multisig's vault PDA for index 0. `set_admin` applies the same check to the new admin. Initialize mints 1,000 dead shares to the vault authority. Share pricing uses real assets, the virtual offset, and those dead shares. A 1 USDC first deposit into an empty vault mints about 2 shares, because supply starts at 1,000 dead shares and the virtual offset adds another 1,000. Dead shares keep supply nonzero. At inception, a first deposit is priced against zero assets, so a donation cannot mint zero shares. After that, pricing uses real assets. A later donation raises the share price for whoever holds shares, including the dead shares. The first depositor receives a pro-rata share of a donation left while supply is 1,000. The dead-share residual stays in the vault. Operator steps are in `docs/solana-vault-runbook.md`. `npm run vault:devnet-rehearsal` prints the devnet checklist and stays a dry run. The rebalance window is sized from accounted assets: deposits minus withdrawals, plus realized Kamino mark moves. A donation does not raise that cap. A Kamino mark drop writes accounted assets down, and a later recovery is counted once.

LiteSVM tests build with `VAULT_TEST_ADMIN=1`, which enables the `insecure-test-admin` feature. Release and verifiable builds leave that feature off.

`npm run vault:transfer-authority` derives the Upgrade Squad vault PDA from `SQUADS_MULTISIG` and refuses any other `SQUADS_VAULT`. It reads the multisig account and refuses a Squad whose time lock is under 72 hours. It checks `SOLANA_CLUSTER` against the RPC genesis hash, passes the skip-signer flag only after the PDA and time-lock checks, and reads the upgrade authority back after send. It refuses `--final`. It sends only with `--send` and `VAULT_ALLOW_SEND=1`.

Squads execute path for a matured admin proposal: the current admin, which should be the Admin Squad vault PDA, signs `execute_config` through a Squads vault transaction. The program does not accept a Squads multisig account as admin or upgrade authority.

## Verifiable build

```bash
npm run build:vault:verifiable
```

That runs `anchor build --verifiable` and needs Docker. The script requires Anchor 1.2.2, Rust 1.89.0, and host Solana platform-tools v1.54. `Anchor.toml` pins Anchor 1.2.2. `rust-toolchain.toml` pins Rust 1.89.0. `platform-tools-version` records host platform-tools v1.54. The verifiable compile runs inside the Anchor Docker image, which carries its own platform-tools. This repo cannot read that image's platform-tools version from the host check. Use the verifiable artifact hash for comparison.

Compare hashes as follows:

1. Build the reviewed commit with `npm run build:vault:verifiable`.
2. Record `solana-verify get-executable-hash target/verifiable/veriyield_vault.so`.
3. After deploy, read the on-chain hash and verify the repo commit:

```bash
solana-verify get-program-hash --url "$SOLANA_RPC_URL" "$VAULT_PROGRAM_ID"
solana-verify verify-from-repo --url "$SOLANA_RPC_URL" --program-id "$VAULT_PROGRAM_ID" "$REPO_URL" --commit-hash "$REVIEWED_COMMIT" --library-name veriyield_vault --mount-path programs/veriyield-vault
```

The local executable hash, the on-chain hash, and the verified repo hash must match before the upgrade authority moves to Squads. The older comparison commands remain:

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

## Later PRs

1. CRE receiver
2. App integration
3. Sequence fuzzing
4. Devnet rehearsal
5. Internal security review

## Devnet pins

The default program pins mainnet Kamino, USDC, and Scope. A devnet build uses the `devnet` cargo feature. The klend and Farms program ids are the official cluster ids. The Scope program id is the published devnet program in the Kamino Scope source file `programs/scope/src/program_id.rs`, under the `devnet` feature. The mainnet Scope program is absent on devnet. Our rehearsal does not use a public Kamino devnet market. The setup script creates our own test USDC mint, klend market, USDC reserve, and Scope prices account, then writes those addresses to `programs/veriyield-vault/devnet-pins.json`. The devnet build reads that file and refuses mainnet mint, market, reserve, or Scope pins. The release and verifiable builds refuse the devnet feature. `npm run build:vault` refuses `VAULT_DEVNET=1` unless `VAULT_DEVNET_BUILD=1` is also set. `npm run build:vault:devnet` sets both.

`npm run vault:devnet-setup` prints the plan and a rent estimate. A send requires `--send`, `VAULT_ALLOW_SEND=1`, `SOLANA_CLUSTER=devnet`, a matching devnet genesis hash, the payer key path, and `SOLANA_DEVNET_PROGRAM_KEYPAIR`. The program keypair must stay outside the repo. Setup builds the vault and checks the IDL program id before creating the mint, market, reserve, or Scope accounts. The devnet build uses that keypair's pubkey as its program id. The default program id stays unchanged. The key is read only after those checks. Mainnet is refused. The rehearsal config stays outside the repo.

The 72h config delay stays in the program. A live rehearsal cannot wait 72h, so the devnet build includes `devnet_set_rebalance_limits`. The mainnet binary does not. Keeper, guardian, and rebalance-limit changes still use the 72h proposal path, and an early execute is expected to fail. On devnet only, the throwaway key and two fresh throwaway keys stand in as the 2-of-3 Squads members. The admin Squads time lock is 0s. The upgrade Squads time lock is 72h. Upgrade authority stays with the deployer during the rehearsal.

## Known limitations

- One pinned Kamino reserve. The default binary uses mainnet pins. A devnet build reads market, reserve, mint, and Scope prices from the setup config, because the rehearsal uses our own devnet mint and market rather than a public Kamino devnet market.
- No vault fees.
- The local program id is not the deploy id.
