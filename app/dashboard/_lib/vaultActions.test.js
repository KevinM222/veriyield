import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import testnetVaultAbi from "../../../contracts/abi/TestnetVault.json";
import baseSepoliaManifest from "../../../contracts/deployments/base-sepolia.json";
import {
  LIVE_HOOK,
  LIVE_STRATEGY,
  LIVE_USDC,
  LIVE_VAULT,
  dryRunVaultManifest,
  injectedVaultManifest,
} from "../../../tests/fixtures/baseSepoliaManifests";
import {
  BASE_SEPOLIA_PANEL_NOTICE,
  CHAIN_ACCOUNT_MISMATCH_MESSAGE,
  FORBIDDEN_MAX_LOSS_BPS,
  NETWORK_CHANGED_MESSAGE,
  REPLACED_TX_MESSAGE,
  REDEEM_DEFAULT_MAX_LOSS_BPS,
  USDC_DECIMALS,
  WITHDRAW_DEFAULT_MAX_LOSS_BPS,
  WITHDRAW_REVERT_HINT,
  buildChainWrite,
  canSubmitAmount,
  REDEEM_ALL_HINT,
  clampWithdrawAssets,
  formatTokenAmount,
  withdrawSubmitLabel,
  parseTokenAmount,
  realActivityCopy,
  redeemMaxShares,
  runVaultFlow,
  vaultLifecycleEntry,
  selectMaxLoss,
  testnetVaultGate,
  txFailureMessage,
  unsupportedNetworkCopy,
  vaultUserAbi,
  vaultWrite,
  withdrawFailureMessage,
} from "./vaultActions";

const VAULT = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const HOOK = "0x0000000000000000000000000000000000000001";
const OWNER = "0x1111111111111111111111111111111111111111";
const HASH = `0x${"ab".repeat(32)}`;

function liveManifest(overrides = {}) {
  return {
    kind: "base-sepolia-testnet",
    chainId: 84532,
    broadcast: true,
    vault: VAULT,
    usdc: USDC,
    hook: HOOK,
    ...overrides,
  };
}

