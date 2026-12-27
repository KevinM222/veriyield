import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { deriveVaultPanelState } from "../_lib/vaultPanelState";
import { VaultPanelView } from "./VaultPanelView";

const ADDRESS = "0x1111111111111111111111111111111111111111";
const HASH = `0x${"cd".repeat(32)}`;

function state(overrides) {
  return deriveVaultPanelState({
    gateEnabled: true,
    gateLabel: "Base Sepolia testnet vault",
    connected: true,
    address: ADDRESS,
    chainId: 84532,
    readStatus: "ready",
    usdcBalance: 5_000_000n,
    allowance: 5_000_000n,
    shares: 2_000_000n,
    maxDeposit: 5_000_000n,
    maxWithdraw: 2_000_000n,
    maxRedeem: 2_000_000n,
    phase: "",
    depositText: "1",
    withdrawText: "1",
    redeemText: "1",
    withdrawLoss: "0",
    redeemLoss: "10",
    ...overrides,
  });
}

function withdrawHtmlFor(viewState, extra = {}) {
  return htmlFor(viewState, { initialActionTab: "withdraw", ...extra });
}

function htmlFor(viewState, extra = {}) {
  return renderToStaticMarkup(createElement(VaultPanelView, {
    state: viewState,
    stats: viewState.showStats ? {
      usdc: "…",
      shares: "…",
      shareValue: "…",
      maxDeposit: "…",
      maxWithdraw: "…",
      maxRedeem: "…",
      pending: viewState.id === "loading",
    } : null,
    depositText: extra.depositText ?? "1",
    withdrawText: extra.withdrawText ?? "1",
    redeemText: extra.redeemText ?? "1",
    withdrawLoss: "0",
    redeemLoss: "10",
    withdrawLabel: viewState.buttons.withdraw.label,
    maxLabel: "Redeem all",
    onDepositText: () => {},
    onWithdrawText: () => {},
    onRedeemText: () => {},
    onWithdrawLoss: () => {},
    onRedeemLoss: () => {},
    onDeposit: () => {},
    onWithdraw: () => {},
    onRedeem: () => {},
    onRedeemAll: () => {},
    onRetry: () => {},
    ...extra,
  }));
}

function controls(html, label) {
  const found = [];
  const re = /<button\b([^>]*)>([\s\S]*?)<\/button>/g;
  let match = re.exec(html);
  while (match) {
    const text = match[2].replace(/<[^>]+>/g, "").trim();
    // The Deposit | Withdraw tab switch is navigation, not an action control.
    if (text === label && !/aria-pressed=/.test(match[1])) found.push(match[1]);
    match = re.exec(html);
  }
  return found;
}

