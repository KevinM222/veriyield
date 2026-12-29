# Agent 5: the agent activity API

Two read-only routes for the dashboard's agent panel and decision feed. This PR is the API, the mapping, the producers and the tests. It does **not** touch `app/dashboard`, the Activity Log card or the SI Agent card: VeriYield Functionality renders the feed.

- `GET /api/agent-activity`: `veriyield.agent-activity/v1`
- `GET /api/agent-policy`: `veriyield.agent-policy/v1`

The contract is the one locked with VeriYield Functionality on 12 Dec 2026: no PUT in M1, the field is `maxAllowedTier`, the `*At` fields are ISO-8601 strings, the entry `timestamp` is epoch milliseconds, and USDC amounts are decimal strings (or `null`).

## What the feed is, and is not

**Current decisions computed at read time, not a persisted audit history.** Each response says so (`notice`, `persisted: false`).

- A request reads the live Base Sepolia **v1** vault (`0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2`), its guard, TestnetKeeper, Reporter, and Chainlink feeds. It does not simulate the shut-down v2 vault. `lastActions` are attributed by `tx.from` / `tx.to` (and `AllocationRequested.caller` when present). A keeper poke is never listed under rebalancer3b. Trading stays `off` while `tradingStrategy` is null. Additive status `idle` means authorized and previously active, but no action inside the live window.
- No key, no secret, no signer, no `sendTransaction`, no `writeReport`. The agents are propose-only; every entry has `decision.sent: false`.
- Nothing is stored. There is no hash chain and no history: Vercel has no durable disk and no store is configured. A real audit trail needs storage or the 1.17 runner-published log.
- Base Sepolia v1 is the live stack this route reports. Additive `agents` fields cover sentinel, keeper, rebalancer3b, and trading4.
- It is an off-chain runner on the VeriYield server, not a CRE DON run (`runner.creDonRun: false`).

Route posture is copied from `/api/chainlink-status`: Node runtime, `force-dynamic`, `no-store` on every response (also the CDN headers), one in-memory copy for 60 s, one flight at a time, a 20 s timeout, and the last good answer (marked `stale: true`) for up to 5 minutes if a refresh fails, then 503.

## GET /api/agent-activity

Query parameters (all optional; an unknown, repeated or malformed one is a 400):

| Param | Meaning |
| --- | --- |
| `wallet` | a 0x address (any case, matched lowercase); matches an entry's `address` or `actor` |
| `source` | `chainlink`, `guardrail`, `agent_firm` or `agent`. This side returns entries only for `chainlink`; the others are valid and empty so Functionality can merge them later without a schema change |
| `limit` | 1 to 200, default 50 (out of range is a 400, not a clamp) |
| `cursor` | opaque, from `nextCursor` |
| `agentId`, `outcome`, `category` | exact filters |
| `since` | epoch ms; entries with `timestamp >= since` |

Response:

```json
{
  "ok": true,
  "schema": "veriyield.agent-activity/v1",
  "updatedAt": "2026-12-15T02:10:00.000Z",
  "stale": false,
  "persisted": false,
  "notice": "Current decisions computed at read time, not a persisted audit history. ...",
  "runner": { "type": "off-chain-runner", "creDonRun": false, "...": "..." },
  "enforcement": { "mode": "none", "runtimeSeenAt": null },
  "read": { "chainId": 84532, "network": "eip155:84532", "label": "Base Sepolia v1 vault", "vault": "0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2", "sentinelTier": "NORMAL", "monitor": null, "reads": { "vault": true, "keeper": true, "guard": true }, "blockNumbers": { "check": "...", "keeper": "...", "rebalancer": "..." } },
  "agents": { "sentinel": { "chainId": 84532, "heartbeat": "...", "status": "live", "lastActions": [], "limits": {} }, "keeper": {}, "rebalancer3b": {}, "trading4": { "status": "off", "pnl": null } },
  "entries": [ ... ],
  "nextCursor": "o1.50"
}
```

### Entry