describe("testnet vault manifest gating", () => {
  it("enables the committed live manifest and keeps a broadcast:false copy inactive", () => {
    const gate = testnetVaultGate();
    expect(gate.enabled).toBe(true);
    expect(gate.broadcast).toBe(true);
    expect(gate.vault).toBe(baseSepoliaManifest.vault);
    expect(gate.chainId).toBe(84532);
    expect(gate.usdc).toBe(baseSepoliaManifest.usdc);
    expect(gate.hook).toBe(baseSepoliaManifest.hook);
    expect(baseSepoliaManifest.vault.toLowerCase()).toBe(LIVE_VAULT.toLowerCase());
    expect(baseSepoliaManifest.usdc.toLowerCase()).toBe(LIVE_USDC.toLowerCase());
    expect(baseSepoliaManifest.strategy.toLowerCase()).toBe(LIVE_STRATEGY.toLowerCase());
    expect(baseSepoliaManifest.hook.toLowerCase()).toBe(LIVE_HOOK.toLowerCase());

    const inactive = testnetVaultGate({ ...baseSepoliaManifest, broadcast: false });
    expect(inactive.enabled).toBe(false);
    expect(inactive.broadcast).toBe(false);
    expect(inactive.label).toBe("Testnet vault not deployed yet");
    expect(inactive.chainId).toBe(84532);
    expect(inactive.vault).toBeNull();
    expect(inactive.usdc).toBeNull();
    expect(inactive.hook).toBeNull();
  });

  it("enables only a Base Sepolia broadcast with valid vault and USDC addresses", () => {
    const gate = testnetVaultGate(liveManifest());
    expect(gate.enabled).toBe(true);
    expect(gate.vault).toBe(VAULT);
    expect(gate.usdc).toBe(USDC);
    expect(gate.hook).toBe(HOOK);
    expect(gate.chainId).toBe(84532);

    const published = {
      kind: "base-sepolia-testnet",
      chainId: 84532,
      broadcast: true,
      vault: LIVE_VAULT,
      usdc: LIVE_USDC,
      strategy: LIVE_STRATEGY,
    };
    const gateOn = testnetVaultGate(published);
    expect(gateOn.enabled).toBe(true);
    expect(gateOn.broadcast).toBe(true);
    expect(gateOn.vault).toBe(published.vault);
    expect(gateOn.usdc).toBe(published.usdc);
    expect(gateOn.chainId).toBe(84532);
    expect(USDC_DECIMALS).toBe(6);

    const inactive = testnetVaultGate({ ...published, broadcast: false });
    expect(inactive.enabled).toBe(false);
    expect(inactive.broadcast).toBe(false);
    expect(inactive.vault).toBeNull();
    expect(inactive.usdc).toBeNull();
    expect(inactive.hook).toBeNull();
  });

  it("stays inactive when broadcast is missing, false, or not a boolean", () => {
    for (const broadcast of [false, "true", 1, undefined]) {
      const gate = testnetVaultGate(liveManifest({ broadcast }));
      expect(gate.enabled).toBe(false);
      expect(gate.broadcast).toBe(false);
      expect(gate.label).toBe("Testnet vault not deployed yet");
      expect(gate.vault).toBeNull();
      expect(gate.usdc).toBeNull();
      expect(gate.hook).toBeNull();
    }
    const dryRun = testnetVaultGate(dryRunVaultManifest());
    expect(dryRun.enabled).toBe(false);
    expect(dryRun.vault).toBeNull();
    expect(dryRun.hook).toBeNull();
  });

  it("stays inactive for the wrong chain, kind, or address", () => {
    const cases = [
      liveManifest({ chainId: 8453 }),
      liveManifest({ chainId: 1 }),
      liveManifest({ kind: "mainnet" }),
      liveManifest({ vault: "0x0000000000000000000000000000000000000000" }),
      liveManifest({ usdc: "0x1234" }),
      liveManifest({ vault: null }),
      liveManifest({ usdc: "" }),
      injectedVaultManifest({ chainId: 8453 }),
      injectedVaultManifest({ vault: null, usdc: "" }),
    ];
    for (const manifest of cases) {
      const gate = testnetVaultGate(manifest);
      expect(gate.enabled).toBe(false);
      expect(gate.vault).toBeNull();
      expect(gate.usdc).toBeNull();
      expect(gate.hook).toBeNull();
    }
  });

  it("can enable without a hook, and still ignores a zero hook", () => {
    expect(testnetVaultGate(liveManifest({ hook: null })).enabled).toBe(true);
    expect(testnetVaultGate(liveManifest({ hook: null })).hook).toBeNull();
    const zeroHook = testnetVaultGate(liveManifest({
      hook: "0x0000000000000000000000000000000000000000",
    }));
    expect(zeroHook.enabled).toBe(true);
    expect(zeroHook.hook).toBeNull();
  });
});