function isDisabled(attrs) {
  return /(?:^|\s)disabled(?:=""|=\"\"|(?=\s|$))/.test(attrs);
}

function allDisabled(html, label) {
  const nodes = controls(html, label);
  expect(nodes.length).toBeGreaterThan(0);
  expect(nodes.every((attrs) => isDisabled(attrs))).toBe(true);
}

function someEnabled(html, label) {
  const nodes = controls(html, label);
  expect(nodes.length).toBeGreaterThan(0);
  expect(nodes.some((attrs) => !isDisabled(attrs))).toBe(true);
}

function sharesHtmlFor(viewState, extra = {}) {
  return htmlFor(viewState, { initialWithdrawMode: "shares", ...extra });
}

describe("VaultPanelView", () => {
  it("renders an inactive manifest with every action disabled", () => {
    const html = htmlFor(state({
      gateEnabled: false,
      gateLabel: "Testnet vault not deployed yet",
      connected: false,
      address: "",
      readStatus: "off",
    }));
    expect(html).toContain("Testnet vault not deployed yet");
    expect(html).toContain("Deposit and withdraw stay off");
    allDisabled(html, "Deposit");
    allDisabled(html, "Withdraw");
    // One Deposit and one Withdraw: the separate Redeem button is gone.
    expect(controls(html, "Redeem")).toHaveLength(0);
    expect(html).not.toContain("Switch to Base Sepolia");
  });

  it("renders disconnected, wrong network, and a switch blocked mid-flow", () => {
    const disconnected = htmlFor(state({
      connected: false,
      address: "",
      readStatus: "off",
      depositText: "",
      withdrawText: "",
      redeemText: "",
    }), { depositText: "", withdrawText: "", redeemText: "" });
    expect(disconnected).toContain("network menu");
    allDisabled(disconnected, "Deposit");
    expect(disconnected).not.toContain("Switch to Base Sepolia");

    const wrong = htmlFor(state({
      chainId: 1,
      readStatus: "off",
      depositText: "",
      withdrawText: "",
      redeemText: "",
    }), { depositText: "", withdrawText: "", redeemText: "" });
    expect(wrong).toContain("Choose Base Sepolia in the network menu.");
    expect(controls(wrong, "Switch to Base Sepolia")).toEqual([]);
    expect(wrong).not.toContain("Switch to Base Sepolia");
    allDisabled(wrong, "Deposit");
    allDisabled(withdrawHtmlFor(state({
      chainId: 1,
      readStatus: "off",
      depositText: "",
      withdrawText: "",
      redeemText: "",
    }), { depositText: "", withdrawText: "", redeemText: "" }), "Withdraw");
    allDisabled(sharesHtmlFor(state({
      chainId: 1,
      readStatus: "off",
      depositText: "",
      withdrawText: "",
      redeemText: "",
    }), { depositText: "", withdrawText: "", redeemText: "" }), "Redeem");

    const mid = htmlFor(state({ chainId: 1, phase: "approve-pending" }));
    expect(mid).toContain("Network changed.");
    expect(mid).toContain("network menu");
    expect(controls(mid, "Switch to Base Sepolia")).toEqual([]);
    allDisabled(mid, "Approval pending…");
  });

  it("renders loading without a fake zero and a read failure with retry", () => {
    const loading = htmlFor(state({
      readStatus: "loading",
      usdcBalance: null,
      shares: null,
      maxDeposit: null,
      maxWithdraw: null,
      maxRedeem: null,
      depositText: "",
      withdrawText: "",
      redeemText: "",
    }), { depositText: "", withdrawText: "", redeemText: "" });
    expect(loading).toContain("Reading vault balances…");
    expect(loading).toContain("Your balance");
    expect(loading).toContain("Wallet USDC (Base Sepolia): …");
    expect(loading).toContain("Share value: …");
    expect(loading).not.toContain("Wallet USDC (Base Sepolia): 0");
    expect(loading).not.toContain("Share value: 0");
    allDisabled(loading, "Deposit");
    expect(controls(loading, "Retry")).toEqual([]);

    const failed = htmlFor(state({
      readStatus: "error",
      usdcBalance: null,
      shares: null,
      maxDeposit: null,
      maxWithdraw: null,
      maxRedeem: null,
    }));
    expect(failed).toContain("The vault balances could not be read.");
    someEnabled(failed, "Retry");
    allDisabled(failed, "Deposit");
  });

  it("shows a zero position and leaves a failed share value unformatted", () => {
    const html = htmlFor(state(), {
      stats: {
        usdc: "0 USDC",
        shares: "0",
        shareValue: "Unavailable",
        maxDeposit: "5 USDC",
        maxWithdraw: "2 USDC",
        maxRedeem: "2 shares",
        pending: false,
      },
    });
    expect(html).toContain("Your balance");
    expect(html).toContain("Your vault shares: 0");
    expect(html).toContain("Share value: Unavailable");
    expect(html).toContain("Wallet USDC (Base Sepolia): 0 USDC");
    expect(html).not.toContain("Share value: 0");
    expect(html).not.toContain("Share value: 2");
  });

  it("renders zero USDC, no shares, and a paused deposit limit", () => {
    const zero = htmlFor(state({
      usdcBalance: 0n,
      shares: 0n,
      maxWithdraw: 0n,
      maxRedeem: 0n,
    }));
    expect(zero).toContain("0 vault USDC");
    expect(zero).toContain("https://app.aave.com/faucet/?marketName=proto_base_sepolia_v3");
    expect(zero).toContain("Not Circle or Coinbase faucets");
    expect(zero).toContain("Test Mode");
    expect((zero.match(/app\.aave\.com\/faucet/g) || []).length).toBe(1);
    expect(zero).toContain("No vault shares yet.");
    allDisabled(zero, "Deposit");
    allDisabled(sharesHtmlFor(state({
      usdcBalance: 0n,
      shares: 0n,
      maxWithdraw: 0n,
      maxRedeem: 0n,
    })), "Redeem");
    allDisabled(sharesHtmlFor(state({
      usdcBalance: 0n,
      shares: 0n,
      maxWithdraw: 0n,
      maxRedeem: 0n,
    })), "Redeem all");

    const noShares = htmlFor(state({ shares: 0n, maxWithdraw: 0n, maxRedeem: 0n }));
    expect(noShares).toContain("No vault shares yet.");
    someEnabled(noShares, "Deposit");
    allDisabled(sharesHtmlFor(state({ shares: 0n, maxWithdraw: 0n, maxRedeem: 0n })), "Redeem");
    allDisabled(sharesHtmlFor(state({ shares: 0n, maxWithdraw: 0n, maxRedeem: 0n })), "Redeem all");

    const paused = htmlFor(state({ maxDeposit: 0n }));
    expect(paused).toContain("Deposits are unavailable.");
    allDisabled(paused, "Deposit");
    someEnabled(withdrawHtmlFor(state({ maxDeposit: 0n })), "Withdraw");
    someEnabled(sharesHtmlFor(state({ maxDeposit: 0n })), "Redeem");
    someEnabled(sharesHtmlFor(state({ maxDeposit: 0n })), "Redeem all");
  });

  it("renders pending approve, pending deposit, a confirmed explorer link, and a failure", () => {
    const approve = htmlFor(state({ phase: "approve" }));
    expect(approve).toContain("Approve USDC in your wallet…");
    allDisabled(approve, "Approve USDC in your wallet…");
    expect(approve).toContain("aria-live=\"polite\"");

    const pending = htmlFor(state({ phase: "deposit-pending" }));
    expect(pending).toContain("Deposit pending…");
    allDisabled(pending, "Deposit pending…");

    const confirmed = htmlFor(state({
      outcome: { ok: true, message: "Deposit confirmed.", hash: HASH },
    }));
    expect(confirmed).toContain("Deposit confirmed.");
    expect(confirmed).toContain(`https://sepolia.basescan.org/tx/${HASH}`);
    expect(confirmed).toContain(HASH);
    someEnabled(confirmed, "Deposit");

    const failed = htmlFor(state({
      outcome: { ok: false, message: "The vault rejected this amount because of rounding (BadAmount)." },
    }));
    expect(failed).toContain("rounding (BadAmount)");
    expect(failed).toContain("role=\"alert\"");
    expect(failed).not.toContain("sepolia.basescan.org");
  });

  it("labels deposit, withdraw, redeem, and approve once each", () => {
    const approved = htmlFor(state());
    expect(controls(approved, "Deposit")).toHaveLength(1);
    expect(controls(approved, "Withdraw")).toHaveLength(0);
    expect(controls(approved, "Redeem")).toHaveLength(0);
    expect(controls(withdrawHtmlFor(state()), "Withdraw")).toHaveLength(1);
    expect(controls(withdrawHtmlFor(state()), "Deposit")).toHaveLength(0);
    const approvedShares = sharesHtmlFor(state());
    expect(controls(approvedShares, "Redeem")).toHaveLength(1);
    expect(controls(approvedShares, "Redeem all")).toHaveLength(1);
    expect(controls(approvedShares, "Withdraw")).toHaveLength(0);

    const needsApprove = htmlFor(state({ allowance: 0n }));
    expect(controls(needsApprove, "Approve, then deposit")).toHaveLength(1);
    expect(controls(needsApprove, "Approve USDC")).toHaveLength(0);
    expect(controls(needsApprove, "Deposit")).toHaveLength(0);
    expect(controls(withdrawHtmlFor(state({ allowance: 0n })), "Withdraw")).toHaveLength(1);
    expect(controls(sharesHtmlFor(state({ allowance: 0n })), "Redeem")).toHaveLength(1);
    expect(needsApprove).not.toContain("Approve and deposit");
  });

  it("prints a wallet rejection once", () => {
    const rejected = "Cancelled in your wallet. Nothing was sent.";
    const html = htmlFor(state({
      outcome: { ok: false, message: rejected },
    }), {
      feedback: { tone: "error", text: rejected },
    });
    expect(html.split(rejected).length - 1).toBe(1);
    expect(html).not.toContain("Transaction rejected.");
  });

  it("gives every balance an explicit unit and labels available amounts", () => {
    const html = htmlFor(state(), {
      stats: {
        usdc: "4900 USDC",
        shares: "99.99889",
        shareValue: "99.999999 USDC",
        maxDeposit: "5 USDC",
        maxWithdraw: "99.999999 USDC",
        maxRedeem: "99.99889 shares",
        pending: false,
      },
    }).replaceAll("<!-- -->", "");
    expect(html).toContain("Your vault shares: 99.99889 vyUSDC-test (≈ 99.999999 USDC)");
    expect(html).toContain("Wallet USDC (Base Sepolia): 4900 USDC");
    expect(html).toContain("Available: 4900 USDC (wallet USDC)");
    expect(withdrawHtmlFor(state(), {
      stats: {
        usdc: "4900 USDC",
        shares: "99.99889",
        shareValue: "99.999999 USDC",
        maxDeposit: "5 USDC",
        maxWithdraw: "99.999999 USDC",
        maxRedeem: "99.99889 shares",
        pending: false,
      },
    }).replaceAll("<!-- -->", "")).toContain("Withdrawable: 99.999999 USDC (from your vault shares)");
    expect(html).not.toContain("Your vault shares: 99.99889<");
  });

  it("does not add units to a loading or unavailable share balance", () => {
    const loading = htmlFor(state(), {
      stats: { usdc: "…", shares: "…", shareValue: "…", maxDeposit: "…", maxWithdraw: "…", maxRedeem: "…", pending: true },
    });
    expect(loading).toContain("Your vault shares: …");
    expect(loading).not.toContain("… vyUSDC-test");
  });
});
