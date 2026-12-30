# Solana vault operator runbook

This runbook is for the keeper-first USDC vault. The page stays read-only until a reviewed deploy. Nothing in this runbook asks an operator to paste a key into chat or to commit a keypair.

## Stale Scope oracle

The program rejects Scope prices older than 180 seconds with `StaleScopePrices`.

1. Confirm the failure is the Scope age check, not a missing reserve or a paused vault.
2. Refresh Scope in the same transaction as the vault instruction, then retry once.
3. If the refresh still fails, stop deposits and rebalances. Leave withdrawals alone if idle USDC or Kamino liquidity can cover them.
4. Do not widen the 180 second limit to push a transaction through.
5. Resume only after a fresh Scope read succeeds on a vault instruction.

## Keeper failure

The keeper is the normal rebalance signer. The admin can use the same capped path if the keeper is down.

1. Read the last rebalance time and the current window usage.
2. If the keeper key is lost or unsafe, the guardian or admin removes the keeper immediately with `remove_keeper`.
3. Set a replacement keeper only through `propose_config` and the 72 hour delay.
4. While no keeper is set, the admin may call the capped rebalance path. The 25% window, the 1 hour cooldown, the per-call maximum, and the idle buffer still apply.
5. Do not raise the per-call maximum to work around a failed keeper.

## Pause and guardian

The guardian can pause immediately. Pause blocks deposits and invest. Withdrawals and divest stay available.

1. Pause when Scope is stale, Kamino accounts fail validation, or a rebalance error is unexplained.
2. Record who paused and why.
3. Unpause only through `propose_config` action unpause and the 48 hour delay.
4. Only the admin can cancel a pending proposal, including unpause.
5. Do not put the guardian behind the Upgrade Squad time lock.

## Withdrawal path

Withdrawals stay open while the vault is paused.

1. Prefer `redeem` of the user's share balance for a full exit. An exact `withdraw` near a full exit can fail on share rounding.
2. If idle USDC is short, the vault redeems Kamino cTokens for the shortfall. If Kamino cannot supply that liquidity, the instruction fails with `KaminoLiquidityShortfall` and pays nothing.
3. A failed withdrawal must not be retried with a different destination account. The destination must be owned by the withdrawing user.
4. After a withdrawal, accounted assets must fall by the payout once. A second subtraction is a bug.

## Squads proposal flow

Vault admin changes use the in-program delay. The Upgrade Squad keeps its own 72 hour lock because an upgrade bypasses the program delays.

1. Dry-run `npm run squads:setup -- --role admin` and `npm run squads:setup -- --role upgrade` before any send.
2. The current admin proposes the change with `propose_config`. The proposal stores the action, the ETA, and the new value.
3. Wait until the ETA. Keeper, guardian, rebalance limits, and admin changes wait 72 hours. Deposit-cap increases and unpause wait 48 hours.
4. The current admin executes the matured proposal. For `set_admin`, the new admin must be the vault PDA of a Squads-owned multisig.
5. The current admin can cancel a pending proposal before execution.
6. Send a Squads transaction only with the existing send flags. Do not use `--final` on the upgrade-authority transfer.

## Inception donations

Initialize mints 1,000 dead shares to the vault authority. While supply is only those dead shares, a first deposit is priced against zero assets so a donation cannot mint zero shares. The donation then belongs to the outstanding shares, including the dead shares. The first depositor receives a pro-rata share. The dead-share residual stays in the vault. It is not swept to a separate treasury in this program.
