# Bounded trading strategy

The vault can allocate faucet USDC to `VeriYieldBoundedTradingStrategy` the same way it allocates to the Aave lender: `AllocatorGuard.setTargetDebt`. The strategy holds USDC and, at most, WETH. Its oracle value is what the vault reports, so the share price moves with unrealized PnL.

Nothing in this file is a broadcast. The contracts are not deployed. Swapping on Base Sepolia needs Kevin's go-ahead, and the script below refuses to send.

## What a trade is allowed to do

`executeTrade` is the TRADER role only. `flattenToUSDC` is the TRADER or the guardian module. Both take an `intentId`. A second use of the same id reverts.

The only tokens are faucet USDC and WETH. The only router is one Uniswap v3 SwapRouter02, set at construction. The strategy approves that router for the exact input and sets the approval back to 0 in the same transaction. The pool fee has to be an enabled Uniswap tier. 0.05% (500) starts enabled. Turning another tier on is a loosening.

Chainlink ETH/USD and USDC/USD set the floor:

`amountOut >= oracleExpected * (1 - maxSlippageBps / 10_000)`

A round with `answer <= 0`, `updatedAt == 0`, a future `updatedAt`, `answeredInRound < roundId`, or an age past the feed's stale window reverts. The router's `amountOutMinimum` is that floor, or the caller's `minAmountOut` when that is higher. The strategy also checks the tokens that actually arrived.

On top of the price check:

- one trade cannot be larger than `maxTradeAbs` USDC
- USDC notional over a rolling 24 hours cannot pass `turnoverAbs` (a flatten does not spend this budget)
- WETH, marked at the oracle, cannot be more than `maxExposureBps` of NAV after a buy
- two trades on the same strategy cannot be closer than `cooldown`

The high-water mark is NAV per unit of cost basis, with 1e18 meaning 1. Deposits and withdrawals scale the basis so they are not treated as profit or loss. If the mark falls by more than `maxDrawdownBps`, `syncBreaker` sets the breaker and emits `DrawdownTripped`. `executeTrade` reverts while it is set. `flattenToUSDC` and `emergencyWithdraw` still run. The TL72 timelock or the guardian module can `resetBreaker`, which sets the mark to the current value. That reset is not a loosening of the limit.

`estimatedAssets` is idle USDC plus WETH at the oracle. A stale feed uses the last fresh WETH value so a report still has a number. A trade itself reverts on a stale feed. `withdraw` pays idle USDC only. WETH comes back through `flattenToUSDC` or `emergencyWithdraw` (the amount there is WETH wei; zero does nothing).

## Who can change it

The TRADER set, the fee tiers, and the limits are changed by the TL72 timelock. Raising a size, turnover, exposure, slippage, drawdown, or stale window, shortening the cooldown, adding a trader, or enabling a fee tier requires the guardian two-key switch, the same rule as `AllocatorGuard.setParams`. The initial trader and the initial limits are set in the constructor, which is how the deploy wires them without a second transaction.

`AllocatorGuard` stores a per-strategy `maxLossBps` on `StrategyConfig`. The Aave lender starts at 10 bps. The trading strategy in the fresh deploy starts at 100 bps. `setTargetDebt` reverts when the caller's loss is above that strategy's cap. Raising the cap is `setMaxLossBps` and needs two-key. `minIdleBps` and `epochMoveBps` stay vault-wide.

## Vault queue

`TestnetVault` keeps a list of strategies. `strategy()` is still the first one added, which is the Aave lender. Withdrawals take idle USDC, then each strategy in the default queue. The fresh deploy queues Aave, then trading.

`process_report(address(vault))` books idle from the token balance, the way Yearn does. `Reporter.reportVaultIdle` can run. `tendTrigger` on the testnet Aave lender and on this strategy returns false, and `tend` does nothing. `Reporter.tend` returns without reverting when the trigger is false.

While the vault is shut, a debt increase reverts. Any other debt update is forced to 0, matching Yearn VaultV3 3.0.4.

## Base Sepolia addresses

Checked with `eth_call` against `https://sepolia.base.org` on 14 Dec 2026.

