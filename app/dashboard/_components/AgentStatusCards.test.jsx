import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { parseAgentCards } from "../_lib/agentCards";
import { AgentStatusCardsView } from "./AgentStatusCards";

const NOW = Date.parse("2026-12-29T15:00:00.000Z");
const VALID_TX = "0xe79792f50dcbe7b720b68de654fd7f0a12a63147efc83a99b20ee476d5432c09";

describe("AgentStatusCardsView", () => {
  it("renders loading state", () => {
    const html = renderToStaticMarkup(
      createElement(AgentStatusCardsView, { loading: true, cards: [] }),
    );
    expect(html).toContain("Reading agent status");
  });

  it("renders simulation state with Preview banner and no Live badge", () => {
    const model = parseAgentCards(
      {
        ok: true,
        persisted: false,
        read: { chainId: 84532, vault: "0xf12bbafe6c26c402af2c056080bf2bd682e040d0" },
        entries: [{ agentId: "agent-2-keeper", mode: "simulation", title: "Keeper skip", decision: { sent: false } }],
      },
      { ok: true, passed: 63, total: 63, checkedAt: "2026-12-29T14:58:00.000Z" },
      { nowMs: NOW },
    );
    const html = renderToStaticMarkup(createElement(AgentStatusCardsView, { loading: false, ...model }));
    expect(html).toContain("Simulation only");
    expect(html).toContain("Sentinel");
    expect(html).toContain("Keeper");
    expect(html).toContain("Rebalancer (3B)");
    expect(html).toContain("Trading (4)");
    expect(html).not.toContain("EVM Chains");
    expect(html).not.toContain("MATIC");
  });

  it("renders live state with explorer tx links and Trading PnL", () => {
    const model = parseAgentCards(
      {
        ok: true,
        persisted: true,
        chainId: 84532,
        vault: "0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2",
        agents: [
          { agentId: "agent-1-sentinel", chainId: 84532, status: "live", heartbeat: "2026-12-29T14:59:00.000Z" },
          {
            agentId: "agent-2-keeper",
            chainId: 84532,
            status: "live",
            heartbeat: "2026-12-29T14:56:00.000Z",
            actions: [{ type: "poke", time: "2026-12-29T14:50:00.000Z", chainId: 84532, txHash: VALID_TX }],
            limits: { reportIntervalSeconds: 43200 },
          },
          { agentId: "agent-3b-rebalancer", chainId: 84532, status: "paused", heartbeat: "2026-12-29T14:55:00.000Z" },
          { agentId: "agent-4-trading", chainId: 84532, status: "live", heartbeat: "2026-12-29T14:59:00.000Z" },
        ],
        trading: {
          pnl: {
            daily: {
              pnlUsdc: "12.50",
              pnlPct: "0.42",
              maxDrawdownPct: "0.30",
              markPrice: "1550.00",
              markSource: "0x4aDC67696bA383F43DD60A9e78F2C97Fbbfc7cb1",
              markAge: 45,
              shadowMainnetPnlUsdc: "11.90",
              shadowMainnetPnlPct: "0.40",
            },
            sinceStart: {
              pnlUsdc: "35.00",
              pnlPct: "1.18",
              maxDrawdownPct: "0.85",
              markPrice: "1550.00",
              markSource: "0x4aDC67696bA383F43DD60A9e78F2C97Fbbfc7cb1",
              markAge: 45,
              shadowMainnetPnlUsdc: "33.10",
              shadowMainnetPnlPct: "1.11",
            },
          },
        },
      },
      null,
      { nowMs: NOW },
    );
    const html = renderToStaticMarkup(createElement(AgentStatusCardsView, { loading: false, ...model }));
    expect(html).toContain(`https://sepolia.basescan.org/tx/${VALID_TX}`);
    expect(html).toContain("+$12.50");
    expect(html).toContain("+$35.00");
    expect(html).toContain("Shadow mainnet (simulated)");
    expect(html).toContain("Live (read-only)");
    expect(html).toContain("Paused");
    expect(html).not.toContain("EVM Chains");
    expect(html).not.toContain("MATIC");
  });

  it("renders unavailable state cleanly", () => {
    const model = parseAgentCards(null, null, { nowMs: NOW });
    const html = renderToStaticMarkup(createElement(AgentStatusCardsView, { loading: false, ...model }));
    expect(html).toContain("Agent activity could not be read");
    expect(html).toContain("Unavailable");
  });
});