```json
{
  "id": "agent-3a-rebalancer:INCREASE_TO_TARGET:71884428:setTargetDebt:allocation",
  "seq": null,
  "timestamp": 1797300000000,
  "source": "chainlink",
  "category": "rebalance_proposal",
  "title": "Rebalancer proposes setTargetDebt (INCREASE_TO_TARGET)",
  "outcome": "info",
  "reasoning": "propose setTargetDebt 0.000000 -> 15.000000 ...",
  "agentId": "agent-3a-rebalancer",
  "intentId": null,
  "correlationId": null,
  "mode": "simulation",
  "chainId": 84532,
  "network": "eip155:84532",
  "address": "0xf12bbafe6c26c402af2c056080bf2bd682e040d0",
  "actor": null,
  "txHash": null,
  "prevHash": null,
  "hash": null,
  "chainlink": { "severity": "warning", "tier": "NORMAL", "passed": 31, "total": 31, "schemaRef": "veriyield.rebalancer/v1" },
  "decision": { "code": "INCREASE_TO_TARGET", "action": "setTargetDebt", "lane": "allocation", "nonce": "1", "amounts": { "currentDebt": "0.000000", "targetDebt": "15.000000", "minUsdcOut": null }, "payload": "0x...", "report": null, "deliverable": false, "blockNumber": "71884428", "sent": false, "requiresHumanSignature": false }
}
```

Ids are deterministic: `agent : code : block : action` (plus the lane or the proposal id when two entries would collide, and `#n` as a last resort). The same chain state gives the same ids, so a UI polling every minute does not see duplicates.

### Mapping from the three agents

| Agent (`agentId`) | Entries | `category` | `outcome` |
| --- | --- | --- | --- |
| Agent 1 sentinel (`agent-1-sentinel`) | one tier entry per read | `risk_tier` | NORMAL `ok`, WATCH `info`, WARNING `warning`, CRITICAL `critical` |
| | one per alert | `risk_alert` | by the alert's tier |
| | one per unsigned guardian proposal | `guardian_proposal` | by the proposal's tier; `requiresHumanSignature: true` |
| Agent 2 keeper (`agent-2-keeper`) | one per due call | `keeper_due` | `info` |
| | one per skipped call | `keeper_skip` | `ok` (TOO_SOON, NOTHING_TO_BOOK, TEND_UNSUPPORTED, TEND_NOT_READY), `blocked` (SENTINEL_HOLD, STRATEGY_SHUTDOWN, VAULT_SHUTDOWN, INACTIVE, REPORTER_LACKS_ROLE, REPORTER_MISWIRED, PREFLIGHT_REVERTED), `error` (READ_FAILED, DATA_UNAVAILABLE) |
| Agent 3A rebalancer (`agent-3a-rebalancer`) | one per lane: the `veriyield.agent-decision/v1` line | `rebalance_proposal` / `rebalance_hold` | proposal `info`; hold `ok` (COOLDOWN, EPOCH_BUDGET_EXHAUSTED, NO_ROOM, WITHIN_BAND, TRADING_NOT_CONFIGURED, NOTHING_TO_FLATTEN, WITHIN_LIMITS), `blocked` (SENTINEL_HOLD, VAULT_SHUTDOWN, STRATEGY_*, FEED_STALE, FEED_BAD_ROUND, FEED_DEPEG), `error` (READ_FAILED, SENTINEL_UNAVAILABLE, FEED_UNREADABLE) |

The Agent 3A lines come from `decisionLog.ts` (`decisionLogEntries`), the same function `rebalancer:propose --log` uses, so the CLI log and the API carry identical decision fields. `veriyield.agent-decision/v1` is therefore the producer-side format and `agent-activity/v1` the API format; the `decision` object on each entry is the bridge. A drift test fails if a new keeper or rebalancer code is added without an outcome.

## GET /api/agent-policy

A read-only snapshot labeled **"Enforced by agent runner"**. It takes no parameters and does no RPC read.

