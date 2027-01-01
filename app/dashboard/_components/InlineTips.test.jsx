// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

const hookMock = vi.hoisted(() => ({ hook: null }));

vi.mock("wagmi", () => ({
  useReadContracts: ({ contracts }) => {
    const list = contracts || [];
    if (hookMock.hook && list.some((c) => c.functionName === "launchUnpaused")) {
      const h = hookMock.hook;
      return {
        data: [h.cap, h.pausedUntil, h.launchUnpaused, "0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2", h.remaining]
          .map((result) => ({ status: "success", result })),
        isError: false,
        isPlaceholderData: false,
        refetch: () => Promise.resolve(),
      };
    }
    return { data: undefined, isError: false, isPlaceholderData: false, refetch: () => Promise.resolve() };
  },
}));

import { InfoTip } from "./PlainHelp";
import { VaultOraclePanel } from "./VaultOraclePanel";
import { formatGuardrailRows, selectGuardrailRows } from "../_lib/vaultLimits";
import { VaultPanelView } from "./VaultPanelView";
import { deriveVaultPanelState } from "../_lib/vaultPanelState";

afterEach(() => {
  cleanup();
  hookMock.hook = null;
});

describe("InfoTip inline icon", () => {
  it("renders a small info icon instead of a ? pill", () => {
    render(createElement(InfoTip, { term: "idle floor", text: "Idle floor: kept unlent." }));
    const tip = screen.getByRole("button", { name: "What does idle floor mean?" });
    expect(tip.textContent).toBe("ⓘ");
    expect(tip.textContent).not.toContain("?");
    expect(tip.className).not.toMatch(/rounded-full/);
    expect(tip.className).not.toMatch(/\bborder-gray/);
    expect(tip.className).not.toMatch(/\bbg-gray/);
    expect(tip.className).toMatch(/bg-transparent/);
    expect(tip.className).toMatch(/align-baseline/);
    expect(tip.className).toMatch(/!min-h-0/);
  });

  it("keeps a 44px-wide tap area through a transparent pseudo-element, clamped to its own line vertically", () => {
    render(createElement(InfoTip, { term: "keeper", text: "Keeper: moves funds." }));
    const tip = screen.getByRole("button", { name: "What does keeper mean?" });
    expect(tip.className).toMatch(/before:h-full/);
    expect(tip.className).not.toMatch(/before:h-11/);
    expect(tip.className).toMatch(/before:w-11/);
  });

  it("is glued to the text before it with a word joiner", () => {
    const { container } = render(createElement("p", null, "Keeper registered.", createElement(InfoTip, { term: "keeper", text: "Keeper: moves funds." })));
    expect(container.textContent).toContain("registered.\u2060");
    expect(container.querySelector("span.whitespace-nowrap")).toBeTruthy();
  });

  it("has an aria-label and toggles the same tip text with aria-expanded", () => {
    render(createElement(InfoTip, { term: "deposit cap", text: "Deposit cap: the most USDC the vault will hold in total." }));
    const tip = screen.getByRole("button", { name: "What does deposit cap mean?" });
    expect(tip.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("note")).toBeNull();
    fireEvent.click(tip);
    expect(tip.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("note").textContent).toBe("Deposit cap: the most USDC the vault will hold in total.");
    fireEvent.keyDown(tip, { key: "Enter" });
    fireEvent.click(tip);
    expect(tip.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("note")).toBeNull();
  });
});

