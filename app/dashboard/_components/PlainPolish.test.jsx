// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deriveVaultPanelState } from "../_lib/vaultPanelState";
import { VaultPanelView } from "./VaultPanelView";
import { DetailsSection, bpsToPercent } from "./PlainHelp";

const ADDRESS = "0x1111111111111111111111111111111111111111";

function state(overrides = {}) {
  return deriveVaultPanelState({
    gateEnabled: true,
    gateLabel: "Base Sepolia testnet vault",
    connected: true,
    address: ADDRESS,
    chainId: 84532,
    readStatus: "ready",
    usdcBalance: 5_000_000_000n,
    allowance: 10n ** 30n,
    shares: 2_000_000n,
    maxDeposit: 5_000_000_000n,
    maxWithdraw: 2_000_000n,
    maxRedeem: 2_000_000n,
    phase: "",
    depositText: "1",
    withdrawText: "1",
    redeemText: "1",
    withdrawLoss: "50",
    redeemLoss: "10",
    ...overrides,
  });
}

function renderPanel(handlers = {}) {
  return render(createElement(VaultPanelView, {
    state: state(),
    stats: {
      usdc: "5000 USDC",
      shares: "2",
      shareValue: "2 USDC",
      maxDeposit: "5 USDC",
      maxWithdraw: "2 USDC",
      maxRedeem: "2 vyUSDC-test",
      pending: false,
    },
    depositText: "1",
    withdrawText: "1",
    redeemText: "1",
    withdrawLoss: "50",
    redeemLoss: "10",
    withdrawLabel: "Withdraw",
    maxLabel: "Redeem all",
    onDepositText: () => {},
    onWithdrawText: () => {},
    onRedeemText: () => {},
    onWithdrawLoss: () => {},
    onRedeemLoss: () => {},
    onRetry: () => {},
    ...handlers,
  }));
}

// The Deposit | Withdraw tabs and the USDC | Shares toggle carry aria-pressed;
// they are navigation, not action controls.
function buttonsNamed(name) {
  return screen.queryAllByRole("button").filter((b) => b.textContent.trim() === name && !b.hasAttribute("aria-pressed"));
}

function openTab(name) {
  const tab = [...document.querySelectorAll('[aria-label="Vault action"] button')].find((b) => b.textContent.trim() === name);
  fireEvent.click(tab);
}

afterEach(() => cleanup());

describe("Withdraw panel Amount in toggle", () => {
  it("renders only one Deposit and one Withdraw control", () => {
    renderPanel();
    expect(buttonsNamed("Deposit")).toHaveLength(1);
    expect(buttonsNamed("Withdraw")).toHaveLength(0);
    openTab("Withdraw");
    expect(buttonsNamed("Deposit")).toHaveLength(0);
    expect(buttonsNamed("Withdraw")).toHaveLength(1);
    expect(buttonsNamed("Redeem")).toHaveLength(0);
  });

  it("shows one form at a time behind the Deposit | Withdraw tabs", () => {
    renderPanel();
    expect(screen.getByPlaceholderText("USDC amount")).toBeTruthy();
    expect(screen.queryByPlaceholderText("USDC assets")).toBeNull();
    openTab("Withdraw");
    expect(screen.queryByPlaceholderText("USDC amount")).toBeNull();
    expect(screen.getByPlaceholderText("USDC assets")).toBeTruthy();
  });

  it("USDC mode calls the existing withdraw path", () => {
    const onWithdraw = vi.fn();
    const onRedeem = vi.fn();
    renderPanel({ onWithdraw, onRedeem });
    openTab("Withdraw");
    expect(screen.getByPlaceholderText("USDC assets")).toBeTruthy();
    fireEvent.click(buttonsNamed("Withdraw")[0]);
    expect(onWithdraw).toHaveBeenCalledTimes(1);
    expect(onRedeem).not.toHaveBeenCalled();
  });

  it("Shares mode calls the existing redeem path", () => {
    const onWithdraw = vi.fn();
    const onRedeem = vi.fn();
    const onRedeemAll = vi.fn();
    renderPanel({ onWithdraw, onRedeem, onRedeemAll });
    openTab("Withdraw");
    fireEvent.click(screen.getByRole("button", { name: "Shares" }));
    expect(screen.getByPlaceholderText("Shares")).toBeTruthy();
    expect(screen.queryByPlaceholderText("USDC assets")).toBeNull();
    fireEvent.click(buttonsNamed("Redeem")[0]);
    expect(onRedeem).toHaveBeenCalledTimes(1);
    expect(onWithdraw).not.toHaveBeenCalled();
    fireEvent.click(buttonsNamed("Redeem all")[0]);
    expect(onRedeemAll).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "USDC" }));
    fireEvent.click(buttonsNamed("Withdraw")[0]);
    expect(onWithdraw).toHaveBeenCalledTimes(1);
  });

  it("shows max loss in bps as a percent", () => {
    expect(bpsToPercent("50")).toBe("0.5%");
    expect(bpsToPercent("10")).toBe("0.1%");
    expect(bpsToPercent("100")).toBe("1%");
    expect(bpsToPercent("0")).toBe("0%");
    expect(bpsToPercent("")).toBe("");
    renderPanel();
    openTab("Withdraw");
    expect(screen.getAllByText(/0\.5% max loss/).length).toBeGreaterThan(0);
  });

  it("opens a plain explanation when the ? control is tapped", () => {
    renderPanel();
    openTab("Withdraw");
    const tip = screen.getByRole("button", { name: "What does USDC mean?" });
    expect(screen.queryByText(/50 bps = 0.5%/)).toBeNull();
    fireEvent.click(tip);
    expect(screen.getByText(/50 bps = 0.5%/)).toBeTruthy();
  });
});