describe("maxLoss selection", () => {
  it("defaults withdraw to 0 bps and redeem to a small explicit tolerance", () => {
    expect(WITHDRAW_DEFAULT_MAX_LOSS_BPS).toBe(0n);
    expect(REDEEM_DEFAULT_MAX_LOSS_BPS > 0n).toBe(true);
    expect(REDEEM_DEFAULT_MAX_LOSS_BPS < 100n).toBe(true);
    expect(REDEEM_DEFAULT_MAX_LOSS_BPS).not.toBe(FORBIDDEN_MAX_LOSS_BPS);
    expect(selectMaxLoss("withdraw", "").maxLoss).toBe(0n);
    expect(selectMaxLoss("withdraw", null).maxLoss).toBe(0n);
    expect(selectMaxLoss("redeem", "").maxLoss).toBe(REDEEM_DEFAULT_MAX_LOSS_BPS);
  });

  it("accepts a small explicit value and rejects 10000 and anything above 100 bps", () => {
    expect(selectMaxLoss("withdraw", "0")).toEqual({ ok: true, maxLoss: 0n });
    expect(selectMaxLoss("redeem", "10")).toEqual({ ok: true, maxLoss: 10n });
    expect(selectMaxLoss("redeem", "100").ok).toBe(true);
    expect(selectMaxLoss("redeem", "101").ok).toBe(false);
    expect(selectMaxLoss("withdraw", "10000").ok).toBe(false);
    expect(selectMaxLoss("redeem", 10_000).ok).toBe(false);
    expect(selectMaxLoss("redeem", FORBIDDEN_MAX_LOSS_BPS).ok).toBe(false);
    expect(selectMaxLoss("redeem", "1.5").ok).toBe(false);
    expect(selectMaxLoss("redeem", "-1").ok).toBe(false);
  });

  it("always builds the 4-arg withdraw and redeem calls", () => {
    const withdraw = vaultWrite("withdraw", {
      assets: 1_500_000n,
      receiver: OWNER,
      owner: OWNER,
      maxLoss: "",
    });
    expect(withdraw.ok).toBe(true);
    expect(withdraw.functionName).toBe("withdraw");
    expect(withdraw.args).toEqual([1_500_000n, OWNER, OWNER, 0n]);
    expect(withdraw.args).toHaveLength(4);

    const redeem = vaultWrite("redeem", {
      shares: 2n,
      receiver: OWNER,
      owner: OWNER,
      maxLoss: "",
    });
    expect(redeem.args).toEqual([2n, OWNER, OWNER, REDEEM_DEFAULT_MAX_LOSS_BPS]);
    expect(redeem.args).toHaveLength(4);

    expect(vaultWrite("redeem", {
      shares: 2n,
      receiver: OWNER,
      owner: OWNER,
      maxLoss: "10000",
    }).ok).toBe(false);

    const deposit = vaultWrite("deposit", { assets: 5n, receiver: OWNER });
    expect(deposit).toEqual({ ok: true, functionName: "deposit", args: [5n, OWNER] });
  });

  it("drops the 3-arg withdraw and redeem overloads from the ABI the UI calls", () => {
    expect(testnetVaultAbi.some((item) => item.name === "withdraw" && item.inputs.length === 3)).toBe(true);
    expect(testnetVaultAbi.some((item) => item.name === "redeem" && item.inputs.length === 3)).toBe(true);
    const withdraws = vaultUserAbi.filter((item) => item.name === "withdraw");
    const redeems = vaultUserAbi.filter((item) => item.name === "redeem");
    expect(withdraws).toHaveLength(1);
    expect(redeems).toHaveLength(1);
    expect(withdraws[0].inputs.map((input) => input.name)).toEqual(["assets", "receiver", "owner_", "maxLoss"]);
    expect(redeems[0].inputs.map((input) => input.name)).toEqual(["shares", "receiver", "owner_", "maxLoss"]);
    expect(vaultUserAbi.some((item) => item.inputs.length === 3 || item.inputs.length === 5)).toBe(false);
    expect(vaultUserAbi.some((item) => item.type === "error" && item.name === "TooMuchLoss")).toBe(true);
    expect(vaultUserAbi.some((item) => item.type === "error" && item.name === "BadAmount")).toBe(true);
  });
});

describe("amount parsing", () => {
  it("parses USDC amounts as 6-decimal units", () => {
    expect(parseTokenAmount("1")).toEqual({ ok: true, amount: 1_000_000n });
    expect(parseTokenAmount("1.5")).toEqual({ ok: true, amount: 1_500_000n });
    expect(parseTokenAmount(" 0.000001 ")).toEqual({ ok: true, amount: 1n });
    expect(parseTokenAmount("0002.50")).toEqual({ ok: true, amount: 2_500_000n });
    expect(formatTokenAmount(1_500_000n)).toBe("1.5");
    expect(formatTokenAmount(1n)).toBe("0.000001");
    expect(formatTokenAmount(0n)).toBe("0");
  });

  it("rejects empty, zero, negative, scientific, and extra-decimal amounts", () => {
    for (const input of ["", "   ", "0", "0.0", "-1", "1e6", "1.0000001", "abc", ".5"]) {
      expect(parseTokenAmount(input).ok).toBe(false);
    }
    expect(parseTokenAmount("1.0000001").error).toMatch(/6 decimal/);
  });

  it("treats a zero vault limit as unavailable and blocks amounts above the limit", () => {
    expect(canSubmitAmount(1n, 0n)).toEqual({ ok: false, error: "Unavailable" });
    expect(canSubmitAmount(1n, null).ok).toBe(false);
    expect(canSubmitAmount(5n, 4n).ok).toBe(false);
    expect(canSubmitAmount(4n, 4n)).toEqual({ ok: true });
  });
});

