import { describe, expect, it } from "vitest";
import { buildTxUrl, parseAgentCards } from "./agentCards";

const NOW = Date.parse("2026-12-29T15:00:00.000Z");
const VALID_TX = "0xe79792f50dcbe7b720b68de654fd7f0a12a63147efc83a99b20ee476d5432c09";

const OLD_V2_SIMULATION = {
  ok: true,
  schema: "veriyield.agent-activity/v1",
  updatedAt: "2026-12-29T14:58:00.000Z",
  stale: false,
  persisted: false,
  notice: "Current decisions computed at read time, not a persisted audit history.",
  read: {
    chainId: 84532,
    vault: "0xf12bbafe6c26c402af2c056080bf2bd682e040d0",
    sentinelTier: "WATCH",
  },
  entries: [
    {
      agentId: "agent-1-sentinel",
      mode: "simulation",
      chainId: 84532,
      txHash: null,
      timestamp: NOW - 120_000,
      title: "Sentinel risk tier WATCH",
      decision: { code: "TIER_WATCH", sent: false },
    },
    {
      agentId: "agent-2-keeper",
      mode: "simulation",
      chainId: 84532,
      txHash: null,
      timestamp: NOW - 120_000,
      title: "Keeper: reportStrategy not sent (TOO_SOON)",
      decision: { code: "TOO_SOON", sent: false },
    },
    {
      agentId: "agent-3b-rebalancer",
      mode: "simulation",
      chainId: 84532,
      txHash: null,
      timestamp: NOW - 120_000,
      title: "Rebalancer execute holds (NO_ALLOCATION_PROPOSAL)",
      decision: { code: "NO_ALLOCATION_PROPOSAL", sent: false },
    },
  ],
};

const CHAINLINK_STATUS_OK = {
  ok: true,
  severity: "ok",
  passed: 63,
  total: 63,
  checkedAt: "2026-12-29T14:57:00.000Z",
  dataQuality: { status: "ok" },
};

const NEW_LIVE_PAYLOAD = {
  ok: true,
  schema: "veriyield.agent-activity/v1",
  updatedAt: "2026-12-29T14:59:30.000Z",
  stale: false,
  persisted: true,
  chainId: 84532,
  vault: "0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2",
  agents: [
    {
      agentId: "agent-1-sentinel",
      chainId: 84532,
      status: "live",
      heartbeat: "2026-12-29T14:58:00.000Z",
      actions: [
        { type: "monitor_check", time: "2026-12-29T14:58:00.000Z", chainId: 84532, txHash: null },
      ],
      limits: { maxDepegBps: 200, maxFeedAgeSeconds: 90000 },
    },
    {
      agentId: "agent-2-keeper",
      chainId: 84532,
      status: "live",
      heartbeat: "2026-12-29T14:55:00.000Z",
      signer: "0x76360B6e54132e35F009BA5C9467221093b33f75",
      contract: "0x50fbcf3d2BF63C923b8f710A82AA919714B06513",
      actions: [
        { type: "poke (report + allocate)", time: "2026-12-29T14:02:44.000Z", chainId: 84532, txHash: VALID_TX },
      ],
      limits: { reportIntervalSeconds: 43200, epochMoveBps: 2500 },
    },
    {
      agentId: "agent-3b-rebalancer",
      chainId: 84532,
      status: "paused",
      heartbeat: "2026-12-29T14:50:00.000Z",
      actions: [
        { type: "setTargetDebt", time: "2026-12-29T13:30:00.000Z", chainId: 84532, txHash: VALID_TX },
      ],
      limits: { maxDeltaBps: 2500, minIdleBps: 0 },
    },
    {
      agentId: "agent-4-trading",
      chainId: 84532,
      status: "live",
      heartbeat: "2026-12-29T14:59:00.000Z",
      actions: [
        { type: "executeTrade", time: "2026-12-29T14:40:00.000Z", chainId: 84532, txHash: VALID_TX },
      ],
      limits: { maxTradeUsdc: 500, maxDrawdownPct: 3 },
    },
  ],
  trading: {
    pnl: {
      daily: {
        pnlUsdc: "14.25",
        pnlPct: "0.48",
        maxDrawdownPct: "0.35",
        periodStart: "2026-12-28T15:00:00.000Z",
        periodEnd: "2026-12-29T15:00:00.000Z",
        markPrice: "1550.25",
        markSource: {
          feed: "0x4aDC67696bA383F43DD60A9e78F2C97Fbbfc7cb1",
          roundTime: "2026-12-29T14:59:00.000Z",
        },
        markAge: 60,
        shadowMainnetPnlUsdc: "13.80",
        shadowMainnetPnlPct: "0.46",
      },
      sinceStart: {
        pnlUsdc: "42.10",
        pnlPct: "1.40",
        maxDrawdownPct: "0.90",
        periodStart: "2026-12-25T15:00:00.000Z",
        periodEnd: "2026-12-29T15:00:00.000Z",
        markPrice: "1550.25",
        markSource: {
          feed: "0x4aDC67696bA383F43DD60A9e78F2C97Fbbfc7cb1",
          roundTime: "2026-12-29T14:59:00.000Z",
        },
        markAge: 60,
        shadowMainnetPnlUsdc: "39.50",
        shadowMainnetPnlPct: "1.32",
      },
    },
  },
};

