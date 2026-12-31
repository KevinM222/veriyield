// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../_hooks/useChainStatus", () => ({
  useChainStatus: () => ({ explorerByChainId: undefined }),
}));

const { AgentStatusCards } = await import("./AgentStatusCards");

const NOW = Date.parse("2026-12-29T15:00:00.000Z");
const activity = {
  ok: true,
  persisted: true,
  chainId: 84532,
  agents: [
    { agentId: "agent-2-keeper", chainId: 84532, status: "live", heartbeat: new Date(NOW).toISOString() },
    { agentId: "agent-3b-rebalancer", chainId: 84532, status: "idle", heartbeat: new Date(NOW).toISOString() },
  ],
};

let mode;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  mode = "ok";
  vi.stubGlobal("fetch", vi.fn(async (path) => {
    if (path === "/api/chainlink-status") return new Response(JSON.stringify({ ok: true }), { status: 200 });
    if (mode === "http") return new Response("{}", { status: 503 });
    if (mode === "network") throw new Error("offline");
    return new Response(JSON.stringify(activity), { status: 200 });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function advance(ms) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

describe("Agent status refresh", () => {
  it.each(["http", "network"])("keeps cards and marks them stale after a failed %s refresh, then recovers", async (failure) => {
    render(createElement(AgentStatusCards));
    await advance(0);
    const badge = () => screen.getByTestId("agent-badge-keeper");
    expect(badge().className).toContain("emerald");
    expect(screen.queryByTestId("agent-refresh-failed")).toBeNull();

    mode = failure;
    await advance(60_000);
    expect(screen.getByTestId("agent-card-keeper")).toBeTruthy();
    expect(screen.getByTestId("agent-refresh-failed").textContent).toBe("Last updated 1 min ago, refresh failed");
    expect(screen.getByText(/· Stale/)).toBeTruthy();
    for (const el of document.querySelectorAll('[data-testid^="agent-badge-"]')) {
      expect(el.className).not.toContain("emerald");
    }

    await advance(30_000);
    expect(screen.getByTestId("agent-refresh-failed").textContent).toBe("Last updated 1 min ago, refresh failed");

    mode = "ok";
    await advance(30_000);
    expect(screen.queryByTestId("agent-refresh-failed")).toBeNull();
    expect(badge().className).toContain("emerald");
  });

  it("keeps the initial unavailable state when the first load fails", async () => {
    mode = "http";
    render(createElement(AgentStatusCards));
    await advance(0);
    expect(screen.getByText(/Agent activity could not be read/)).toBeTruthy();
    expect(screen.queryByTestId("agent-refresh-failed")).toBeNull();
  });
});
