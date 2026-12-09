import { describe, expect, it } from "vitest";
import { LIMITS_LOADING, LIMITS_UNAVAILABLE, formatVaultLimits, selectVaultLimits } from "./vaultLimits";

describe("vault limit lines", () => {
  it("formats the live cap, a real idle floor, and the epoch settings", () => {
    const live = formatVaultLimits({
      cap: 1_000_000_000_000n,
      remaining: 999_990_000_000n,
      totalAssets: 10_000_000n,
      minIdleBps: 2_000n,
      minimumIdle: 0n,
      epochMoveBps: 2_500n,
      cooldown: 3_600n,
    });
    expect(live.status).toBe("live");
    expect(live.lines).toEqual([
      "Deposit cap 1,000,000 USDC",
      "Idle floor 2 USDC (20% of assets) · vault minimum idle 0 USDC",
      "Epoch move cap 25% · cooldown 1 hour",
    ]);
  });

  it("keeps a read zero and does not invent limits while loading or failed", () => {
    const empty = formatVaultLimits({
      cap: 1_000_000_000_000_000n,
      remaining: 1_000_000_000_000n,
      totalAssets: 0n,
      minIdleBps: 2_000n,
      minimumIdle: 0n,
      epochMoveBps: 2_500n,
      cooldown: 3_600n,
    });
    expect(empty.lines[0]).toBe("Deposit cap 1,000,000,000 USDC");
    expect(empty.lines.join(" ")).not.toMatch(/remaining room/);
    expect(empty.lines[1]).toBe("Idle floor 0 USDC (20% of assets) · vault minimum idle 0 USDC");
    expect(formatVaultLimits({ pending: true }).lines).toEqual([LIMITS_LOADING]);
    expect(formatVaultLimits({ failed: true }).lines).toEqual([LIMITS_UNAVAILABLE]);
    expect(formatVaultLimits({ cap: 1n }).status).toBe("unavailable");
  });

  it("has no lines off Base Sepolia or when the vault gate is off", () => {
    for (const enabled of [false, undefined]) {
      const hidden = selectVaultLimits({
        enabled,
        failed: true,
        cap: null,
        remaining: null,
      });
      expect(hidden).toEqual({ status: "off", lines: [] });
      expect(hidden.lines.join(" ")).not.toMatch(/could not be read/);
    }
    const sepolia = selectVaultLimits({
      enabled: true,
      cap: 1_000_000_000_000n,
      remaining: 1n,
      totalAssets: 0n,
      minIdleBps: 2_000n,
      minimumIdle: 0n,
      epochMoveBps: 2_500n,
      cooldown: 3_600n,
    });
    expect(sepolia.lines.length).toBeGreaterThan(0);
  });
});
