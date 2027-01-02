
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseAgentCards } from "./agentCards";

const fixture = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures/live-agent-activity.json"), "utf8"));

describe("live agent-activity fixture", () => {
  it("maps the saved live payload without Simulation only labels", () => {
    const view = parseAgentCards(fixture, null, { nowMs: Date.parse(fixture.updatedAt) });
    expect(view.isSimulation).toBe(false);
    expect(view.modeBanner).toBeNull();
    const byKey = Object.fromEntries(view.cards.map((card) => [card.key, card]));
    expect(byKey.sentinel.badge.label).toBe("Live (read-only)");
    expect(byKey.keeper.badge.code).toBe(fixture.agents.keeper.status);
    expect(byKey.rebalancer.badge.code).toBe(fixture.agents.rebalancer3b.status);
    expect(byKey.rebalancer.lastAction.type).toContain("No transactions yet");
    expect(byKey.trading.badge.label).toBe("Off");
    expect(byKey.trading.tradingPnl.daily.label).toBe("Daily PnL (v1 Aave strategy)");
    expect(byKey.trading.tradingPnl.daily.available).toBe(true);
    expect(byKey.trading.tradingPnl.sinceStart.pnlUsdc).toBe("Not available yet");
    expect(byKey.trading.tradingPnl.sinceStart.reason).toBe("Tracking starts after the first snapshot");
    expect(byKey.trading.tradingPnl.sinceStart.pnlUsdc).not.toBe("0");
    for (const card of view.cards) {
      expect(card.badge.label).not.toMatch(/Simulation only/i);
    }
  });

  it("shows idle and unknown from the live schema", () => {
    const payload = structuredClone(fixture);
    payload.agents.rebalancer3b.status = "idle";
    payload.agents.keeper.status = "unknown";
    payload.agents.keeper.statusReason = "scan did not cover the live window";
    const view = parseAgentCards(payload, null, { nowMs: Date.parse(payload.updatedAt) });
    const byKey = Object.fromEntries(view.cards.map((card) => [card.key, card]));
    expect(byKey.rebalancer.badge.label).toBe("Live · holding, no recent transactions");
    expect(byKey.rebalancer.lastAction.type).toContain("Holding");
    expect(byKey.rebalancer.lastAction.type).toContain("No transactions yet");
    expect(byKey.keeper.badge.label).toBe("Unknown");
    expect(byKey.keeper.statusReason).toBe("scan did not cover the live window");
  });

  it("shows trading4 idle as holding when it has no recent transactions", () => {
    const payload = structuredClone(fixture);
    payload.agents.trading4.status = "idle";
    payload.agents.trading4.lastActions = [];
    const view = parseAgentCards(payload, null, { nowMs: Date.parse(payload.updatedAt) });
    const trading = view.cards.find((card) => card.key === "trading");
    expect(trading.badge.label).toBe("Live · holding, no recent transactions");
    expect(trading.badge.tone).toBe("live");
    expect(trading.lastAction.type).toBe("Holding · No transactions yet");
  });

  it("leaves the trading4 last action empty when it is off", () => {
    const payload = structuredClone(fixture);
    payload.agents.trading4.status = "off";
    payload.agents.trading4.lastActions = [];
    const view = parseAgentCards(payload, null, { nowMs: Date.parse(payload.updatedAt) });
    const trading = view.cards.find((card) => card.key === "trading");
    expect(trading.badge.label).toBe("Off");
    expect(trading.lastAction).toBeNull();
  });

  it("shows plain-English limits with the API values", () => {
    const view = parseAgentCards(fixture, null, { nowMs: Date.parse(fixture.updatedAt) });
    const rebalancer = view.cards.find((card) => card.key === "rebalancer");
    expect(rebalancer.limits.map((l) => l.label + ": " + l.value)).toEqual([
      "Max deposit cap: 40,000 USDC",
      "Max invested: 100%",
      "Min idle: 0%",
      "Max move per epoch: 25%",
      "Cooldown: 1h",
      "Max loss: 0.10%",
    ]);
  });

  it("never shows an unknown reason code", () => {
    const payload = structuredClone(fixture);
    payload.agents.trading4.pnl.sinceStartReason = "SOME_UNKNOWN_CODE";
    payload.agents.keeper.status = "unknown";
    payload.agents.keeper.statusReason = "SCAN_FAILED";
    const view = parseAgentCards(payload, null, { nowMs: Date.parse(payload.updatedAt) });
    const trading = view.cards.find((card) => card.key === "trading");
    expect(trading.tradingPnl.sinceStart.reason).toBe("Not available yet");
    expect(view.cards.find((card) => card.key === "keeper").statusReason).toBe("Not available yet");
    expect(JSON.stringify(view)).not.toContain("SOME_UNKNOWN_CODE");
  });

  it("names the mark only when the payload names the asset or feed", () => {
    const view = parseAgentCards(fixture, null, { nowMs: Date.parse(fixture.updatedAt) });
    const daily = view.cards.find((card) => card.key === "trading").tradingPnl.daily;
    expect(daily.markLabel).toBeUndefined();
    expect(daily.markSource).toBe("0x4aDC…7cb1");

    const payload = structuredClone(fixture);
    payload.agents.trading4.pnl.feedName = "ETH/USD";
    const named = parseAgentCards(payload, null, { nowMs: Date.parse(payload.updatedAt) });
    expect(named.cards.find((card) => card.key === "trading").tradingPnl.daily.markLabel).toBe("ETH/USD mark");
  });
});
