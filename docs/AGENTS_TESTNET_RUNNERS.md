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
| v1 trading strategy | `null` (Agent 4 uses the stand-in strategy below) |
| Stand-in vyWETH | `0xc941D1D805449d334B3a47e33C8f2014d27Cc9B3` (18 decimals, priced to ETH/USD) |
| Stand-in USDC/vyWETH pool | `0x09B30646e443172306bE2716aDe1aB556a637160`, fee 500, token0 USDC, token1 vyWETH |
| Stand-in vault | `0xf3e8E1cBAffEAf3d5fdD21CCAaB6465Afc0dCa95` |
| Stand-in trading strategy | `0x3C6138A2Ae8eA4e8B1Da461E6E6912f507f2bb41` |
| Stand-in Aave strategy | `0xC96788feBAC12CC6804F0f21E2BBa85Fe5590aD8` |
| Stand-in AllocatorGuard | `0xe5c9D15659280F297b44F59De620fAa55Be73971` |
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
| `VERIYIELD_STATE_DIR` | persistent dir, default `$HOME/.veriyield-testnet` |
| `VERIYIELD_AGENT_STOP_FILE` | override. Defaults: `$HOME/.veriyield-testnet/agent3b.stop` and `agent4.stop` |
| `VERIYIELD_AGENT_LOG_FILE` | JSON-lines action log. Defaults: `agent3b.jsonl` / `agent4.jsonl` in the state dir |
| `VERIYIELD_AGENT4_STATE_FILE` | Agent 4 closes, NAV peak, HALT flag. Default `$HOME/.veriyield-testnet/agent4-state.json` |
| `VERIYIELD_SIGNER_LOCK` | exclusive lock shared with the keeper poke. Default `$HOME/.veriyield-testnet/signer.lock` |
| gas floor | 3B default `0.0003` ETH, Agent 4 default `0.001` ETH. Dry-run logs `LOW_GAS` as a warning. Live skips the send. |

Unknown flags are errors. `--live` and `--dry-run` together are an error. The loaded key must match the configured signer. Each send waits for a receipt with status 1, uses the pending nonce, and rechecks the stop file after the pending nonce and immediately before signing. The runner takes `$HOME/.veriyield-testnet/signer.lock` itself with the same flock the poke uses (`flock -w 300` on that path). Do not wrap the runner in an outer `flock`: the lock is reentrant only inside the runner process, and a second process waits up to `VERIYIELD_LOCK_TIMEOUT_SECONDS` (default 300). If the lock times out or flock is unavailable, the runner logs `LOCK_TIMEOUT` and exits nonzero without sending.

## Agent 3B (`scripts/agents/agent3b-runner.mjs`)

Reads the vault, guard, Aave strategy, optional trading sleeve, USDC/USD, and `evaluateSentinel`. Target debt uses the same allocation rules as `cre/veriyield-writer` handler 1 (`computeTargetDebt` in `scripts/agents/lib/target.js`). It checks `allocators(signer)`, cooldown, and epoch room, and calls `guard.setTargetDebt(strategy, target, maxLossBps)` only when the target differs.

Run it **after** the poke job. If `TestnetKeeper.preview().canAllocate` is true, 3B skips so the two allocators do not fight.

Cadence: every 15 minutes at `:07`, `:22`, `:37`, and `:52`, after the poke job. Stop and log paths default to `$HOME/.veriyield-testnet/agent3b.stop` and `$HOME/.veriyield-testnet/agent3b.jsonl`.

```bash
# dry-run
node --experimental-strip-types scripts/agents/agent3b-runner.mjs

# live (approval required). The runner takes signer.lock itself.
VERIYIELD_AGENT_KEY_FILE=/path/to/keyfile \
node --experimental-strip-types scripts/agents/agent3b-runner.mjs --live
```

The signer must already be an allocator on the v1 guard. This runner does not grant roles.

## Agent 4 (`scripts/agents/agent4-runner.mjs`)

