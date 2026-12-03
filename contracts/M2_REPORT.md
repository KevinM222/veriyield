# M2 report — VeriYield vault on a Base fork

M3 hardening (fuzz campaign, static-analysis triage, the TL72 mask, and the
USDC/USD heartbeat) is in `contracts/M3_REPORT.md`.

Fork only. No broadcast, no private key, no funded account. USDC in the tests is
minted on the fork through Circle's master minter. Pinned fork block: **63924848**
on `https://mainnet.base.org` (chain id 8453). If that block is pruned, the test
setup falls back to the RPC's latest head.

Foundry 1.10.1, solc 0.8.28, optimizer 200, cancun.

## Tests

`forge test` after the final CEI edits:

| Suite | Result |
|---|---|
| LaunchTest | 8 passed |
| IntegrationTest | 11 passed |
| GovernanceTest | 7 passed |
| AllocatorGuardTest | 4 passed (each fuzz test: **256 runs**) |
| InvariantTest | 1 passed |

**31 tests passed, 0 failed.**

Invariant configuration in `foundry.toml`: `runs = 20`, `depth = 15`,
`fail_on_revert = false`. The run reported **20 runs, 300 calls, 0 reverts**.
Handler calls: allocate 39, deposit 43, enableTwoKey 44, lowerCap 41, report 38,
roundTrip 50, withdraw 45. I1 through I12 each have an `invariant_*` function.
This is Foundry only. Medusa/Echidna at 1M runs was not executed.

The deploy script `script/DeployFork.s.sol --tc DeployFork` was dry-run on the
fork. It reverts under `forge script --broadcast` / `--resume`. The constructor
runs the same post-deploy assertions and completed (example vault
`0xbab810Df6070e4Baa51B1b3DC36bc3938157D62c` in that simulation; addresses change
per run).

### Gas (single calls on the fork, from the integration tests)

These include Foundry's call overhead. They are not a formal snapshot.

| Call | Gas |
|---|---|
| Deposit 39,990 USDC (idle, no Aave) | 360,036 |
| Withdraw 1,000 USDC from idle | 118,227 |
| Redeem the rest from idle | 103,552 |
| Allocate 10,000 USDC into Aave | 558,000 |
| Report the strategy after 30 days | 288,317 |

## Static analysis

Slither 0.11.6, `src/` only (libs, tests, and scripts filtered), after the
checks-effects edits:

| Impact | Count |
|---|---|
| High | 0 |
| Medium | 10 |
| Low | 27 |
| Informational | 67 |

Medium triage, all accepted as false positives:

- **unused-return (6).** Chainlink `latestRoundData` values are used; Slither
  mis-reads the try/catch destructure. Aave `withdraw`'s return is the amount
  freed, and a shortfall is already a loss or a revert in the caller. The seed
  `deposit` return and the vault `process_report` return are not needed: the
  reporter event uses the strategy `report()` figures.
- **incorrect-equality (3).** `supplied == 0` and `amount == 0` skip an empty
  Aave call. The seed assertion checks the burn address balance is non-zero.
- **divide-before-multiply (1).** `_rollEpoch` turns a whole number of epochs
  back into seconds (`steps * 1 days`). The product is exact. A modulo form of
  the same line was tried and Slither scored it High as a weak PRNG, which it
  is not, so the multiply form stays.

Reentrancy findings dropped out after the epoch meter, the report timestamp, and
the one-time `accepted` flags were written before the external calls. Fund-moving
entry points also use `nonReentrant`.

Aderyn 0.6.8 was built from the release source tarball (the published linux
binary URL returned 404) and run on `src/` (1,237 nSLOC, 88 detectors):

| Category | Count |
|---|---|
| High | 1 |
| Low | 11 |

The high is one detector, "state change after external call", with 18 sites.
They are view calls followed by local accounting (`AllocatorGuard` reading
`totalAssets` / `totalIdle` before it charges the epoch meter), one-time
deploy writes (`commitVault`, `commitStrategy`, the launch constructor's
immutable stores), and events emitted after a call that is already behind
`nonReentrant` or is a one-shot accept. None is an unguarded USDC callback.
USDC has no hook. The low findings are centralization (the timelocks and the
guardian, which is the design), an empty `post_deposit` (required not to
revert), numeric literals, `nonReentrant` not being the first modifier,
PUSH0, and unchecked returns already covered in the Slither triage. An unused
`TwoKeyOff` error Aderyn flagged was deleted before this count.

## Spec checks that were open

**`revoke_strategy` removes the strategy from `default_queue`.** Yes. VaultV3.vy
`_revoke_strategy` rebuilds the queue without that strategy (v3.1.1, around the
loop that copies `default_queue`). Fork test
`test_revokeStrategyRemovesItFromTheQueue` adds debt, pulls it to zero, revokes,
and asserts the queue is empty. `force_revoke_strategy` does the same while
writing the debt off as a loss. `use_default_queue` stays false. No role can call
`set_use_default_queue` or `set_default_queue` because `QUEUE_MANAGER` is in the
forbidden mask.