- `policy`: `enabled: false`, `mode: "off"`, `maxPerCallUsdc`, `maxSpendUsdcPerPeriod`, `period`, `maxCallsPerPeriod`, `maxQuoteDriftBps`, `walletAddress`, `appliesTo`, `updatedAt` all `null`; `failMode: "closed"`; empty `capabilityAllowlist` and `allowedNetworks`; `source: "repo-config"`; `configHash` is the keccak256 of the canonical policy and agent settings. The x402 spend gate is off until the Agent Firm integration (1.17).
- `maxAllowedTier`: the highest tier at which the agents still propose, from the configured block tiers (`keeper.tendBlockedFromTier`, `rebalancer.proposalBlockedFromTier`): the strictest of them, today WATCH.
- `usage`: every field `null`. `availableSkills`: `[]`.
- `enforcement`: `{ mode: "runner-config", runtimeSeenAt: null, hardCeilings: { maxPerCallUsdc: null, maxSpendUsdcPerPeriod: null } }`. `runtimeSeenAt` is null because no runner heartbeat is published yet, so a UI should show "Runner not seen".
- additive `agents`: each agent's `proposeOnly`, `blockedFromTier`, `maxAllowedTier` and key settings.

**PUT, POST, PATCH and DELETE return 405** (`Allow: GET, HEAD, OPTIONS`) on both routes. M1 has no write path.

## Assumptions Functionality should confirm

The lock does not say these; each one is a conservative choice.

1. `seq`, `prevHash` and `hash` are `null` (nothing is persisted or chained). `nextCursor` is an opaque offset (`o1.<n>`) into the current response, not a `seq`.
2. Every agent entry has `source: "chainlink"`. `agent` (from the 12 Dec message) is accepted as a fourth `source` filter value and returns `[]`.
3. `mode` is `"simulation"` on every entry (the agents are propose-only; nothing executes), although the reads are live.
4. `agentId` is `agent-1-sentinel`, `agent-2-keeper` or `agent-3a-rebalancer`. `category` values are the ones in the table.
5. `outcome`: WATCH and proposals are `info`; `blocked` means an agent held on a rule (sentinel tier, shutdown, stale feed); `error` means a read failed.
6. `address` is the public v2 vault; `actor` is `null` (the agents hold no wallet). `wallet` therefore matches only the vault.
7. `chainlink.severity` is the run's overall monitor severity (`ok|warning|critical`), not per entry. `tier` is Agent 1's tier. `passed`/`total` count the monitor's non-informational checks.
8. `intentId` is set only for a flatten proposal; `correlationId` and `txHash` are always `null`. `guardrail` and `agentFirm` are omitted.
9. Additive fields not in the lock, safe to ignore: entry `decision`; response `persisted`, `notice`, `runner`, `read`; policy `label`, `notice`, `agents`.
10. `timestamp` and `updatedAt` are the time the decisions were computed. With the 60 s cache a response can be up to a minute old; `stale: true` means a refresh failed and an older result is being served.
11. `limit` above 200 or below 1, an unknown parameter and a malformed `wallet`, `since` or `cursor` are 400s. `since` is epoch ms.
12. Policy: `period` is `null` (not `"day"`); `maxAllowedTier` is the agents' tier gate, not the x402 gate's; `enforcement.runtimeSeenAt` is `null`.

## Files

- `cre/peg-rate-verification/agentActivity.ts` (+ `.test.ts`): the read pass, the entries, the query and the policy snapshot. Pure of I/O.
- `cre/peg-rate-verification/decisionLog.ts`: the shared `decisionLogEntries`, moved out of `rebalancerCli.ts` (which re-exports it).
- `app/api/agent-activity/route.js`, `_lib/handlers.js`, `_lib/http.js` (+ tests) and `app/api/agent-policy/route.js`, `_lib/handlers.js` (+ tests).
- `rebalancer.ts` and `config.sepolia-v2.json`: the WETH address now comes from the `rebalancer.weth` config (drift-tested against `TestnetConstants.WETH`).
- `zod` is now a direct dependency of the root package: the routes import the CRE config and agent modules, which use it. It was already installed (hoisted).