Agent 4 reads `profiles.standin` in `scripts/agents/config.json`. Keeper and Agent 3B stay on the v1 vault. The activity API keeps sentinel, keeper, and 3B on v1; only the trading4 card reads the stand-in strategy. `VERIYIELD_TRADER_SIGNER` defaults to `0x76360B6e54132e35F009BA5C9467221093b33f75`. Quotes, `executeTrade`, and `flattenToUSDC` use vyWETH and fee 500. The 1% oracle guard compares the quote with Chainlink ETH/USD. Config trade size is capped at 150 USDC and cooldown is at least 900s, matching the on-chain limits. The sleeve is unfunded until go-live.

If the stand-in vault or `tradingStrategy` is null, the runner logs `TRADING_NOT_CONFIGURED` and exits. When an address is set, it decides on 4h bar closes with a pluggable strategy module (default `sma-trend`: SMA 6 / 18). Before any trade it quotes both directions with QuoterV2 and compares each quote to the Chainlink oracle-implied output. It trades only when both quotes are within `maxSlippageBps` (default 100). Otherwise it holds.

Calls: `executeTrade(intentId, tokenIn, tokenOut, amountIn, minAmountOut, poolFee, deadline)` or `flattenToUSDC`. Limits come from `getPositionState()` and `limits()`.

Hard stop: drawdown is measured on flow-adjusted equity (NAV per unit), so a withdrawal is not a loss and a deposit does not hide one. If that index falls 5% below its peak, the runner sets a persistent HALT (no new buys) and retries `flattenToUSDC` on every run. It writes the stop file only after the position is flat. Each failed flatten logs `FLATTEN_FAILED` with the reason. Dry-run never writes the stop file and never persists state. A `--live` run refuses to trade when the state file is missing unless `--init-state` is passed.

```bash
node --experimental-strip-types scripts/agents/agent4-runner.mjs
node --experimental-strip-types scripts/agents/agent4-runner.mjs --init-state
# --dry-run writes nothing. An existing state file or inception snapshot needs --force.
```

## Daily report

```bash
node --experimental-strip-types scripts/agents/daily-report.mjs

# Record inception when the sleeve is first funded. Since-start PnL stays null until this exists.
node --experimental-strip-types scripts/agents/daily-report.mjs --init-inception
```

Equity = USDC + WETH at Chainlink ETH/USD (USDC at USDC/USD). Daily PnL uses the equity at the last block at or before UTC midnight, net of vault-strategy transfers since that block. Since-start PnL is null with `NO_INCEPTION_SNAPSHOT` until an inception snapshot exists at `$HOME/.veriyield-testnet/pnl-inception.json`. The snapshot stores the block, equity, chain id, and strategy address. A report refuses a snapshot for a different strategy or chain, so an Aave snapshot is not reused for trading. Later flows after that block are scanned in full and subtracted. Since-start gas covers every trade and flatten since the inception block. Agent 4 `--init-state` writes the same snapshot once the stand-in vault and trading strategy are configured. `--init-inception` and `--init-state` do not overwrite an existing file without `--force`, and `--dry-run` writes nothing. A snapshot from yesterday plus principal funded since must net those later flows; principal is never reported as profit.

Shadow mainnet re-prices each testnet fill with QuoterV2 on Base mainnet at the **current** block for the same size and direction. That is a liquidity approximation, not a historical archive quote. Testnet-only gains that the shadow does not reproduce are labeled `testnet artifact`. The Aave-hold benchmark reads `getReserveData(USDC).liquidityIndex` on the configured pool at period start and end. On testnet, if that index is unreadable, it uses the v1 Aave strategy `totalAssets / currentDebt` growth instead.

## `/api/agent-activity`

The route reads the live v1 vault (not the shut-down v2 vault). The `veriyield.agent-activity/v1` conventions stay: ISO-8601 times, epoch-ms entry timestamps, USDC as decimal strings, `null` when unknown. Additive `agents` object: `sentinel`, `keeper`, `rebalancer3b`, `trading4`, each with `chainId`, `heartbeat`, `status`, `lastActions[]`, and live contract limits. Trading includes a `pnl` block computed server-side from chain state and Chainlink. Responses stay `no-store`. `/api/agent-policy` is unchanged.

`lastActions` come from a recent-history window (default 50,000 blocks), labeled `historyWindow`. That window is separate from PnL, which scans flows from the day-start block.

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