**USDC/USD heartbeat.** Not re-confirmed on data.chain.link. The page
`https://data.chain.link/feeds/base/base/usdc-usd` returned HTTP 429 to this
environment and did not render a heartbeat number. A secondary index (evmquery)
lists **86,400 seconds** for `0x7e860098F58bBFC8648a4311b374B1D669a2bc6B`, which
matches the spec's third-party figure and the earlier on-chain age of about
23.7h. At fork block 63924848 the feed's `updatedAt` was current, so this run
did not observe a 24h gap. Staleness stays **90,000 seconds** (24h + 1h) as
specified. Someone should still read the heartbeat off data.chain.link in a
browser before mainnet. The sequencer feed answered 0 (up) on that block.

## Deviations from spec v1.1

1. **TL72 bitmask is 7303, not the printed 7431.** The named bits
   (ADD+REVOKE+FORCE_REVOKE+MAX_DEBT+MIN_IDLE+PROFIT_UNLOCK+DEBT_PURCHASER)
   sum to 7303. The integer 7431 is those bits with MAX_DEBT removed and
   DEPOSIT_LIMIT added. Granting 7431 would let TL72 move the deposit hook and
   would stop it setting max debt. The named roles are what is granted.
   `test_roleBitsMatchNamedRoles` locks this in. Guardian 8384 and TL48 256
   match the spec.

2. **The Aave v3 lender template is pinned and not compiled.**
   `Schlagonia/tokenized-aave-v3` at `60be2a3` pulls Yearn periphery auctions and
   Uniswap swappers, and it exposes `onlyManagement` setters. StrategyManagerLock
   is not allowed to have those. `VeriYieldAaveV3Lender` keeps the template's
   supply / withdraw / liquidity-cap idea and nothing else. aUSDC yield accrues.
   Incentive rewards are not claimed or sold. Supply-cap and pause bits match
   Aave's reserve configuration; on this fork USDC is not paused and the supply
   cap is 230,000,000 whole tokens.

3. **Yearn's BaseStrategy is compiled against OpenZeppelin v5.7.0.** The
   tokenized-strategy repo pins OZ 4.9.5. The files we import only need the
   ERC20 type and the IERC interfaces, and they compile unchanged. Yearn source
   was not edited. The live TokenizedStrategy at
   `0x3110D1Eec90f0651C18e75AD37711A8777342504` is the delegatecall target; we
   do not deploy it.

4. **Timelock canceller bootstrap.** OZ's constructor grants `CANCELLER_ROLE`
   only to proposers, and `admin = address(0)` still leaves the timelock itself
   as admin. GuardianModule could not be a canceller at genesis without a
   follow-up that waits the delay. The launch contract is a temporary admin,
   grants the module `CANCELLER_ROLE`, and renounces in the same transaction.
   Afterwards only the timelock holds `DEFAULT_ADMIN_ROLE`. That is the spec's
   self-administered end state.

5. **Seed happens before the hook is installed.** A paused hook cannot accept
   the 10 USDC seed. The launch contract sets `deposit_limit` to max, deposits
   10 USDC to `0x000000000000000000000000000000000000dEaD`, then installs the
   hook, which starts paused. Further deposits wait for TL48 `unpauseDeposits`.

6. **Initial parameters are applied inside the launch transaction**, while the
   launch contract is the temporary role manager. It then zeroes its own roles
   and transfers the role manager. A 48h/72h wait is not simulated inside that
   transaction. `test_timelockDelayAndCancel` schedules, warps, cancels, and
   executes a real timelock operation, including `updateDelay`.

7. **Oracle bounds are constants.** There is no setter and no
   `OracleParamsUpdated` emission. Loosening them means TL48 replacing the hook.
   `answeredInRound >= roundId` is an extra fail-closed check on top of the
   spec's round sanity rules.

8. **First allocation is not cooled down.** `lastMove == 0` means the strategy
   has never moved. The spec's `timestamp >= lastMove + cooldown` is already
   true on Base, whose clock is far past 1970-01-01 plus one hour. The explicit
   zero check keeps the rule obvious and lets local tests run at timestamp 1.

9. **The epoch meter charges the requested delta**, including when the vault
   fills only part of it. A no-op (`updated == current`) reverts and rolls the
   charge back.

10. **Safes are addresses, not Safe contracts.** Owner, guardian, and allocator
    are distinct addresses passed into the launch. The module cannot read a
    Safe threshold. `enableTwoKeyShutdown` is still owner-only and one-way.
    Cap raises revert until that flag is true.

11. **`confirmShutdown` is available before the switch** if a live proposal
    exists. Guardian-alone `shutdownVault` is also available until the switch.
    After the switch, `shutdownVault` reverts. There is no function that clears
    `twoKeyShutdown`.

## Still to verify before a live deploy

- Heartbeat on data.chain.link in a browser (item above).
- Medusa or Echidna at the review-checklist run count. Foundry's 300 calls are
  not a substitute.
- Aderyn, once a binary or a newer Rust build is available.
- A real Safe deployment and `getThreshold() >= 2` before `enableTwoKeyShutdown`.
  This milestone does not deploy Safes and does not send a transaction.
- Whether Yearn's `process_report` profit figures should be what the Reporter
  event stores. It currently stores the strategy `report()` return values, as
  the spec's keeper step describes.
- Gas under a production allocator path with the vault already holding a profit
  unlock. The numbers above are a cold fork.