| | |
| --- | --- |
| SwapRouter02 | `0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4` |
| WETH | `0x4200000000000000000000000000000000000006` |
| ETH/USD | `0x4aDC67696bA383F43DD60A9e78F2C97Fbbfc7cb1` |
| USDC/USD | `0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165` |
| Faucet USDC | `0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f` |
| Uniswap v3 factory | `0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24` |
| Position manager | `0x27F971cb582BF9E50F397e4d29a5C7A34f11faA2` |

## The 0.05% pool cannot be traded

The faucet-USDC/WETH 0.05% pool `0x9d9203f8a29c600D567b240692DB569B77D1F4A9` is initialized at Uniswap's minimum tick and has no liquidity. Its price is 0 USDC per ETH against an oracle price of about 1,426 USDC, a 100% gap. The 0.30% pool is also more than 50% off the oracle. A live swap would trip the Chainlink floor. Uniswap cannot create a second 0.05% pool for the same pair, and it cannot reinitialize this one.

`script/SeedSepoliaUniPool.s.sol` is the fork-only script that would `createPool`, `initialize` at the oracle `sqrtPriceX96`, and mint a full-range position when `getPool` is zero. On today's Base Sepolia it logs the deviation and does not seed. It reverts in a broadcast context and reverts on chain 8453. It does not read a key. Broadcasting a seed, if a path ever exists, needs Kevin's go-ahead.

Real swaps are tested on a Base mainnet fork, where SwapRouter02 is `0x2626664c2603336E57B271c5C0b26F421741e481` and the USDC/WETH 0.05% pool has liquidity. A 100 USDC round trip clears the 1% oracle floor.

## Fresh stack

`script/DeployFreshStack.s.sol` deploys a new vault, the Aave lender, this strategy, the hook, AllocatorGuard, a guardian module, the role manager, TL48, TL72, and the reporter. The owner is a Safe from the v1.4.1 L2 factory on Base Sepolia (`0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67`, singleton `0x29fcB43b46531BcA003ddC8FCB67FFE91900C762`), threshold 2. The trading strategy's admin is TL72. Its AllocatorGuard cap is 1,500 bps and its loss cap is 100 bps, inside a 200,000 USDC absolute cap.

Kevin's wallets in that script are placeholders, the same ones `dry-run-rotate-signers.sh` uses. They are not his keys.

| Role | Placeholder |
| --- | --- |
| TL48/TL72 proposer and executor, and TRADER | `0x278153327E62d01aa0702a1941b58942ABf08f2F` |
| TL48/TL72 proposer and executor | `0xa31Cf7629D1c9409fCE0Ed25E9260D0FAeC60249` |
| Guardian | `0xBfF6a0Aba2a3a09e3B20211D8F11f55c7D4b7FdD` |
| Allocator | `0x6cD52D32Cb7102D8bed2303e11b8f12e8B5D7BFe` |

The Safe is `OWNER_SAFE`. The rehearsal calls `enableTwoKeyShutdown` from the Safe (one signature reverts, two succeed), grants `VeriYieldCreReceiver` the trader and allocator roles through TL72, then `proposeShutdown` from the placeholder guardian and `confirmShutdown` from the Safe. The receiver's encoding is in [CRE_RECEIVER.md](CRE_RECEIVER.md). See [GUARDIAN_REDEPLOY.md](GUARDIAN_REDEPLOY.md). Receiver loosenings are armed by the Safe calling the receiver's `confirm*` functions directly. `GuardianModule.confirmOperation` does not arm them. The keeper poke is a separate adapter, [CRE_KEEPER_ADAPTER.md](CRE_KEEPER_ADAPTER.md), and it is not an action on this receiver.

From `contracts/`:

```bash
bash script/dry-run-fresh-stack.sh
```

That forks `BASE_SEPOLIA_RPC_URL` (default `https://sepolia.base.org`). It unsets `VERIYIELD_TESTNET_PRIVATE_KEY`, `PRIVATE_KEY`, and `ETH_PRIVATE_KEY`. It does not pass `--broadcast`.
