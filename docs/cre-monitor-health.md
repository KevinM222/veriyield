# Live monitor health: first-day evidence and tuning (4 Dec 2026)

Evidence behind the thresholds and endpoint lists used by `npm run monitor:live` ([cre-live-monitor.md](cre-live-monitor.md)).
All numbers are real reads of public RPCs; nothing was signed or sent.

## State on 4 Dec 2026, 07:19 ET

- PR #64 (Solana monitor) and PR #68 (`monitor:live` + workflow) merged at 06:35 ET. PR #39 is still open (its content is on main).
- `cre-live-monitor` is active on main. **No scheduled run had started 44 minutes after the merge** (expected slots 06:41 and 07:11 ET). GitHub delays the first
  runs of a new schedule and skips slots under load; if there is still no run after a few hours, check Actions > cre-live-monitor (disabled, or the repository's Actions settings).
  No alert issues exist yet (none have been needed).
- The only Actions run so far is #68's own pull_request run (3 Dec, 16:36 ET): `PASS 70/70 (recovered on re-read: monitor)`. The mainnet profile
  failed on its first read and was healthy 60 s later. The artifact did not record *which* check failed, so this PR records the first read in `transientDetails`.

## Ten consecutive local runs, four minutes apart (06:38 to 07:14 ET)

`monitor:live`, all three profiles, public RPCs. Every run exit 0 (no warning, no critical).

| Run (ET) | USDC spread bps | ETH spread bps | SOL: Solana vs Ethereum bps | Sepolia feed age s |
| --- | --- | --- | --- | --- |
| 06:38:07 | 1.82 | 19.70 | 129.67 | 85232 |
| 06:42:07 | 1.82 | 45.76 | 126.77 | 85472 |
| 06:46:08 | 1.82 | 45.75 | 119.81 | 85713 |
| 06:50:08 | 1.82 | 45.77 | 126.48 | 85953 |
| 06:54:08 | 1.82 | 45.77 | 149.98 | 86193 |
| 06:58:08 | 1.82 | 31.71 | 204.08 | 31 (heartbeat landed 06:57:38) |
| 07:02:09 | 1.82 | 29.31 | 205.96 | 271 |
| 07:06:09 | 1.82 | 13.66 | 190.02 | 511 |
| 07:10:09 | 1.82 | 19.36 | 179.93 | 751 |
| 07:14:10 | 1.82 | 38.79 | 14.14 | 992 |

What it shows:

- **USDC/USD spread** is flat at 1.82 bps (the stablecoin feeds sit on their 24 h heartbeats). Limits 50 / 200 bps are far away.
- **ETH/USD spread** was 14 to 46 bps in a calm hour. Part of that is structural: feeds only update on their deviation threshold or heartbeat, and the Ethereum
  feed was 3,000 to 3,700 s old at the finalized block while Polygon's was under 15 s. The earlier 217 bps warning (3 Dec afternoon ET) was a fast market: ETH fell
  about 2% in a few hours. Coinbase 5-minute candles over the last 10 days show how often a move of that size fits in the finalization window:

  | Window | p50 | p95 | p99 | p99.9 |
  | --- | --- | --- | --- | --- |
  | 15 min | 15 bps | 76 | 150 | 232 |
  | 30 min | 23 bps | 108 | 192 | 322 |
  | 60 min | 34 bps | 149 | 273 | 411 |

  At 30 minutes of skew the 200 bps limit is crossed in roughly 1 window in 100 in this volatility regime, so a false warning every day or two is expected without the
  aligned re-check. The 200 bps limit itself is left unchanged (it still catches a wrong feed).
- **SOL/USD (Solana vs Ethereum)** drifted 120 to 206 bps while the Ethereum SOL/USD feed sat unchanged at 67.926, then fell to 14 bps when it updated. The 300 bps warning
  has only about 1.5x headroom over the peak seen, so expect an occasional warning here; it clears when the Ethereum feed updates (deviation threshold or 24 h heartbeat).
- **Sepolia USDC/USD feed** moved 85,232 s to 86,193 s old, then refreshed at 06:57:38 ET (round ...888 to ...889, 86,403 s after the previous one).

### Aligned re-check on real data

With the ETH/USD limit lowered to 5, 12 and 20 bps in a local config copy (real RPCs, 07:00 ET) the finalized spread was 28.02 bps and the aligned `latest` spread 25.03 bps:
outcome `confirmed`, check left failed. So the aligned read does not hide a real disagreement (here the Ethereum feed really was 25 bps above Optimism's, because it had not yet
hit its deviation threshold). The `explained` path (finalized spread wide, aligned reads agree) is covered by unit tests; it needs a fast market to occur live.

## Public RPC probe (`npm run probe:rpcs`, 4 Dec 2026)

Every endpoint answers `eth_chainId` and an `eth_call` at `finalized`, and its feed round is within 300 s of the primary's.

| Chain | Usable | Notes |
| --- | --- | --- |
| Ethereum | 3 of 3 | 1rpc.io took 12.7 s on one probe: keep it last |
| Base | 3 of 3 | |
| Arbitrum | 3 of 3 after the change | `arbitrum-one-rpc.publicnode.com` returns **HTTP 403** ("Archive requests require a personal token") for `finalized` calls, so it never worked as a fallback and was removed; Tenderly and 1RPC (both in Arbitrum's provider list) were added |
| OP Mainnet | 2 of 2 | dRPC and Tenderly were rejected: their `finalized` round was 14 min older than Optimism's own endpoint |
| Polygon | 5 of 5 (was 1) | all five from Polygon's RPC docs; OnFinality (429) and Tatum (no `finalized`) were rejected |
| Avalanche | 2 of 2 | dRPC rejected: finalized round about 6 minutes behind |
| Base Sepolia | 2 of 2 | |
| Solana | 2 of 2 | `getHealth` ok |

Providers define `finalized` differently, which is why a fallback endpoint has to be checked for lag and not just for liveness.

## The Sepolia vault's feed: what the monitor now says

The deposit hook rejects the USDC/USD round at 90,000 s (`BaseConstants.STALENESS` = 86,400 heartbeat + 3,600 margin). On 4 Dec the round was 23.9 h old at
06:51 ET, 1 h 06 min before the cutoff, and refreshed on schedule at 06:57:38 ET (new `updatedAt` 1796385458, answer 0.99965747; next cutoff 07:57:38 ET on 5 Dec).
`sepolia-usdc-feed-freshness` is now graded: warning when the round is more than 300 s past the heartbeat, critical within 900 s of the cutoff (see the runbook). Both
numbers are config (`feedLateGraceSeconds`, `feedCriticalHeadroomSeconds`) and the cutoff is derived from `feedHeartbeatSeconds + stalenessMarginSeconds`; a test reads
`BaseConstants.sol` and fails if the config and the contract drift apart.

A related clock to watch: `strategy last reported ... s ago (max 172800s)` was 124,060 s at 06:54 ET. It reaches its limit about 13.5 hours later unless someone calls the reporter.

## Decisions for Kevin

1. Keep issue creation at warning severity (current), or use `--issues-min critical` in the schedule so only criticals open an issue (SOL/USD vs Ethereum and ETH/USD spreads can produce occasional warnings)?
2. The Sepolia feed warning opens at heartbeat + 300 s, which is 55 minutes before the cutoff, so at least one 30-minute run should raise it first. The critical level (900 s before the cutoff) is
   shorter than the schedule interval, so treat the warning as the lead-time alert. Raise `feedCriticalHeadroomSeconds` (for example 2,400) if you want the critical issue to be the early one.
3. If no scheduled run appears within a few hours, open Actions > cre-live-monitor and check that workflows are enabled for the repository.
