import { readFileSync } from "node:fs";
import testnetVaultAbi from "../../../contracts/abi/TestnetVault.json";
import { describe, expect, it } from "vitest";
import { vaultUserAbi } from "./vaultActions";
import {
  BASESCAN_SEPOLIA_TX_PREFIX,
  NO_VAULT_PUBLISHED,
  TESTNET_PANEL_POINTER,
  TESTNET_VAULT_LIVE,
  basescanSepoliaTxUrl,
  classifyContractRead,
  classifyShareValueRead,
  confirmedActivityTxUrl,
  formatPositionStats,
  formatUsdcAmount,
  actionLimitText,
  depositLimitText,
  formatUsdcCap,
  vaultStatusCopy,
} from "./positionReadout";

const HASH = `0x${"ab".repeat(32)}`;
const ONE_USDC = 1_000_000n;
const ONE_AND_HALF = 1_500_000n;

describe("6-decimal USDC position math", () => {
  it("formats whole units, fractional units, and a real zero", () => {
    expect(formatUsdcAmount(0n)).toBe("0");
    expect(formatUsdcAmount(1n)).toBe("0.000001");
    expect(formatUsdcAmount(ONE_USDC)).toBe("1");
    expect(formatUsdcAmount(ONE_AND_HALF)).toBe("1.5");
    expect(formatUsdcAmount(1_000_001n)).toBe("1.000001");
    expect(formatUsdcAmount(1_000_010n)).toBe("1.00001");
    expect(formatUsdcCap(1_000_000_000_000n)).toBe("1,000,000 USDC");
    expect(depositLimitText({ status: "success", result: 997_490_000_000n }, { pending: false, failed: false })).toBe("997,490 USDC");
    expect(depositLimitText({ status: "success", result: 0n }, { pending: false, failed: false })).toBe("Unavailable");
    expect(depositLimitText(undefined, { pending: true, failed: false })).toBe("…");
    expect(depositLimitText(undefined, { pending: true, failed: true })).toBe("Unavailable");
    expect(actionLimitText({ status: "success", result: 0n }, "USDC", { pending: false, failed: false })).toBe("0 USDC");
    expect(actionLimitText({ status: "success", result: 0n }, "shares", { pending: false, failed: false })).toBe("0 shares");
    expect(actionLimitText({ status: "success", result: 10_000_000n }, "USDC", { pending: false, failed: false })).toBe("10 USDC");
    expect(actionLimitText(undefined, "USDC", { pending: true, failed: false })).toBe("…");
    expect(actionLimitText({ status: "failure" }, "shares", { pending: false, failed: true })).toBe("Unavailable");
    const panel = readFileSync(new URL("../_components/VaultActions.js", import.meta.url), "utf8");
    expect(panel).toContain('actionLimitText(data?.[4], "USDC"');
    expect(panel).toContain('actionLimitText(data?.[5], "shares"');
    expect(panel).not.toContain("zeroMeansUnavailable");
    expect(formatUsdcCap(1_500_000n)).toBe("1.5 USDC");
    expect(formatUsdcCap(null)).toBe("Unavailable");
    expect(formatUsdcAmount(10_000_000n)).toBe("10");
  });

  it("does not format a number, a string, or a negative amount", () => {
    expect(formatUsdcAmount(1.5)).toBeNull();
    expect(formatUsdcAmount("1.5")).toBeNull();
    expect(formatUsdcAmount("1000000")).toBeNull();
    expect(formatUsdcAmount(-1n)).toBeNull();
    expect(formatUsdcAmount(null)).toBeNull();
    expect(formatUsdcAmount(undefined)).toBeNull();
  });
});