describe("real activity copy", () => {
  it("logs a confirmed transaction without the simulated label", () => {
    const copy = realActivityCopy("deposit", "1.5 USDC", HASH);
    expect(copy.event).toBe("Deposit");
    expect(copy.detail).toContain(HASH);
    expect(copy.event.toLowerCase()).not.toContain("simulated");
    expect(copy.detail.toLowerCase()).not.toContain("simulated");
    expect(realActivityCopy("withdraw", "1 USDC", HASH).event).toBe("Withdrawal");
    expect(realActivityCopy("deposit", "1 USDC", "0x123")).toBeNull();
    expect(realActivityCopy("approve", "1 USDC", HASH).event).toBe("USDC approval");
  });

  it("distinguishes a rejected wallet prompt from a failed transaction", () => {
    expect(txFailureMessage({ name: "UserRejectedRequestError", shortMessage: "User rejected the request." }))
      .toBe("Cancelled in your wallet. Nothing was sent.");
    expect(txFailureMessage({ code: 4001 })).toBe("Cancelled in your wallet. Nothing was sent.");
    expect(txFailureMessage({ message: "execution reverted" })).toBe("Transaction failed.");
  });

  it("maps a chain or account mismatch to the switch-back message", () => {
    const mismatch = new Error("The current chain of the connector does not match the connection's chain.");
    mismatch.name = "ConnectorChainMismatchError";
    expect(txFailureMessage(mismatch)).toBe(CHAIN_ACCOUNT_MISMATCH_MESSAGE);
    expect(txFailureMessage({ message: "chain mismatch" })).toBe(CHAIN_ACCOUNT_MISMATCH_MESSAGE);
    expect(txFailureMessage({ name: "ConnectorAccountNotFoundError", message: "connector account not found" }))
      .toBe(CHAIN_ACCOUNT_MISMATCH_MESSAGE);
    expect(withdrawFailureMessage(mismatch)).toBe(CHAIN_ACCOUNT_MISMATCH_MESSAGE);
    expect(withdrawFailureMessage({ message: "execution reverted" }))
      .toBe(`Transaction failed. ${WITHDRAW_REVERT_HINT}`);
    expect(withdrawFailureMessage({ code: 4001 })).toBe("Cancelled in your wallet. Nothing was sent.");
  });
});