describe("Vault card dedupe", () => {
  function renderPanel(chainId = 84532) {
    return render(createElement(VaultOraclePanel, {
      chainId,
      chainlink: { status: "live", usdcUsd: { status: "live", price: 0.9999, updatedAt: Math.floor(Date.now() / 1000) - 600 } },
      peg: { text: "USDC/USD $0.9999", live: true, status: "live", inBand: true },
      address: "",
      connected: false,
    }));
  }

  it("drops Status: Deployed and the Testnet vault pointer on Base Sepolia", () => {
    const { container } = renderPanel(84532);
    expect(container.textContent).not.toContain("Status: Deployed");
    expect(container.textContent).not.toContain("See the Testnet vault below.");
  });

  it("keeps the not-deployed status on a network without a vault", () => {
    const { container } = renderPanel(8453);
    expect(container.textContent).toMatch(/Status: Not deployed/);
  });

  it("moves a healthy USDC/USD price and freshness into collapsed Details", () => {
    const { container } = renderPanel(84532);
    const price = screen.getByText("USDC/USD $0.9999");
    const details = price.closest("details");
    expect(details).toBeTruthy();
    expect(details.open).toBe(false);
    const main = [...container.querySelectorAll("p")].filter((p) => !p.closest("details"));
    expect(main.some((p) => p.textContent.includes("USDC/USD"))).toBe(false);
  });

  it("keeps a stale USDC/USD price visible outside Details", () => {
    render(createElement(VaultOraclePanel, {
      chainId: 84532,
      chainlink: { status: "live", usdcUsd: { status: "stale", price: 0.99, updatedAt: Math.floor(Date.now() / 1000) - 100_000 } },
      peg: { text: "USDC/USD stale", live: false, status: "stale" },
      address: "",
      connected: false,
    }));
    expect(screen.getByText("USDC/USD stale").closest("details")).toBeNull();
  });
});

describe("Guardrails (on-chain) rows", () => {
  const live = {
    cap: 1_000_000_000_000n,
    totalAssets: 3_009_999_573n,
    minIdleBps: 0n,
    epochMoveBps: 2_500n,
    cooldown: 3_600n,
    strategyConfig: [true, 40_000_000_000n, 10_000n],
    totalDebt: 1_761_446_389n,
    totalIdle: 1_248_553_184n,
  };

  it("formats the strategy cap, idle floor, epoch move cap, and deposit cap from chain reads", () => {
    const view = formatGuardrailRows(live);
    expect(view.status).toBe("live");
    expect(view.rows.map((row) => row.label + ": " + row.value)).toEqual([
      "Strategy cap: 100% of vault assets (now about 3,010 USDC) · hard max 40,000 USDC",
      "Whole vault (all depositors): Invested: 58.5% (1,761.446389 USDC in strategy · 1,248.553184 USDC idle)",
      "Idle floor: 0% (no minimum idle required)",
      "Epoch move cap: 25% · cooldown 1 hour",
      "Deposit cap: 1,000,000 USDC",
    ]);
    for (const row of view.rows) expect(row.tip.length).toBeGreaterThan(10);
  });

  it("marks an unread value Unavailable instead of a default", () => {
    const view = formatGuardrailRows({ ...live, strategyConfig: null });
    expect(view.rows[0].value).toBe("Unavailable");
    expect(view.rows[1].value).toMatch(/^Invested: 58\.5%/);
    expect(view.rows[2].value).toMatch(/^0%/);
    expect(view.status).toBe("partial");
  });

  it("shows nothing off Base Sepolia", () => {
    expect(selectGuardrailRows({ enabled: false, ...live })).toEqual({ status: "off", rows: [] });
  });

  it("shows the 100% cap and 0% idle floor read from the guard after the Dec 31 setParams", () => {
    const view = formatGuardrailRows({
      ...live,
      minIdleBps: 0n,
      strategyConfig: [true, 40_000_000_000n, 10_000n],
      totalDebt: 3_009_999_573n,
      totalIdle: 0n,
    });
    expect(view.status).toBe("live");
    expect(view.rows.map((row) => row.label + ": " + row.value)).toEqual([
      "Strategy cap: 100% of vault assets (now about 3,010 USDC) · hard max 40,000 USDC",
      "Whole vault (all depositors): Invested: 100% (3,009.999573 USDC in strategy · 0 USDC idle)",
      "Idle floor: 0% (no minimum idle required)",
      "Epoch move cap: 25% · cooldown 1 hour",
      "Deposit cap: 1,000,000 USDC",
    ]);
  });

  it("shows the vault card fee line as 0% on the v1 testnet vault", () => {
    const html = renderToStaticMarkup(createElement(VaultPanelView, { state: deriveVaultPanelState({ gateEnabled: true, gateLabel: "Base Sepolia testnet vault", connected: false, chainId: 84532, readStatus: "ready" }) }));
    expect(html).toContain("Fees: 0% (testnet)");
    expect(html).not.toContain("8% of profit");
  });

  it("replaces the browser-only risk preview on the dashboard", () => {
    const page = readFileSync("app/dashboard/page.js", "utf8");
    expect(page).toContain("Guardrails (on-chain)");
    expect(page).not.toMatch(/Risk Profile|Adjust Guardrails|guardrailSession|maxExposure/);
  });
});

