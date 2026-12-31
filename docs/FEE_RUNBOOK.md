# Performance fee runbook

Mainnet launch takes the Yearn strategy performance fee as a deploy-time parameter. Scripts default that value to **800 bps (8%)**. The allowed range is **0 to 2,500 bps**. The hard cap is **25% (2,500 bps)**. The recipient is the owner Safe passed at deploy. There is no management fee. The vault accountant stays the zero address. The idle floor is also a deploy-time parameter: default **0 USDC** absolute (`minimum_total_idle`) and **0 bps** (`minIdleBps`). Withdrawals use the default queue and pull the Aave strategy. Call the 4-arg `withdraw` or `redeem` with an explicit `maxLoss`. The 3-arg `redeem` defaults `maxLoss` to 10,000. The strategy reverts if Aave does not return the requested USDC.

The owner Safe is a deploy-time parameter. This repo does not hardcode a mainnet Safe. On the Base Sepolia fee-mint proof, the script deploys a threshold-2 Safe stand-in (`ThresholdSafe`) because the live v1/v2 `OWNER_SAFE` values are temporary EOAs.

## Read the current fee

```bash
cast call <strategy> "performanceFee()(uint16)" --rpc-url <rpc>
cast call <strategy> "performanceFeeRecipient()(address)" --rpc-url <rpc>
cast call <lock> "MAX_PERFORMANCE_FEE_BPS()(uint16)" --rpc-url <rpc>
cast call <strategy> "balanceOf(address)(uint256)" <recipient> --rpc-url <rpc>
cast call <strategy> "convertToAssets(uint256)(uint256)" <shares> --rpc-url <rpc>
```

## Lower the fee

Timelock 72 alone. Schedule `StrategyManagerLock.setPerformanceFee(lower)` and execute after 72 hours. The new fee must be at most the current fee and at most 2,500.

## Raise the fee

1. Timelock 72 schedules `proposePerformanceFee(higher)`.
2. After 72 hours the owner Safe executes that call.
3. The guardian, or the guardian module, calls `confirmPerformanceFee(higher)`.
Either key may go first. The pending raise expires after 7 days. Either key may `cancelFeeProposal`.

## Change the recipient

Same two-key path with `proposeFeeRecipient` and `confirmFeeRecipient`. The new address must have code and `getThreshold() >= 2`.

Before signing the launch or a recipient change, check the recipient by hand. The on-chain check cannot prove the address stays a Safe. A look-alike can answer `getThreshold()`, and the owners can later lower the threshold to 1. Confirm the address is the intended Safe, the threshold is at least 2, and the owners are the expected signers. Do that again immediately before signing. An expired fee or recipient proposal does not have to be cancelled first. The next proposal replaces it, and the change still needs both keys.

## Zero the fee immediately

The guardian calls `zeroPerformanceFee()` on the lock. This cannot raise the fee or change the recipient.

## Yearn protocol fee

Yearn may take up to 50% of our performance fee. Launch requires the default `protocol_fee_config()` to return 0 bps. After launch, post-deploy checks and `contracts/script/check-yearn-health.sh` also read `protocol_fee_config(strategy)` and `use_custom_protocol_fee(strategy)` for our vault and strategy, and fail or alert on a custom flag or a non-zero effective fee. The health check also alerts if factory governance changes. At deploy, fill `vault` and `strategy` in the chain manifest so that check can read those addresses. Right after the Optimism or Polygon Yearn deploy, set `coverage.yearn` to true. The response to that alert is TL72-governed. This risk is accepted: Yearn InitGov, not Kevin's Safe, governs the factory. A loss report charges no fee. A recovery after a loss is charged, because there is no high-water mark.

## Testnet proof

From `contracts/`:

```bash
bash script/dry-run-fee-mint.sh
```

That command forks Base Sepolia, deploys TokenizedStrategy (Yearn is not on 84532), sets 8%, reports a profit, and checks that fee shares minted to the Safe. It does not broadcast. Chain 8453 reverts.
