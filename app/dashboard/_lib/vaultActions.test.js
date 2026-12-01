import { describe, expect, it } from "vitest";
import testnetVaultAbi from "../../../contracts/abi/TestnetVault.json";
import {
  FORBIDDEN_MAX_LOSS_BPS,
  REDEEM_DEFAULT_MAX_LOSS_BPS,
  WITHDRAW_DEFAULT_MAX_LOSS_BPS,
  canSubmitAmount,
  formatTokenAmount,
  parseTokenAmount,
  realActivityCopy,
  selectMaxLoss,
  testnetVaultGate,
  txFailureMessage,
  vaultUserAbi,
  vaultWrite,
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
  it("keeps the committed dry-run inactive and hides its addresses", () => {
    const gate = testnetVaultGate();
    expect(gate.enabled).toBe(false);
    expect(gate.broadcast).toBe(false);
    expect(gate.label).toBe("Testnet vault not deployed yet");
    expect(gate.chainId).toBe(84532);
    expect(gate.vault).toBeNull();
    expect(gate.usdc).toBeNull();
    expect(gate.hook).toBeNull();
  });

  it("enables only a Base Sepolia broadcast with valid vault and USDC addresses", () => {
    const gate = testnetVaultGate(liveManifest());
    expect(gate.enabled).toBe(true);
    expect(gate.vault).toBe(VAULT);
    expect(gate.usdc).toBe(USDC);
    expect(gate.hook).toBe(HOOK);
    expect(gate.chainId).toBe(84532);
  });

  it("stays inactive when broadcast is missing, false, or not a boolean", () => {
    for (const broadcast of [false, "true", 1, undefined]) {
      const gate = testnetVaultGate(liveManifest({ broadcast }));
      expect(gate.enabled).toBe(false);
      expect(gate.label).toBe("Testnet vault not deployed yet");
      expect(gate.vault).toBeNull();
    }
  });

  it("stays inactive for the wrong chain, kind, or address", () => {
    const cases = [
      liveManifest({ chainId: 8453 }),
      liveManifest({ kind: "mainnet" }),
      liveManifest({ vault: "0x0000000000000000000000000000000000000000" }),
      liveManifest({ usdc: "0x1234" }),
      liveManifest({ vault: null }),
      liveManifest({ usdc: "" }),
    ];
    for (const manifest of cases) {
      const gate = testnetVaultGate(manifest);
      expect(gate.enabled).toBe(false);
      expect(gate.vault).toBeNull();
      expect(gate.usdc).toBeNull();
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
      .toBe("Transaction rejected.");
    expect(txFailureMessage({ code: 4001 })).toBe("Transaction rejected.");
    expect(txFailureMessage({ message: "execution reverted" })).toBe("Transaction failed.");
  });
});
