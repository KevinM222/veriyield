import { describe, expect, it } from "vitest";
import baseSepoliaManifest from "../../../contracts/deployments/base-sepolia.json";
import {
  BASE_SEPOLIA_FEED_STALE_AFTER_SECONDS,
  NO_REALIZED_APY,
  POSITION_CONNECT,
  derivePositionLines,
  presentPositionLines,
  formatApyPercent,
  formatFeedStaleness,
  formatHookCapLine,
  formatRealizedApy,
  positionAssetsContract,
  positionContracts,
  publishedVaultLens,
  realizedApyContracts,
  staleAfterSeconds,
} from "./vaultLiveFacts";

const VAULT = "0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2";
const LENS = "0x1111111111111111111111111111111111111111";
const ACCOUNT = "0x2222222222222222222222222222222222222222";
const NOW = 1_700_000_000;

describe("published VaultLens", () => {
  it("does not invent a lens address when the manifest has none", () => {
    expect(baseSepoliaManifest.vaultLens).toBeUndefined();
    expect(publishedVaultLens().lens).toBeNull();
    expect(realizedApyContracts({ lens: null, vault: VAULT, chainId: 84532 })).toEqual([]);
  });

  it("calls apy only for a published lens on Base Sepolia", () => {
    const manifest = { ...baseSepoliaManifest, vaultLens: LENS };
    expect(publishedVaultLens(manifest).lens).toBe(LENS);
    const calls = realizedApyContracts({ lens: LENS, vault: VAULT, chainId: 84532 });
    expect(calls).toHaveLength(1);
    expect(calls[0].functionName).toBe("apy");
    expect(calls[0].args).toEqual([VAULT]);
    expect(calls[0].address).toBe(LENS);
    expect(realizedApyContracts({ lens: LENS, vault: VAULT, chainId: 1 })).toEqual([]);
    expect(publishedVaultLens({ ...manifest, broadcast: false }).lens).toBeNull();
  });
});

describe("realized APY", () => {
  it("stays unavailable until two checkpoint points exist", () => {
    expect(NO_REALIZED_APY).toMatch(/VaultLens address is published/);
    expect(NO_REALIZED_APY).toMatch(/realized return over the readable window/);
    expect(NO_REALIZED_APY).not.toMatch(/No price-per-share history|\d+(\.\d+)?%/);
    expect(formatRealizedApy(null)).toBe(NO_REALIZED_APY);
    expect(formatRealizedApy({
      apyWad: 0n,
      sufficient: false,
      method: 0,
      points: 1n,
      elapsed: 0n,
    })).toBe(NO_REALIZED_APY);
    expect(formatRealizedApy([0n, false, 0, 0n, 0n, 0n, 0n, 0n, 0n, 6])).toBe(NO_REALIZED_APY);
  });

  it("formats a sufficient checkpoint rate, including a flat price and a loss", () => {
    expect(formatApyPercent(0n)).toBe("0.00%");
    expect(formatApyPercent(10n ** 18n)).toBe("100.00%");
    expect(formatApyPercent(-(10n ** 18n) / 2n)).toBe("-50.00%");
    expect(formatRealizedApy({
      apyWad: 0n,
      sufficient: true,
      method: 1,
      points: 2n,
      elapsed: 43_200n,
    })).toBe("Realized vault APY 0.00% over 12 hours from 2 checkpoints.");
    expect(formatRealizedApy({
      apyWad: -(10n ** 18n) / 2n,
      sufficient: true,
      method: 1,
      points: 4n,
      elapsed: 86_400n,
    })).toBe("Realized vault APY -50.00% over 1 day from 4 checkpoints.");
  });
});

