// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("wagmi", () => ({
  useReadContracts: () => ({ data: undefined, isError: false, isPlaceholderData: false, refetch: () => Promise.resolve() }),
}));

import { InfoTip } from "./PlainHelp";
import { VaultOraclePanel } from "./VaultOraclePanel";
import { formatGuardrailRows, selectGuardrailRows } from "../_lib/vaultLimits";

afterEach(() => cleanup());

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
    minIdleBps: 2_000n,
    epochMoveBps: 2_500n,
    cooldown: 3_600n,
    strategyConfig: [true, 40_000_000_000n, 8_000n],
  };

  it("formats the strategy cap, idle floor, epoch move cap, and deposit cap from chain reads", () => {
    const view = formatGuardrailRows(live);
    expect(view.status).toBe("live");
    expect(view.rows.map((row) => row.label + ": " + row.value)).toEqual([
      "Strategy cap: 80% of vault assets · up to 40,000 USDC",
      "Idle floor: 20% (601.999914 USDC now)",
      "Epoch move cap: 25% · cooldown 1 hour",
      "Deposit cap: 1,000,000 USDC",
    ]);
    for (const row of view.rows) expect(row.tip.length).toBeGreaterThan(10);
  });

  it("marks an unread value Unavailable instead of a default", () => {
    const view = formatGuardrailRows({ ...live, strategyConfig: null });
    expect(view.rows[0].value).toBe("Unavailable");
    expect(view.rows[1].value).toMatch(/^20%/);
  });

  it("shows nothing off Base Sepolia", () => {
    expect(selectGuardrailRows({ enabled: false, ...live })).toEqual({ status: "off", rows: [] });
  });

  it("replaces the browser-only risk preview on the dashboard", () => {
    const page = readFileSync("app/dashboard/page.js", "utf8");
    expect(page).toContain("Guardrails (on-chain)");
    expect(page).not.toMatch(/Risk Profile|Adjust Guardrails|guardrailSession|maxExposure/);
  });
});