describe("Vault card warnings stay in the main view (M2, M3, M4, M5)", () => {
  const now = () => Math.floor(Date.now() / 1000);
  function renderVault({ chainlink, peg }) {
    return render(createElement(VaultOraclePanel, { chainId: 84532, chainlink, peg, address: "", connected: false }));
  }
  function mainParagraphs(container) {
    return [...container.querySelectorAll("p")].filter((p) => !p.closest("details")).map((p) => p.textContent);
  }
  function expectInMainView(container, text) {
    const hits = screen.getAllByText(text);
    expect(hits.some((node) => node.closest("details") === null)).toBe(true);
    expect(mainParagraphs(container).some((t) => t.includes(text))).toBe(true);
  }

  it("M2: keeps a loading USDC/USD price visible outside Details", () => {
    const { container } = renderVault({
      chainlink: { status: "loading", usdcUsd: { status: "loading" } },
      peg: { text: "USDC/USD …", live: false, status: "loading" },
    });
    expectInMainView(container, "USDC/USD …");
    expectInMainView(container, "USDC/USD feed …");
  });

  it("M3: keeps an off-peg USDC/USD price and its depeg warning visible outside Details", () => {
    const { container } = renderVault({
      chainlink: { status: "live", usdcUsd: { status: "live", price: 1.05, updatedAt: now() - 600 } },
      peg: { text: "USDC/USD $1.05 (outside 2% band)", live: true, status: "live", inBand: false },
    });
    expectInMainView(container, "USDC/USD $1.05 (outside 2% band) · oracle would block a depeg");
  });

  it("M4: keeps an unavailable USDC/USD price visible outside Details", () => {
    const { container } = renderVault({
      chainlink: { status: "live", usdcUsd: { status: "unavailable" } },
      peg: { text: "USDC/USD unavailable", live: false, status: "unavailable" },
    });
    expectInMainView(container, "USDC/USD unavailable");
    expectInMainView(container, "USDC/USD feed is unavailable.");
  });

  it("M5: shows the full hook line with the pause warning in the main view when deposits are not unpaused", () => {
    hookMock.hook = { cap: 1_000_000_000_000n, pausedUntil: 0n, launchUnpaused: false, remaining: 996_990_000_000n };
    const { container } = renderVault({
      chainlink: { status: "live", usdcUsd: { status: "live", price: 0.9999, updatedAt: now() - 600 } },
      peg: { text: "USDC/USD $0.9999", live: true, status: "live", inBand: true },
    });
    const main = mainParagraphs(container);
    expect(main.some((t) => t.startsWith("Hook cap ") && t.includes("deposits not unpaused"))).toBe(true);
  });

  it("M5: shows the full hook line with the pause warning in the main view when a pause window is set", () => {
    hookMock.hook = { cap: 1_000_000_000_000n, pausedUntil: BigInt(now() + 3600), launchUnpaused: true, remaining: 996_990_000_000n };
    const { container } = renderVault({
      chainlink: { status: "live", usdcUsd: { status: "live", price: 0.9999, updatedAt: now() - 600 } },
      peg: { text: "USDC/USD $0.9999", live: true, status: "live", inBand: true },
    });
    const main = mainParagraphs(container);
    expect(main.some((t) => t.startsWith("Hook cap ") && t.includes("pause window set"))).toBe(true);
  });

  it("shows only remaining room in the main view when the hook is not paused", () => {
    hookMock.hook = { cap: 1_000_000_000_000n, pausedUntil: 0n, launchUnpaused: true, remaining: 996_990_000_000n };
    const { container } = renderVault({
      chainlink: { status: "live", usdcUsd: { status: "live", price: 0.9999, updatedAt: now() - 600 } },
      peg: { text: "USDC/USD $0.9999", live: true, status: "live", inBand: true },
    });
    const main = mainParagraphs(container);
    expect(main).toContain("Remaining room 996,990 USDC");
    expect(main.some((t) => t.startsWith("Hook cap "))).toBe(false);
  });
});
