# M4 report

Testnet profile for Base Sepolia, plus the inspection fixes. No mainnet broadcast. No testnet broadcast was sent from this change: the Sepolia path was a fork test and a `forge script` dry-run.

## Feeds

Base Sepolia USDC/USD proxy `0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165` was read with eth_call on `https://sepolia.base.org`: description `USDC / USD`, decimals 8, `latestRoundData` answer `99984737` (~0.99985), `updatedAt` `1796039814` (about 11 hours before the block that was checked). The aggregator behind it is `0xf3138B59cAcbA1a4d7d24fA7b184c20B3941433e` and returned the same description, decimals, and price (round 1269). The testnet hook uses the proxy.

There is no official sequencer feed on Base Sepolia. `0xBCF85224fc0756B9Fa45aA7892530B47e10b6433` (Base mainnet) has code size 0 there. `TestnetSequencerBypass` answers "sequencer up" and reverts in its constructor on chain id 8453. `OracleDepositHook` with `testnetProfile = false` ignores any address it is given and pins `BaseConstants.SEQUENCER_FEED`. A Base fork test deploys the bypass and the testnet hook and both revert, then shows a mocked `updatedAt == 0` on the real feed blocks deposits while the same mock on another address does not.

On Base mainnet the sequencer `updatedAt` was about 6 hours old while `startedAt` was months old, so the hook only rejects `updatedAt == 0` or a future timestamp. A short max-age would stop deposits when the feed is quiet.

## Findings

| Item | What changed |
| --- | --- |
| H-1 | Timelock bits can be held only by the timelock that should have them. `MAX_DEBT` may also sit on the guardian module. `DEPOSIT_LIMIT` is only TL48. `DEBT_PURCHASER` is granted to nobody. |
| H-2 | Guardian cancel takes the full payload and reverts on `setGuardian`, `updateDelay`, and timelock `grantRole` / `revokeRole` / `renounceRole`. The owner Safe is still a canceller and can cancel those directly. |
| M-1 | `estimatedAssets()` is aToken fair value plus idle. A shortfall of more than 1 unit skips the reporter's 12h cooldown. Aave utilization is not treated as a loss. Idle is still paid out first when Aave cannot pay; a withdraw-limit module stays forbidden. |
| M-2 | `enforceSafeThreshold` requires `getThreshold() >= 2` before two-key shutdown. The fork harness leaves it off because the owner is an EOA. Turning it on also requires a guardian confirmation of the exact cap-raise or param-loosening hash. Testnet mode cannot be combined with that flag. |
| M-3 | `VeriYieldTimelock` rejects a delay under its floor and rejects `EXECUTOR_ROLE` for `address(0)`. Production floors are 48h and 72h. Testnet passes 60 seconds explicitly. |
| M-4 | `DeployFork` still refuses every broadcast, and names `VERIYIELD_ALLOW_MAINNET` on the mainnet check. `DeployTestnet` broadcasts only on 84532 and reverts on 8453 even if that flag is set. |
| L-2 | Guardian pauses share a 14-day budget. More time is `extendPause` from TL48. |
| I-1 | Sequencer `updatedAt` must be non-zero and not in the future. See above for why there is no short max-age. |
| I-2 | `getReserveDeficit` is applied pro-rata to strategy assets when the pool returns it. Base's deficit was about 30 USDC on a much larger aUSDC supply. Cash and utilization are not a deficit. |
| I-3 | The lender `forceApprove`s the pool for the amount being supplied and sets the allowance back to 0. There is no standing max approval. |

The spec's named TL72 OR is still 7303. The granted mask is 3207 (7303 without `DEBT_PURCHASER`). Yearn `buy_debt` pays `min(debt, convertToAssets)` and cannot be changed in this repo, so the bit is not granted.

## Tests

`forge test` in `contracts/`: 47 tests, 0 failures. That includes the Base fork invariant run at the repo default (40 runs, depth 25, 1000 calls, 0 reverts) and `SepoliaForkTest`, which on a Base Sepolia fork deploys the profile, deposits faucet USDC, allocates to the real Aave pool, reports, withdraws, pauses, and shuts down.

New coverage includes copying timelock bits onto an EOA, a protected cancel, the pause budget, a loss report inside the cooldown, the exact approval, a delay under the floor, the Safe threshold, and the sequencer profile split.

Medusa 1.5.1 does not call Foundry `setUp`. The fork harness needs `vm.prank`, `vm.mockCall`, and a fork, so Foundry remains the fuzzer. The 1,000,000-call campaign is still opt-in via `FOUNDRY_INVARIANT_RUNS` / `FOUNDRY_INVARIANT_DEPTH` and is not the CI default.

## Testnet status

Dry-run: `forge script script/DeployTestnet.s.sol --tc DeployTestnet` on a Sepolia fork completes the deploy (chain id 84532) and writes `deployments/base-sepolia.json` with `"broadcast": false`. Those addresses are simulation addresses.

Fork test: `SepoliaForkTest` passed.

Not done here: a live broadcast. That needs a throwaway Sepolia key and faucet USDC on the deployer. See `TESTNET_RUNBOOK.md`.

## Residual

- When Aave is illiquid but the position is still solvent, Yearn (and the testnet vault) pay idle USDC first. The first withdrawer can take the idle. A withdraw-limit role is forbidden, so this is not closed. A real aToken shortfall is socialized on the next report, and that report is no longer blocked by the 12h cooldown.
- `buy_debt` still exists on the Yearn vault. Nothing in this system holds `DEBT_PURCHASER`.
- The testnet vault is a named stand-in, not VaultV3. Profit is applied on report instead of over Yearn's 5-day unlock. `StrategyManagerLock` stays on the mainnet lender only, because it requires the Base USDC address.
- Sequencer silence longer than a heartbeat does not, by itself, pause deposits.