describe("parseAgentCards", () => {
  it("labels the old v2 simulation payload honestly as Simulation only, never Live", () => {
    const view = parseAgentCards(OLD_V2_SIMULATION, CHAINLINK_STATUS_OK, { nowMs: NOW });
    expect(view.ok).toBe(true);
    expect(view.isSimulation).toBe(true);
    expect(view.modeBanner).toMatch(/Simulation only/i);
    expect(view.cards).toHaveLength(4);

    for (const card of view.cards) {
      expect(card.badge.code).toBe("simulation");
      expect(card.badge.label).toBe("Simulation only");
      expect(card.badge.label).not.toMatch(/live/i);
    }

    const keeper = view.cards.find((c) => c.key === "keeper");
    expect(keeper.heartbeatAge).toBe("—");
    expect(keeper.lastAction.txUrl).toBeNull();

    const trading = view.cards.find((c) => c.key === "trading");
    expect(trading.tradingPnl.available).toBe(false);
    expect(trading.tradingPnl.daily.pnlUsdc).toBe("—");
    expect(trading.tradingPnl.daily.maxDrawdownPct).toBe("—");
    expect(trading.tradingPnl.daily.shadowMainnetPnlUsdc).toBe("—");
    expect(trading.tradingPnl.sinceStart.pnlUsdc).toBe("—");
  });

  it("parses the new live Chainlink payload with tx links, limits, and Trading PnL", () => {
    const view = parseAgentCards(NEW_LIVE_PAYLOAD, CHAINLINK_STATUS_OK, { nowMs: NOW });
    expect(view.ok).toBe(true);
    expect(view.isSimulation).toBe(false);
    expect(view.modeBanner).toBeNull();

    const sentinel = view.cards.find((c) => c.key === "sentinel");
    expect(sentinel.badge.label).toBe("Live (read-only)");
    expect(sentinel.heartbeatAge).toBe("2m ago");
    expect(sentinel.limits.some((l) => l.value === "2%")).toBe(true);

    const keeper = view.cards.find((c) => c.key === "keeper");
    expect(keeper.badge.label).toBe("Live");
    expect(keeper.heartbeatAge).toBe("5m ago");
    expect(keeper.lastAction.txUrl).toBe(`https://sepolia.basescan.org/tx/${VALID_TX}`);
    expect(keeper.limits.some((l) => l.value === "12h")).toBe(true);

    const rebalancer = view.cards.find((c) => c.key === "rebalancer");
    expect(rebalancer.badge.label).toBe("Paused");
    expect(rebalancer.heartbeatAge).toBe("10m ago");

    const trading = view.cards.find((c) => c.key === "trading");
    expect(trading.badge.label).toBe("Live");
    expect(trading.heartbeatAge).toBe("1m ago");
    expect(trading.tradingPnl.available).toBe(true);
    expect(trading.tradingPnl.daily.pnlUsdc).toBe("+$14.25");
    expect(trading.tradingPnl.daily.pnlPct).toBe("+0.48%");
    expect(trading.tradingPnl.daily.maxDrawdownPct).toBe("0.35%");
    expect(trading.tradingPnl.daily.shadowMainnetPnlUsdc).toBe("+$13.80");
    expect(trading.tradingPnl.daily.markPrice).toBe("$1,550.25");
    expect(trading.tradingPnl.daily.markSource).toContain("0x4aDC…7cb1");
    expect(trading.tradingPnl.daily.markAge).toBe("1m");
    expect(trading.tradingPnl.sinceStart.pnlUsdc).toBe("+$42.10");
  });

  it("handles missing fields and malformed tx hashes safely", () => {
    const partial = {
      ok: true,
      agents: {
        keeper: { chainId: 84532, status: "off", heartbeat: null, actions: [{ type: "noop", txHash: "not-a-hash" }] },
        trading: { chainId: 84532, status: "off" },
      },
    };
    const view = parseAgentCards(partial, null, { nowMs: NOW });
    const keeper = view.cards.find((c) => c.key === "keeper");
    expect(keeper.badge.label).toBe("Off");
    expect(keeper.heartbeatAge).toBe("—");
    expect(keeper.lastAction.txUrl).toBeNull();
    expect(keeper.limits).toEqual([]);

    const rebalancer = view.cards.find((c) => c.key === "rebalancer");
    expect(rebalancer.badge.label).toBe("Unavailable");
  });

  it("degrades cleanly on API error", () => {
    const view = parseAgentCards(null, null, { nowMs: NOW });
    expect(view.ok).toBe(false);
    expect(view.modeBanner).toMatch(/could not be read/i);
    for (const card of view.cards) {
      expect(card.badge.label).toBe("Unavailable");
      expect(card.heartbeatAge).toBe("—");
    }
  });

  it("uses explorerByChainId and rejects unsafe explorer schemes", () => {
    expect(buildTxUrl(VALID_TX, 421614, { 421614: "https://sepolia.arbiscan.io/" })).toBe(
      `https://sepolia.arbiscan.io/tx/${VALID_TX}`,
    );
    expect(buildTxUrl(VALID_TX, 421614, { 421614: "javascript:alert(1)" })).toBeNull();
    expect(buildTxUrl("0x1234", 84532)).toBeNull();
  });
});