describe("position empty, loading, and failed reads", () => {
  it("shows a zero position without calling it unavailable", () => {
    const stats = formatPositionStats({
      shares: { state: "ready", value: 0n },
      shareValue: { state: "ready", value: 0n },
      usdc: { state: "ready", value: 0n },
    });
    expect(stats.empty).toBe(true);
    expect(stats.failed).toBe(false);
    expect(stats.shares).toEqual({ state: "zero", text: "0" });
    expect(stats.shareValue).toEqual({ state: "zero", text: "0 USDC" });
    expect(stats.usdc).toEqual({ state: "zero", text: "0 USDC" });
  });

  it("keeps a deposited position in share units and USDC units", () => {
    const stats = formatPositionStats({
      shares: { state: "ready", value: 2_500_000n },
      shareValue: { state: "ready", value: ONE_AND_HALF },
      usdc: { state: "ready", value: 4_000_000n },
    });
    expect(stats.empty).toBe(false);
    expect(stats.failed).toBe(false);
    expect(stats.shares.text).toBe("2.5");
    expect(stats.shareValue.text).toBe("1.5 USDC");
    expect(stats.usdc.text).toBe("4 USDC");
  });

  it("shows loading and never a formatted fallback when a read fails", () => {
    const loading = formatPositionStats({
      shares: { state: "loading" },
      shareValue: { state: "loading" },
      usdc: { state: "loading" },
    });
    expect(loading.loading).toBe(true);
    expect(loading.shares.text).toBe("…");
    expect(loading.shareValue.text).toBe("…");
    expect(loading.usdc.text).toBe("…");
    expect(loading.shareValue.text).not.toMatch(/\d/);

    const failed = formatPositionStats({
      shares: { state: "ready", value: 2_500_000n },
      shareValue: { state: "failed" },
      usdc: { state: "failed", value: 0n },
    });
    expect(failed.failed).toBe(true);
    expect(failed.empty).toBe(false);
    expect(failed.shares.text).toBe("2.5");
    expect(failed.shareValue).toEqual({ state: "failed", text: "Unavailable" });
    expect(failed.usdc).toEqual({ state: "failed", text: "Unavailable" });
    expect(failed.shareValue.text).not.toBe("2.5");
    expect(failed.shareValue.text).not.toBe("2.5 USDC");
    expect(failed.usdc.text).not.toBe("0");
    expect(failed.usdc.text).not.toBe("0 USDC");
  });

  it("does not turn a failed convertToAssets read into the share balance", () => {
    const shares = classifyContractRead(
      { status: "success", result: 2_500_000n },
      { pending: false, failed: false },
    );
    const shareValue = classifyShareValueRead({
      shares,
      assetsEntry: { status: "failure", result: 2_500_000n },
      pending: false,
      failed: false,
    });
    const stats = formatPositionStats({
      shares,
      shareValue,
      usdc: classifyContractRead(undefined, { pending: true, failed: false }),
    });
    expect(shares).toEqual({ state: "ready", value: 2_500_000n });
    expect(shareValue.state).toBe("failed");
    expect(stats.shareValue.text).toBe("Unavailable");
    expect(stats.usdc.text).toBe("…");
    expect(stats.shareValue.text).not.toContain("2.5");
  });

  it("waits to label share value until convertToAssets settles", () => {
    const shares = classifyContractRead(
      { status: "success", result: 0n },
      { pending: false, failed: false },
    );
    const waiting = classifyShareValueRead({ shares, assetsEntry: undefined, pending: true, failed: false });
    expect(waiting).toEqual({ state: "loading" });
    const zero = classifyShareValueRead({
      shares,
      assetsEntry: { status: "success", result: 0n },
      pending: false,
      failed: false,
    });
    expect(formatPositionStats({
      shares,
      shareValue: zero,
      usdc: { state: "ready", value: 0n },
    }).shareValue.text).toBe("0 USDC");
  });

  it("reads share value with convertToAssets from the vault ABI", () => {
    expect(testnetVaultAbi.some((item) => item.name === "previewRedeem")).toBe(false);
    expect(testnetVaultAbi.some((item) => item.type === "function" && item.name === "convertToAssets" && item.inputs.length === 1)).toBe(true);
    expect(vaultUserAbi.some((item) => item.name === "convertToAssets" && item.inputs.length === 1)).toBe(true);
  });
});

