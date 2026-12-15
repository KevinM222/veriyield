# Agent 3A: Rebalancer (propose-only)

Agent 3A decides whether the v2 vault's allocation should move and writes the move out as a **CRE report encoded for `VeriYieldCreReceiver`**. It reads the chain and logs the proposal, and that is all it does: no key, no signature, no transaction, no `writeReport`, no workflow deploy. Running a proposal is Agent 3B (execute), which needs Kevin's approval, a deployed receiver and a CRE deploy.

The M1 order is 1 Sentinel, 2 Keeper, 3A Rebalancer (propose), 5 Panel, 3B Rebalancer (execute), 4 Trading. Agent 3A sits on top of Agent 1's tier, the same way the keeper does.

## The report encoder (shared)

`cre/peg-rate-verification/creReport.ts` encodes exactly what `VeriYieldCreReceiver.onReport` decodes on main (re-derived from the Solidity, see the header of that file):

```solidity
abi.encode(uint8 action, uint64 nonce, uint64 expiry, uint64 chainSelector, address receiver, bytes payload)
```

| Action | Id | Payload | Bytes | Report bytes |
| --- | --- | --- | --- | --- |
| `executeTrade` | 1 | `(bytes32 intentId, address tokenIn, address tokenOut, uint256 amountIn, uint256 minAmountOut, uint24 poolFee, uint256 deadline)` | 224 | 448 |
| `flattenToUSDC` | 2 | `(bytes32 intentId, address tokenIn, uint256 minUsdcOut, uint24 poolFee, uint256 deadline)` | 160 | 384 |
| `setTargetDebt` | 3 | `(address strategy, uint256 targetDebt, uint256 maxLossBps)` | 96 | 320 |

A report is 6 head words (the 5 values and the 0xc0 offset), the length word, and the payload, so it is 224 bytes plus the payload.