describe("Base Sepolia network copy", () => {
  it("points chain 84532 at the testnet vault panel and leaves other networks unchanged", () => {
    const portfolio = "This network isn't supported. Switch to a supported network to see balances.";
    const actions = "This network isn't supported. Switch to a supported network to deposit or withdraw.";
    expect(unsupportedNetworkCopy(84532, portfolio)).toBe(BASE_SEPOLIA_PANEL_NOTICE);
    expect(unsupportedNetworkCopy(84532, actions)).toBe(BASE_SEPOLIA_PANEL_NOTICE);
    expect(unsupportedNetworkCopy(84532, "Unsupported network")).toBe(BASE_SEPOLIA_PANEL_NOTICE);
    expect(BASE_SEPOLIA_PANEL_NOTICE).toBe("Use the Testnet vault above.");
    for (const chainId of [1, 8453, 4663, 999, undefined, null]) {
      expect(unsupportedNetworkCopy(chainId, portfolio)).toBe(portfolio);
      expect(unsupportedNetworkCopy(chainId, actions)).toBe(actions);
    }
  });

  it("reads the Base Sepolia portfolio from the helper and drops the old standalone buttons", () => {
    const source = readFileSync(new URL("../page.js", import.meta.url), "utf8");
    expect(source).toContain("portfolioTokensForChain");
    expect(source).toContain("const portfolioSupported = chainTokens.length > 0");
    expect(source).toContain("unsupportedNetworkCopy");
    // The standalone Deposit/Withdraw pair is gone on every network.
    expect(source).not.toContain("actionMode");
    expect(source).not.toContain("actionsBlocked");
    expect(source).not.toContain("px-8");
    expect(source).not.toMatch(/84532\s*:/);
    expect(source).not.toContain("EVM Chains");
  });

  it("puts Redeem all on the redeem card and shows a clamped withdraw on the button", () => {
    const panel = readFileSync(new URL("../_components/VaultActions.js", import.meta.url), "utf8");
    expect(panel).toContain('maxLabel="Redeem all"');
    expect(panel).toContain("maxLoss: redeemLoss");
    expect(panel).toContain("withdrawSubmitLabel");
    expect(panel).not.toContain("runMaxRedeem");
    expect(REDEEM_ALL_HINT).toMatch(/every share/);
  });

  it("documents the live manifest addresses and leaves out the old simulation addresses", () => {
    const doc = readFileSync(new URL("../../../docs/sepolia-first-run.md", import.meta.url), "utf8");
    expect(doc).toContain(baseSepoliaManifest.vault);
    expect(doc).toContain(baseSepoliaManifest.strategy);
    expect(doc).toContain(baseSepoliaManifest.usdc);
    expect(doc).not.toContain("0x6129b261728db5ee7af211c9ce2004e3f3800f87");
    expect(doc).not.toContain("0x69b639b7b5f30f4d5bba639c9806e09779fcafe0");
    expect(doc.toLowerCase()).not.toContain("dry run");
  });
});

describe("withdraw rounding", () => {
  it("clamps a withdraw to maxWithdraw and treats 0 as unavailable", () => {
    expect(clampWithdrawAssets(2_000_000n, 1_500_000n)).toEqual({ ok: true, assets: 1_500_000n, clamped: true });
    expect(clampWithdrawAssets(1_000_000n, 1_500_000n)).toEqual({ ok: true, assets: 1_000_000n, clamped: false });
    expect(clampWithdrawAssets(1n, 0n)).toEqual({ ok: false, error: "Unavailable" });
    expect(clampWithdrawAssets(1n, null).ok).toBe(false);

    const clamped = clampWithdrawAssets(2_000_000n, 1_500_000n);
    const write = vaultWrite("withdraw", {
      assets: clamped.assets,
      receiver: OWNER,
      owner: OWNER,
      maxLoss: "",
    });
    expect(write.ok).toBe(true);
    expect(write.args).toEqual([1_500_000n, OWNER, OWNER, 0n]);
    expect(write.args).toHaveLength(4);
    expect(write.args[3]).not.toBe(FORBIDDEN_MAX_LOSS_BPS);
    expect(withdrawSubmitLabel(2_000_000n, 1_500_000n)).toBe("Withdraw 1.5 USDC");
    expect(withdrawSubmitLabel(1_000_000n, 1_500_000n)).toBe("Withdraw");
    expect(withdrawSubmitLabel(1n, 0n)).toBe("Withdraw");
  });

  it("redeems all shares with the visible max loss on the 4-arg call", () => {
    const maxed = redeemMaxShares({
      shares: 80n,
      maxRedeem: 100n,
      receiver: OWNER,
      owner: OWNER,
    });
    expect(maxed.ok).toBe(true);
    expect(maxed.functionName).toBe("redeem");
    expect(maxed.shares).toBe(80n);
    expect(maxed.args).toEqual([80n, OWNER, OWNER, REDEEM_DEFAULT_MAX_LOSS_BPS]);
    expect(maxed.args).toHaveLength(4);
    expect(REDEEM_DEFAULT_MAX_LOSS_BPS).toBe(10n);
    expect(maxed.args[3]).not.toBe(FORBIDDEN_MAX_LOSS_BPS);
    expect(redeemMaxShares({
      shares: 80n,
      maxRedeem: 100n,
      receiver: OWNER,
      owner: OWNER,
      maxLoss: "0",
    }).args[3]).toBe(0n);
    expect(redeemMaxShares({
      shares: 80n,
      maxRedeem: 100n,
      receiver: OWNER,
      owner: OWNER,
      maxLoss: "25",
    }).args[3]).toBe(25n);
    expect(redeemMaxShares({
      shares: 80n,
      maxRedeem: 100n,
      receiver: OWNER,
      owner: OWNER,
      maxLoss: "100",
    }).ok).toBe(true);

    const capped = redeemMaxShares({
      shares: 100n,
      maxRedeem: 40n,
      receiver: OWNER,
      owner: OWNER,
    });
    expect(capped.args[0]).toBe(40n);
    expect(redeemMaxShares({ shares: 10n, maxRedeem: 0n, receiver: OWNER, owner: OWNER }))
      .toEqual({ ok: false, error: "Unavailable" });
    expect(redeemMaxShares({
      shares: 10n,
      maxRedeem: 10n,
      receiver: OWNER,
      owner: OWNER,
      maxLoss: "10000",
    }).ok).toBe(false);
  });
});

