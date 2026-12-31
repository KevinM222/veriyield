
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
    expect(byKey.trading.tradingPnl.sinceStart.reason).toBe("NO_INCEPTION_SNAPSHOT");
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
});