- **Chain selector:** Base Sepolia `10344971235874465080`. That is `TestnetConstants.CRE_CHAIN_SELECTOR`, the [CCIP directory](https://docs.chain.link/ccip/directory/testnet/chain/ethereum-testnet-sepolia-base-1), and `smartcontractkit/chain-selectors` (chain 84532).
- **Nonce:** a small counter. The next one is `max(lastNonce, highestSeenNonce) + 1`, read from the receiver. It starts at 1. The encoder refuses 0, anything at or above 1,000,000,000 (it would be a timestamp), and anything above uint64.
- **Expiry and deadline:** read time + 900 s.
- **gasLimit:** `CRE_REPORT_GAS_LIMIT = 950_000`, inside the 900k to 1M window that `docs/CRE_RECEIVER.md` asks for. executeTrade through the real forwarder is about 608k.
- **Intent id:** `keccak256(abi.encode("veriyield.agent3a.intent", chainId, strategy, nonce, action))`. It is unique per proposal, and the strategy refuses a reused id.
- The encoder also refuses a zero receiver, an unknown action, a payload of the wrong length, a fee above uint24, and `maxLossBps` above 10,000.

**Cross-check against the receiver.** `creReportVectors.ts` writes `contracts/test/fixtures/cre-report-vectors.json`, and `creReport.test.ts` fails if the encoder drifts from that file. `contracts/test/CreReportVectorsTest` (forge, no ffi, no fork) decodes every vector with the receiver's own `abi.decode` types. It also deploys a real `VeriYieldCreReceiver` at the vectors' test-only address and delivers the reports through `onReport` from a pranked forwarder:

- the trade, flatten and setTargetDebt reports execute with every field intact (nonces 1, 2, 3)
- the wrong-chain report is discarded (`ReportRejected` / `WrongChain`)
- a payload one word short reverts `BadPayload`

## What Agent 3A decides

Two lanes. Each lane gives one proposal or one hold, and each hold has a reason code.

### Allocation lane: `setTargetDebt` for the vault's strategy

It uses `AllocatorGuard.setTargetDebt`'s own rules, read live from the guard:

1. The target is `targetDebtBps` of `totalAssets`.
2. Clamp it to `capBps` (`CAP_BPS`), to `capAbs` (`CAP_ABS`), and to the idle floor of `minIdleBps + idleBufferBps` (`IDLE_FLOOR`).
3. If the debt is above the guard cap, the proposal is `OVER_CAP`, a decrease to the cap.
4. The move is limited by the 24 h movement budget left: `epochMoveBps` of assets minus `movedThisEpoch`, reset when the epoch has rolled (`EPOCH_BUDGET`).
5. A move smaller than max(`minMoveUnits`, `minMoveBps` of assets) is `WITHIN_BAND`. `OVER_CAP` is proposed regardless of size.
6. `maxLossBps` is `increaseMaxLossBps` (0) on an increase. On a decrease it is min(`decreaseMaxLossBps`, the guard's own `maxLossBps`). A guard deployed before #133 has no `maxLossBps` in `configs()`, so `BaseConstants.MAX_LOSS_BPS` (10) is used.

Proposal codes: `INCREASE_TO_TARGET`, `DECREASE_TO_TARGET`, `OVER_CAP`.

Hold codes, in the order they are checked:

| Code | When |
| --- | --- |
| `READ_FAILED` | the read failed, or the vault, `strategies()` or the guard could not be read |
| `SENTINEL_UNAVAILABLE` | there is no Agent 1 verdict for this read |
| `SENTINEL_HOLD` | Agent 1 tier is at or above `proposalBlockedFromTier` (WARNING) |
| `VAULT_SHUTDOWN`, `STRATEGY_SHUTDOWN` | shut down; the guardian's paths own the unwind |
| `STRATEGY_INACTIVE` | `strategies(strategy).activation == 0` |
| `STRATEGY_NOT_APPROVED` | `configs(strategy).approved` is false |
| `STRATEGY_IMPAIRED` | booked debt is more than 1 unit above `estimatedAssets()`; Agent 2 must report the loss first |
| `FEED_UNREADABLE`, `FEED_BAD_ROUND`, `FEED_STALE` | USDC/USD round invalid (`answer <= 0`, `updatedAt` 0 or in the future, `answeredInRound < roundId`) or older than heartbeat + margin (90,000 s, the hook's cutoff) |
| `FEED_DEPEG` | USDC/USD outside the config's 0.98 to 1.02 band |
| `COOLDOWN` | the guard's per-strategy cooldown is running (with `nextAt`) |
| `EPOCH_BUDGET_EXHAUSTED` | the 24 h budget is used (with `nextAt`) |
| `NO_ROOM` | the caps or the idle floor leave nothing above the current debt |
| `WITHIN_BAND` | at the target, or the move is under the minimum |

### Trading lane: `flattenToUSDC` intents

This lane only runs when a bounded trading strategy is configured. It reads `getPositionState()` and `limits()`, and prices WETH with Data Feeds only (ETH/USD and USDC/USD), using the same arithmetic as the strategy's `_usdcForWeth` and the strategy's own stale windows.

- It proposes a flatten when the drawdown breaker is set (`BREAKER_FLATTEN`) or when WETH exposure is above `maxExposureBps` (`EXPOSURE_OVER_CAP`).
- `minUsdcOut` is the feed value less min(`flatten.slippageBps`, the strategy's `maxSlippageBps`).
- The fee is 500, the tier the strategy enables at construction.
- Holds: `TRADING_NOT_CONFIGURED`, `READ_FAILED`, `SENTINEL_*`, `STRATEGY_SHUTDOWN`, `NOTHING_TO_FLATTEN`, `FEED_*` and `WITHIN_LIMITS`.

Agent 3A never originates a directional `executeTrade`. That is Agent 4. The encoder supports it for Agent 4 and 3B.

### Sentinel rule

No proposals at WARNING or above, on either lane. The decision, the facts and the reason are still reported and logged. This includes de-risking moves: Agent 1 flags `DEBT_OVER_ALLOCATOR_CAP` as WARNING, so an `OVER_CAP` decrease is held while that flag is up. See the open questions below.

### Deliverability

A proposal carries `deliverable` and the reasons it would not land. The proposal is still made and logged either way, and it is never sent.

- `RECEIVER_NOT_CONFIGURED`: no receiver is deployed for v2 today, so only the payload is encoded and the nonce is a preview.
- `RECEIVER_UNREADABLE`
- `RECEIVER_PAUSED`
- `RECEIVER_WRONG_CHAIN`
- `RECEIVER_TARGET_MISMATCH`: the receiver's `GUARD` or `STRATEGY` is not the target.
- `RECEIVER_NOT_ALLOCATOR`: `AllocatorGuard.allocators(receiver)` is false.
- `RECEIVER_NOT_TRADER`

There is no `eth_call` preflight of `setTargetDebt`. Multicall3 cannot call as the receiver, so the guard's rules are mirrored in TypeScript instead.

## Defaults (conservative; `config.sepolia-v2.json` `rebalancer` block)

| Setting | Value | Why |
| --- | --- | --- |
| `targetDebtBps` | 5000 | half of assets in Aave, well inside the guard's 80% cap |
| `idleBufferBps` | 500 | 5% idle above the guard's 20% floor, so a withdrawal right after a move still clears it |
| `minMoveBps` / `minMoveUnits` | 100 / 1,000,000 | no move under 1% of assets or 1 USDC |
| `increaseMaxLossBps` | 0 | an increase cannot lose |
| `decreaseMaxLossBps` | 1 | Aave rounding only; also capped by the guard |
| `legacyGuardMaxLossBps` | 10 | `BaseConstants.MAX_LOSS_BPS` |
| `epochSeconds` | 86400 | `BaseConstants.EPOCH` |
| `impairedDustUnits` | 1 | `Reporter._impaired` |
| `proposalBlockedFromTier` | WARNING | the M1 rule |
| `reportExpirySeconds` | 900 | report expiry and trade deadline |
| `flatten.slippageBps` / `poolFee` | 100 / 500 | 1% under the feed (and never looser than the strategy); the enabled fee tier |
| `receiver` / `tradingStrategy` | null | neither is deployed for v2 |
| `ethUsdFeed` | `0x4aDC67696bA383F43DD60A9e78F2C97Fbbfc7cb1` | `TestnetConstants.ETH_USD_FEED`; `description()` is "ETH / USD", `decimals()` is 8 (read 14 Dec 2026) |
| `weth` | `0x4200000000000000000000000000000000000006` | `TestnetConstants.WETH`, the only `tokenIn` `flattenToUSDC` accepts; read from config (drift-tested), not hardcoded |

The policy holds without a sentinel verdict, holds an impaired strategy until the loss is reported, and holds on any shutdown.

## Running it

From `cre/peg-rate-verification`:

```bash
npm run rebalancer:propose                                   # live v2: public-RPC eth_calls, JSON
npm run rebalancer:propose -- --markdown --log decisions.jsonl
npm run rebalancer:propose -- --mode fixture --scenario trading-breaker
npm run rebalancer:propose -- --receiver 0x...               # read a receiver for the nonce, encode full reports
npm run rebalancer:propose -- --help
```

`--execute`, `--broadcast`, `--send`, `--sign` and `--private-key` are refused with exit 3, anywhere on the line and also as `--flag=value`. Exit 0 means the run completed.

`--log` appends one JSON line per lane (`veriyield.agent-decision/v1`). Each line has:

- `timestamp` in epoch ms, and USDC as decimal strings, following the agent-activity/v1 conventions
- `agent`, `lane`, `decision` (propose or hold), `code`, `detail`
- `action`, `nonce`, `payload`, `report`, `deliverable`
- `sent: false`

There are 25 fixture scenarios: `live-9dec`, `with-receiver`, `receiver-not-allocator`, `receiver-paused`, `watch-tier`, `warning-hold`, `critical-hold`, `cooldown`, `epoch-exhausted`, `within-band`, `small-move`, `decrease-to-target`, `over-cap`, `no-room`, `impaired`, `vault-shutdown`, `strategy-shutdown`, `not-approved`, `inactive`, `post133-guard`, `trading-breaker`, `trading-exposure`, `trading-within`, `trading-eth-stale` and `rpc-down`. The receiver and trading addresses in fixtures are test-only.

The CRE workflow itself is unchanged. It does not read the `rebalancer` block and does not call the encoder yet. Wiring it in is part of Agent 3B, together with `writeReport` and a receiver.

## Live Base Sepolia (read-only, 14 Dec 2026, 8:00 PM ET, block 71872812)

- Sentinel tier NORMAL. The vault holds 60 USDC, all idle, with no debt.
- **Allocation:** propose `setTargetDebt` 0 to 15 USDC (`INCREASE_TO_TARGET`, limited by `EPOCH_BUDGET`, which is 25% of 60).
- Payload: `0x000000000000000000000000f601913951b09889067badc2ebd582ec9366db460000000000000000000000000000000000000000000000000000000000e4e1c00000000000000000000000000000000000000000000000000000000000000000`
- Not deliverable (`RECEIVER_NOT_CONFIGURED`), and nothing was sent.
- **Trading:** `TRADING_NOT_CONFIGURED`.

## Open questions (for Kevin / the PM)

1. **Target policy.** Is 50% of assets in the Aave strategy (with 5% idle above the guard floor) the intended target? The plan docs in this repo do not describe Agent 3A, so the defaults above are conservative choices.
2. **De-risking at WARNING.** The rule "no proposals at WARNING" also blocks an `OVER_CAP` decrease and a breaker flatten, and Agent 1 raises WARNING for exactly the over-cap case. Should de-risking proposals be allowed at WARNING, as reports are for the keeper?
3. **Decision log.** `veriyield.agent-decision/v1` is the producer-side JSON Lines format (`decisionLog.ts`). Agent 5 serves the same decisions as `veriyield.agent-activity/v1` entries (see `docs/agent-5-activity-api.md`); each entry's `decision` object carries these fields.
4. **Receiver and trading strategy.** Neither is deployed for v2. Agent 3B needs Vault's fresh stack (or a v2 receiver) and the CRE deploy decision.

## Files

- `cre/peg-rate-verification/creReport.ts`: the encoder, constants and nonce helper
- `creReportVectors.ts`: the golden vectors
- `creReport.test.ts`
- `rebalancer.ts`: the engine
- `rebalancerRead.ts`: the multicall layout and decoding
- `decisionLog.ts`: the decision-log line, shared with the Agent 5 API
- `rebalancerCli.ts` and `cre/scripts/rebalancer-propose.ts`: the runner
- `rebalancer.test.ts`
- `config.ts` and `config.sepolia-v2.json`: the `rebalancer` block
- `fixtures.v2.ts`: guard, receiver, trading and ETH/USD fakes
- `contracts/test/CreReportVectors.t.sol` and `contracts/test/fixtures/cre-report-vectors.json`
