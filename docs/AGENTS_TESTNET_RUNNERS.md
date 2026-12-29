# Interim testnet runners: Agent 3B and Agent 4

Off-chain Node runners for the live Base Sepolia **v1** stack. They are not a CRE DON run. Dry-run is the default: every write is simulated with `eth_call` / `estimateGas`. `--live` is required to send a transaction.

Nothing in this document is a deploy, a role grant, or a go-ahead to trade. Live sends need Kevin's approval (see below).

## Addresses (verified)

Copied from `contracts/deployments/base-sepolia.json`, `TestnetConstants.sol`, `BaseConstants.sol`, `docs/TRADING_STRATEGY.md`, and the official Uniswap v3 Base deployments page. `scripts/agents/config.json` is the runner config.

| | |
| --- | --- |
| Vault | `0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2` |
| Aave strategy | `0x901a7b8633e3d5b90781bb80e4ed6f5ecef7ebfd` |
| AllocatorGuard | `0xc0ce57d45b5028fa982ddd9683069f5830b711e5` |
| TestnetKeeper | `0x50fbcf3d2BF63C923b8f710A82AA919714B06513` |
| Reporter | `0x57be0545518ea564dee1e359719e7541fd701c3a` |
| Test USDC | `0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f` |
| Trading strategy | `null` until `VeriYieldBoundedTradingStrategy` is deployed |
| Uniswap v3 factory (Sepolia) | `0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24` |
| SwapRouter02 (Sepolia) | `0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4` |
| QuoterV2 (Sepolia) | `0xC5290058841028F1614F3A6F0F5816cAd0df5E27` |
| USDC/WETH 0.05% pool (Sepolia) | `0x9d9203f8a29c600D567b240692DB569B77D1F4A9` |
| QuoterV2 (Base mainnet) | `0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a` (official Uniswap docs) |
| USDC/WETH 0.05% pool (mainnet) | `0xd0b53D9277642d899DF5C87A3966A349A798F224` |

The Sepolia 0.05% pool is initialized with no usable liquidity. Agent 4 holds when the quote is outside the Chainlink band.

## Defaults

- Hard drawdown stop: **5%** (`hardDrawdownBps` 500) below the running peak of Chainlink-marked equity.
- Initial trading sleeve: **300 test USDC**.
- Oracle slippage gate: **100 bps**.
- Agent 3B `targetDebtBps` comes from the live guard `capBps`. `idleBufferBps` is **0**.
- Sentinel SKIP at **WARNING** or above, via the shared `evaluateSentinel`.

## Shared runner controls

| Env / flag | Meaning |
| --- | --- |
| (default) | dry-run: simulate only |
| `--live` | sign and send |
| `VERIYIELD_AGENT_KEY_FILE` | path to a file containing the hex key. The key is never logged. `--private-key` is refused. |
| `VERIYIELD_AGENT_STOP_FILE` | if this path exists, the runner halts |
| `VERIYIELD_AGENT_LOG_FILE` | JSON-lines action log |
| `VERIYIELD_AGENT4_STATE_FILE` | Agent 4 bar closes, peak equity, last decided bar |
| gas floor | `runner.gasFloorWei` (default 0.002 ETH). Below the floor the runner skips sends. |

## Agent 3B (`scripts/agents/agent3b-runner.mjs`)

Reads the vault, guard, Aave strategy, optional trading sleeve, USDC/USD, and `evaluateSentinel`. Target debt uses the same allocation rules as `cre/veriyield-writer` handler 1 (`computeTargetDebt` in `scripts/agents/lib/target.js`). It checks `allocators(signer)`, cooldown, and epoch room, and calls `guard.setTargetDebt(strategy, target, maxLossBps)` only when the target differs.

Run it **after** the poke job. If `TestnetKeeper.preview().canAllocate` is true, 3B skips so the two allocators do not fight.

```bash
# dry-run
node --experimental-strip-types scripts/agents/agent3b-runner.mjs

# live (approval required)
VERIYIELD_AGENT_KEY_FILE=/path/to/keyfile \
VERIYIELD_AGENT_STOP_FILE=/tmp/veriyield-3b.stop \
VERIYIELD_AGENT_LOG_FILE=/tmp/veriyield-3b.jsonl \
node --experimental-strip-types scripts/agents/agent3b-runner.mjs --live
```