describe("BaseScan Sepolia transaction links", () => {
  it("builds a link only for a 32-byte hash", () => {
    expect(basescanSepoliaTxUrl(HASH)).toBe(`${BASESCAN_SEPOLIA_TX_PREFIX}${HASH}`);
    expect(basescanSepoliaTxUrl(`0x${"ab".repeat(31)}`)).toBeNull();
    expect(basescanSepoliaTxUrl(`0x${"ab".repeat(33)}`)).toBeNull();
    expect(basescanSepoliaTxUrl("0x")).toBeNull();
    expect(basescanSepoliaTxUrl("")).toBeNull();
    expect(basescanSepoliaTxUrl(null)).toBeNull();
  });

  it("links a confirmed vault entry and skips simulated or unrelated lines", () => {
    const confirmed = confirmedActivityTxUrl({
      event: "Deposit",
      detail: `Deposit of 1 USDC. Transaction ${HASH}.`,
      chainId: 84532,
    });
    expect(confirmed).toBe(`https://sepolia.basescan.org/tx/${HASH}`);
    expect(confirmedActivityTxUrl({
      event: "Deposit",
      detail: `Deposit of 1 USDC. Transaction ${HASH}.`,
      chainId: 1,
    })).toBe(`https://etherscan.io/tx/${HASH}`);
    expect(confirmedActivityTxUrl({
      event: "Deposit",
      detail: `Deposit of 1 USDC. Transaction ${HASH}.`,
      chainId: 8453,
    })).toBe(`https://basescan.org/tx/${HASH}`);
    expect(confirmedActivityTxUrl({
      event: "Deposit pending",
      detail: `Waiting for confirmation. Transaction ${HASH}.`,
      chainId: 84532,
    })).toBeNull();
    expect(confirmedActivityTxUrl({
      event: "Deposit",
      detail: `Deposit of 1 USDC. Transaction ${HASH}.`,
      chainId: 4663,
    })).toBeNull();

    expect(confirmedActivityTxUrl({
      event: "USDC approval",
      detail: `USDC approval of 1 USDC. Transaction ${HASH}.`,
    })).toBe(`https://sepolia.basescan.org/tx/${HASH}`);

    expect(confirmedActivityTxUrl({
      event: "Simulated deposit",
      detail: `Simulated deposit of 1 USDC. Transaction ${HASH}.`,
    })).toBeNull();
    expect(confirmedActivityTxUrl({
      event: "Deposit",
      detail: "Deposit confirmed. No transaction hash yet.",
    })).toBeNull();
    expect(confirmedActivityTxUrl({
      event: "Guardrails saved",
      detail: `Saved. Transaction ${HASH}.`,
    })).toBeNull();
    expect(confirmedActivityTxUrl({
      event: "Wallet connected",
      detail: "",
    })).toBeNull();
    expect(confirmedActivityTxUrl(null)).toBeNull();
  });
});

describe("vault status copy", () => {
  it("replaces the internal deployment note and points Base Sepolia at the testnet panel", () => {
    expect(NO_VAULT_PUBLISHED).toMatch(/official mainnet vault is not deployed/);
    expect(NO_VAULT_PUBLISHED).not.toMatch(/Vault bot/i);
    expect(TESTNET_PANEL_POINTER).toMatch(/Testnet vault panel/);
    expect(TESTNET_PANEL_POINTER).not.toMatch(/EVM Chains/);

    const mainnet = vaultStatusCopy(8453, "not_deployed");
    expect(mainnet.suffix).toBe(` — ${NO_VAULT_PUBLISHED}`);
    expect(mainnet.pointer).toBe("");

    const sepolia = vaultStatusCopy(84532, "configured");
    expect(sepolia.suffix).toBe("");
    expect(sepolia.pointer).toBe(TESTNET_PANEL_POINTER);

    const sepoliaDark = vaultStatusCopy(84532, "not_deployed");
    expect(sepoliaDark.suffix).toBe(` — ${NO_VAULT_PUBLISHED}`);
    expect(sepoliaDark.pointer).toBe(TESTNET_PANEL_POINTER);

    expect(vaultStatusCopy(1, "none")).toEqual({ suffix: "", pointer: "" });
    expect(vaultStatusCopy(137, "not_deployed").suffix).toContain(NO_VAULT_PUBLISHED);

    const panel = readFileSync(new URL("../_components/VaultOraclePanel.js", import.meta.url), "utf8");
    expect(panel).toContain("vaultStatusCopy");
    expect(TESTNET_VAULT_LIVE).toBe("The Base Sepolia testnet vault below is live.");
    expect(panel).toContain("TESTNET_VAULT_LIVE");
    expect(panel).not.toContain("waiting on a Vault bot deployment");
    expect(panel).not.toContain("until official Base or Base Sepolia addresses are published");
    expect(panel).not.toContain("EVM Chains");
  });
});