describe("deposit cap and position", () => {
  it("shows the hook cap and a real zero of remaining room", () => {
    expect(formatHookCapLine({
      cap: 1_000_000_000_000_000n,
      remaining: 997_490_000_000n,
      launchUnpaused: true,
      pausedUntil: 0n,
    })).toBe("Hook cap 1,000,000,000 USDC · remaining room 997,490 USDC");
    expect(formatHookCapLine({
      cap: 50_000_000_000n,
      remaining: 0n,
      launchUnpaused: false,
      pausedUntil: 10n,
    })).toBe("Hook cap 50,000 USDC · remaining room 0 USDC · deposits not unpaused · pause window set");
    expect(formatHookCapLine({ cap: null, remaining: null })).toBe(
      "Hook cap Unavailable · remaining room unavailable",
    );
  });

  it("reads shares, assets, and max withdraw from the vault, including a zero position", () => {
    expect(positionContracts({ vault: VAULT, account: ACCOUNT, chainId: 84532 }).map((call) => call.functionName))
      .toEqual(["balanceOf", "maxWithdraw"]);
    expect(positionAssetsContract({ vault: VAULT, shares: 0n, chainId: 84532 })[0].args).toEqual([0n]);
    expect(positionContracts({ vault: VAULT, account: ACCOUNT, chainId: 137 })).toEqual([]);
    expect(derivePositionLines({ connected: false })).toEqual([POSITION_CONNECT]);
    const pending = derivePositionLines({
      connected: true,
      pendingShares: true,
      pendingAssets: true,
      pendingWithdraw: true,
    });
    expect(pending).toEqual(["Vault shares: …", "Assets: …", "Max withdraw: …"]);
    expect(presentPositionLines(pending)).toEqual(["Reading your Base Sepolia position…"]);
    expect(derivePositionLines({
      connected: true,
      shares: 1_500_000n,
      assets: 1_500_000n,
      maxWithdraw: 10_000_000n,
    })).toEqual(["Vault shares: 1.5", "Assets: 1.5 USDC", "Max withdraw: 10 USDC"]);
    expect(derivePositionLines({
      connected: true,
      shares: 0n,
      assets: 0n,
      maxWithdraw: 0n,
    })).toEqual(["Vault shares: 0", "Assets: 0 USDC", "Max withdraw: 0 USDC"]);
    expect(derivePositionLines({
      connected: true,
      failedShares: true,
      failedAssets: true,
      failedWithdraw: true,
    })).toEqual([
      "Vault shares: Unavailable",
      "Assets: Unavailable",
      "Max withdraw: Unavailable",
    ]);
  });
});

describe("Chainlink feed staleness", () => {
  it("uses the 25 hour deposit-hook limit on Base Sepolia and keeps the boundary fresh", () => {
    expect(staleAfterSeconds(86_400)).toBe(BASE_SEPOLIA_FEED_STALE_AFTER_SECONDS);
    const fresh = formatFeedStaleness({
      quote: { status: "live", updatedAt: NOW - 90_000 },
      nowSeconds: NOW,
      staleAfterSeconds: 90_000,
      depositHook: true,
    });
    expect(fresh.status).toBe("fresh");
    expect(fresh.text).toBe(
      "USDC/USD feed updated 1 day ago. Fresh. The deposit hook treats this feed as stale after 25 hours.",
    );
    const stale = formatFeedStaleness({
      quote: { status: "stale", updatedAt: NOW - 90_001 },
      nowSeconds: NOW,
      staleAfterSeconds: 90_000,
      depositHook: true,
    });
    expect(stale.status).toBe("stale");
    expect(stale.text).toMatch(/Stale/);
    expect(stale.text).toMatch(/25 hours/);
    expect(formatFeedStaleness({
      quote: { status: "live", updatedAt: NOW },
      nowSeconds: NOW,
      staleAfterSeconds: 90_000,
      depositHook: true,
    }).text).toMatch(/less than a minute ago\. Fresh/);
  });

  it("does not claim a deposit-hook limit on a chain with a different heartbeat", () => {
    const line = formatFeedStaleness({
      quote: { status: "live", updatedAt: NOW - 30 },
      nowSeconds: NOW,
      staleAfterSeconds: staleAfterSeconds(82_800),
      depositHook: false,
    });
    expect(line.text).toMatch(/Fresh/);
    expect(line.text).toMatch(/24 hours/);
    expect(line.text).not.toMatch(/deposit hook/);
    expect(formatFeedStaleness({ quote: { status: "none" } })).toBeNull();
    expect(formatFeedStaleness({ quote: { status: "unavailable" } }).text).toBe("USDC/USD feed is unavailable.");
    expect(formatFeedStaleness({ quote: { status: "loading" } }).text).toBe("USDC/USD feed …");
  });
});