The signer must already be an allocator on the v1 guard. This runner does not grant roles.

## Agent 4 (`scripts/agents/agent4-runner.mjs`)

If `tradingStrategy` is null, the runner logs `TRADING_NOT_CONFIGURED` and exits. When an address is set, it decides on 4h bar closes with a pluggable strategy module (default `sma-trend`: SMA 6 / 18). Before any trade it quotes both directions with QuoterV2 and compares each quote to the Chainlink oracle-implied output. It trades only when both quotes are within `maxSlippageBps` (default 100). Otherwise it holds.

Calls: `executeTrade(intentId, tokenIn, tokenOut, amountIn, minAmountOut, poolFee, deadline)` or `flattenToUSDC`. Limits come from `getPositionState()` and `limits()`.

Hard stop: if marked equity falls 5% below its peak, the runner halts buys, flattens to USDC, writes the stop file, and logs a `HALT` event.

```bash
node --experimental-strip-types scripts/agents/agent4-runner.mjs
```

## Daily report

```bash
node --experimental-strip-types scripts/agents/daily-report.mjs
```

Equity = USDC + WETH at Chainlink ETH/USD (USDC at USDC/USD), net of `setTargetDebt` funding flows and gas in USDC. The report includes daily and since-start PnL, max drawdown, mark price, feed address, round time and age.

Shadow mainnet re-prices each testnet fill with QuoterV2 on Base mainnet at the **current** block for the same size and direction. That is a liquidity approximation, not a historical archive quote. Testnet-only gains that the shadow does not reproduce are labeled `testnet artifact`. The Aave-hold benchmark marks the same principal by the Aave USDC liquidity index when that read is available.

## `/api/agent-activity`

The route reads the live v1 vault (not the shut-down v2 vault). The `veriyield.agent-activity/v1` conventions stay: ISO-8601 times, epoch-ms entry timestamps, USDC as decimal strings, `null` when unknown. Additive `agents` object: `sentinel`, `keeper`, `rebalancer3b`, `trading4`, each with `chainId`, `heartbeat`, `status`, `lastActions[]`, and live contract limits. Trading includes a `pnl` block computed server-side from chain state and Chainlink. Responses stay `no-store`. `/api/agent-policy` is unchanged.

`lastActions` are attributed by sender and target:
- keeper: transactions whose `to` is TestnetKeeper `0x50fbcf3d2BF63C923b8f710A82AA919714B06513`
- rebalancer3b: `setTargetDebt` sent by the 3B signer directly to the guard. A keeper poke may use the same EOA, but `to` is the keeper, so the inner allocation stays under keeper as `poke.allocate`
- trading4: `executeTrade` / `flattenToUSDC` sent by the trader to the trading strategy

`status` values:
- `off`: not authorized (3B signer not in `allocators()`, or trading strategy null / not attached), or authorized but never acted
- `paused`: vault or strategy shutdown / breaker
- `live`: authorized and the latest attributed action is inside the live window (3B: 24h, because the runner only acts when a move is needed; keeper and trading: 2x cadence)
- `idle`: additive. Authorized and has acted before, but the latest action is older than the live window

Addresses are config-driven with v1 defaults. Env overrides: `VERIYIELD_KEEPER`, `VERIYIELD_3B_SIGNER` (default `0x76360B6e54132e35F009BA5C9467221093b33f75`), `VERIYIELD_TRADING_STRATEGY`, `VERIYIELD_TRADER_SIGNER`.

## Approval-gated go-live

Do not pass `--live` until Kevin approves all of the following:

1. The signer address, how its key file is stored, and gas funding.
2. `AllocatorGuard.allocators(signer)` is true for Agent 3B (3B does not call `setAllocator`).
3. For Agent 4: deploy `VeriYieldBoundedTradingStrategy`, set `tradingStrategy` in config, grant the trader role, fund the 300 USDC sleeve with `setTargetDebt`, and confirm a liquid pool whose quotes sit inside the 100 bps oracle band.
4. Stop-file path and log path on the runner host.
5. A dry-run whose simulated `setTargetDebt` / `executeTrade` succeeds.

Until then the runners stay in dry-run, Agent 4 stays off, and this repository still sends no transactions.