describe("Details section", () => {
  it("is collapsed by default", () => {
    const html = renderToStaticMarkup(createElement(DetailsSection, null, createElement("p", null, "hidden")));
    expect(html).toContain("<details");
    expect(html).not.toMatch(/<details[^>]*\sopen/);
  });

  it("keeps the vault limits and share value inside a collapsed Details section", () => {
    renderPanel();
    const details = screen.getByText("Details").closest("details");
    expect(details).toBeTruthy();
    expect(details.open).toBe(false);
    expect(details.textContent).toContain("Share value: 2 USDC");
    expect(details.textContent).toContain("Withdraw limit: 2 USDC");
  });
});

describe("Status, feedback, and Retry stay visible on either tab", () => {
  it("keeps in-flight feedback, the stalled message, Retry, and the balance unit line visible on both tabs", () => {
    const stalled = state({ stalled: true });
    renderPanel({
      state: stalled,
      feedback: { tone: "error", text: "No response from your wallet." },
    });
    for (const tab of ["Deposit", "Withdraw", "Deposit"]) {
      openTab(tab);
      expect(screen.getByText("No response from your wallet.")).toBeTruthy();
      expect(buttonsNamed("Retry").length).toBeGreaterThan(0);
      expect(screen.getByText(/Your vault shares: 2 vyUSDC-test \(≈ 2 USDC\)/)).toBeTruthy();
    }
  });

  it("keeps a pending withdraw state visible after switching to the Deposit tab", () => {
    renderPanel({ state: state({ phase: "withdraw-pending" }) });
    openTab("Withdraw");
    expect(screen.getAllByText("Withdrawal pending…").length).toBeGreaterThan(0);
    openTab("Deposit");
    expect(screen.getAllByText("Withdrawal pending…").length).toBeGreaterThan(0);
  });
});

describe("Withdraw hints (L-2)", () => {
  it("keeps the withdraw rounding hint visible under the USDC form", () => {
    renderPanel();
    openTab("Withdraw");
    const hint = screen.getByText("May return slightly less.");
    expect(hint.closest("details")).toBeNull();
  });

  it("keeps the redeem-all hint out of the inline Shares form", () => {
    renderPanel();
    openTab("Withdraw");
    fireEvent.click(screen.getByRole("button", { name: "Shares" }));
    expect(screen.queryByText("Redeem all uses every share.")).toBeNull();
  });
});