describe("vault transaction flow", () => {
  function flowInput(overrides = {}) {
    return {
      kind: "deposit",
      needsApprove: true,
      approveAmount: 1_000_000n,
      approveLabel: "1 USDC",
      amountLabel: "1 USDC",
      account: OWNER,
      vault: VAULT,
      usdc: USDC,
      functionName: "deposit",
      args: [1_000_000n, OWNER],
      chainId: () => 84532,
      isAborted: () => false,
      writeContract: async () => HASH,
      waitForReceipt: async () => ({ status: "success" }),
      refreshReads: async () => {},
      onActivity: () => {},
      onPhase: () => {},
      ...overrides,
    };
  }

  it("refetches after the approve receipt, on success, and in finally", async () => {
    const order = [];
    const requests = [];
    const result = await runVaultFlow(flowInput({
      writeContract: async (request) => {
        requests.push(request);
        order.push(request.functionName);
        return HASH;
      },
      refreshReads: async (event) => {
        order.push(event);
      },
    }));
    expect(result.ok).toBe(true);
    expect(order).toEqual(["approve", "approve-receipt", "deposit", "success", "finally"]);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({
      address: USDC,
      functionName: "approve",
      account: OWNER,
      chainId: 84532,
    });
    expect(requests[1]).toMatchObject({
      address: VAULT,
      functionName: "deposit",
      account: OWNER,
      chainId: 84532,
      args: [1_000_000n, OWNER],
    });
  });

  it("refetches when approve or deposit fails and does not send the deposit after a bad approval", async () => {
    const rejected = await runVaultFlow(flowInput({
      writeContract: async () => {
        const error = new Error("User rejected the request.");
        error.name = "UserRejectedRequestError";
        throw error;
      },
    }));
    expect(rejected.ok).toBe(false);
    expect(rejected.error).toBe("Cancelled in your wallet. Nothing was sent.");
    expect(rejected.refreshEvents).toEqual(["catch", "finally"]);

    const names = [];
    const reverted = await runVaultFlow(flowInput({
      writeContract: async (request) => {
        names.push(request.functionName);
        return HASH;
      },
      waitForReceipt: async () => ({ status: "reverted" }),
    }));
    expect(names).toEqual(["approve"]);
    expect(reverted.error).toBe("Transaction failed.");
    expect(reverted.refreshEvents).toEqual(["approve-receipt", "finally"]);

    const thrown = [];
    const failedDeposit = await runVaultFlow(flowInput({
      writeContract: async (request) => {
        thrown.push(request.functionName);
        if (request.functionName === "deposit") throw new Error("execution reverted");
        return HASH;
      },
    }));
    expect(thrown).toEqual(["approve", "deposit"]);
    expect(failedDeposit.error).toBe("Transaction failed.");
    expect(failedDeposit.refreshEvents).toEqual(["approve-receipt", "catch", "finally"]);
  });

  it("does not submit the next transaction after the chain changes", async () => {
    let chain = 84532;
    const names = [];
    const activity = [];
    const duringWait = await runVaultFlow(flowInput({
      chainId: () => chain,
      onActivity: (event) => activity.push(event),
      writeContract: async (request) => {
        names.push(request.functionName);
        return HASH;
      },
      waitForReceipt: async () => {
        chain = 1;
        return { status: "success" };
      },
    }));
    expect(names).toEqual(["approve"]);
    expect(activity).toEqual(["USDC approval"]);
    expect(duringWait.ok).toBe(false);
    expect(duringWait.error).toBe(NETWORK_CHANGED_MESSAGE);
    expect(duringWait.refreshEvents).toContain("approve-receipt");
    expect(duringWait.refreshEvents).toContain("finally");

    const blocked = buildChainWrite({
      kind: "deposit",
      chainId: 1,
      account: OWNER,
      vault: VAULT,
      usdc: USDC,
      functionName: "deposit",
      args: [1n, OWNER],
    });
    expect(blocked.submit).toBe(false);
    expect(blocked.request).toBeNull();
    expect(blocked.error).toBe(NETWORK_CHANGED_MESSAGE);

    const mismatchNames = [];
    const mismatch = await runVaultFlow(flowInput({
      needsApprove: false,
      writeContract: async (request) => {
        mismatchNames.push(request);
        const error = new Error("connector account not found");
        error.name = "ConnectorChainMismatchError";
        throw error;
      },
    }));
    expect(mismatchNames).toHaveLength(1);
    expect(mismatchNames[0].account).toBe(OWNER);
    expect(mismatchNames[0].chainId).toBe(84532);
    expect(mismatch.ok).toBe(false);
    expect(mismatch.error).toBe(CHAIN_ACCOUNT_MISMATCH_MESSAGE);
    expect(mismatch.refreshEvents).toEqual(["catch", "finally"]);
  });

  it("stops before the next write when the in-flight flow is aborted", async () => {
    let aborted = false;
    const names = [];
    const result = await runVaultFlow(flowInput({
      isAborted: () => aborted,
      writeContract: async (request) => {
        names.push(request.functionName);
        if (request.functionName === "approve") aborted = true;
        return HASH;
      },
    }));
    expect(names).toEqual(["approve"]);
    expect(result.ok).toBe(false);
    expect(result.error).toBe(NETWORK_CHANGED_MESSAGE);
    expect(result.refreshEvents).toContain("finally");
  });

  it("does not confirm a deposit when the receipt belongs to a replacement", async () => {
    const replacement = `0x${"cd".repeat(32)}`;
    const activity = [];
    const replaced = await runVaultFlow(flowInput({
      needsApprove: false,
      onActivity: (event, detail, chainId) => activity.push({ event, detail, chainId }),
      waitForReceipt: async () => ({ status: "success", transactionHash: replacement }),
    }));
    expect(replaced.ok).toBe(false);
    expect(replaced.error).toBe(REPLACED_TX_MESSAGE);
    expect(replaced.message).toBeUndefined();
    expect(activity).toEqual([{
      event: "Transaction replaced",
      detail: `Replaced before confirmation. Original transaction ${HASH} was not confirmed.`,
      chainId: 84532,
    }]);
    expect(vaultLifecycleEntry({ kind: "deposit", error: replaced.error, hash: HASH })).toBeNull();

    const matched = await runVaultFlow(flowInput({
      needsApprove: false,
      waitForReceipt: async () => ({ status: "success", transactionHash: HASH }),
    }));
    expect(matched.ok).toBe(true);
    expect(matched.message).toBe("Deposit confirmed.");

    expect(vaultLifecycleEntry({ phase: "deposit-pending", hash: HASH })).toMatchObject({
      event: "Deposit pending",
      chainId: 84532,
    });
    expect(vaultLifecycleEntry({
      kind: "deposit",
      error: "Cancelled in your wallet. Nothing was sent.",
    })).toEqual({
      event: "Deposit rejected",
      detail: "Rejected in the wallet before it was sent.",
      chainId: 84532,
    });
    expect(vaultLifecycleEntry({
      kind: "withdraw",
      error: "Transaction failed.",
      hash: HASH,
    })).toMatchObject({
      event: "Withdrawal failed",
      detail: `Not confirmed. Transaction ${HASH}.`,
    });
  });

  it("reports a successful receipt after a chain switch and logs the activity", async () => {
    let chain = 84532;
    const activity = [];
    const result = await runVaultFlow(flowInput({
      needsApprove: false,
      chainId: () => chain,
      onActivity: (event, detail, chainId) => activity.push({ event, detail, chainId }),
      waitForReceipt: async () => {
        chain = 1;
        return { status: "success" };
      },
    }));
    expect(result.ok).toBe(true);
    expect(result.error).toBe("");
    expect(result.message).toBe("Deposit confirmed.");
    expect(activity).toHaveLength(1);
    expect(activity[0].event).toBe("Deposit");
    expect(activity[0].detail).toContain(HASH);
    expect(activity[0].chainId).toBe(84532);
  });

  it("uses the network-changed message only when no receipt exists", async () => {
    let chain = 84532;
    const activity = [];
    const names = [];
    const missing = await runVaultFlow(flowInput({
      needsApprove: false,
      chainId: () => chain,
      onActivity: (event) => activity.push(event),
      writeContract: async (request) => {
        names.push(request.functionName);
        return HASH;
      },
      waitForReceipt: async () => {
        chain = 1;
        throw new Error("receipt missing");
      },
    }));
    expect(names).toEqual(["deposit"]);
    expect(activity).toEqual([]);
    expect(missing.ok).toBe(false);
    expect(missing.error).toBe(NETWORK_CHANGED_MESSAGE);

    const blocked = [];
    const beforeWrite = await runVaultFlow(flowInput({
      needsApprove: false,
      chainId: () => 1,
      writeContract: async (request) => {
        blocked.push(request.functionName);
        return HASH;
      },
    }));
    expect(blocked).toEqual([]);
    expect(beforeWrite.ok).toBe(false);
    expect(beforeWrite.error).toBe(NETWORK_CHANGED_MESSAGE);

    let revertedChain = 84532;
    const reverted = await runVaultFlow(flowInput({
      needsApprove: false,
      chainId: () => revertedChain,
      waitForReceipt: async () => {
        revertedChain = 1;
        return { status: "reverted" };
      },
    }));
    expect(reverted.ok).toBe(false);
    expect(reverted.error).toBe("Transaction failed.");
  });

  it("clears the phase only while this flow still owns it", async () => {
    const ownedPhases = [];
    await runVaultFlow(flowInput({
      needsApprove: false,
      ownsFlow: () => true,
      onPhase: (phase) => ownedPhases.push(phase),
    }));
    expect(ownedPhases.at(-1)).toBe("");

    const stalePhases = [];
    let owned = true;
    await runVaultFlow(flowInput({
      needsApprove: false,
      ownsFlow: () => owned,
      onPhase: (phase) => stalePhases.push(phase),
      writeContract: async () => {
        owned = false;
        return HASH;
      },
    }));
    expect(stalePhases).toContain("deposit");
    expect(stalePhases).not.toContain("");
  });

  it("adds the max-loss hint when a withdraw reverts", async () => {
    const result = await runVaultFlow(flowInput({
      kind: "withdraw",
      needsApprove: false,
      functionName: "withdraw",
      args: [1n, OWNER, OWNER, 0n],
      amountLabel: "1 USDC",
      waitForReceipt: async () => ({ status: "reverted" }),
    }));
    expect(result.ok).toBe(false);
    expect(result.error).toBe(`Transaction failed. ${WITHDRAW_REVERT_HINT}`);
    expect(result.refreshEvents).toEqual(["finally"]);
    expect(result.error).toMatch(/max 100 bps/);
    expect(result.error).not.toMatch(/10000/);
  });
});
