import { describe, expect, it } from "vitest";
import baseSepoliaManifest from "../../../contracts/deployments/base-sepolia.json";
import {
  NO_KEEPER,
  UNAVAILABLE_AGENT_HEADLINE,
  REPORT_STALE_AFTER_SECONDS,
  agentStatusContracts,
  deriveAgentStatus,
  formatAgentStatus,
  formatKeeperStatus,
} from "./agentStatus";
import { readTestnetVaultDeployment } from "./vaultDeployments";

const NOW = 1_700_000_000;

function liveData({
  activation = 1n,
  lastReport = BigInt(NOW - 3600),
  debt = 4_000_000n,
  idle = 1_500_000n,
  totalDebt = 4_000_000n,
  totalAssets = 5_500_000n,
  reporterReport = BigInt(NOW - 3600),
  allocator = true,
} = {}) {
  return [
    { status: "success", result: { activation, last_report: lastReport, current_debt: debt, max_debt: 10_000_000n } },
    { status: "success", result: idle },
    { status: "success", result: totalDebt },
    { status: "success", result: totalAssets },
    { status: "success", result: reporterReport },
    { status: "success", result: allocator },
  ];
}

describe("agent status contracts", () => {
  it("reads only published Base Sepolia views and skips a gate without those addresses", () => {
    const gate = readTestnetVaultDeployment();
    const calls = agentStatusContracts(gate, 84532);
    expect(calls.map((call) => `${call.functionName}`)).toEqual([
      "strategies",
      "totalIdle",
      "totalDebt",
      "totalAssets",
      "lastReport",
      "allocators",
    ]);
    expect(calls.every((call) => call.abi.every((item) => item.stateMutability === "view"))).toBe(true);
    expect(calls[0].address).toBe(baseSepoliaManifest.vault);
    expect(calls[0].args).toEqual([baseSepoliaManifest.strategy]);
    expect(calls[4].address).toBe(baseSepoliaManifest.reporter);
    expect(calls[5].address).toBe(baseSepoliaManifest.allocatorGuard);
    expect(calls[5].args).toEqual([baseSepoliaManifest.allocator]);
    expect(calls.every((call) => call.chainId === 84532)).toBe(true);
    expect(agentStatusContracts({ enabled: true, vault: gate.vault }, 84532)).toEqual([]);
  });
});

describe("formatAgentStatus", () => {
  it("keeps the preview headline off Base Sepolia and while a read is in flight or failed", () => {
    const off = formatAgentStatus({ enabled: false, data: liveData(), now: NOW });
    expect(off.mode).toBe("preview");
    expect(off.headline).toBe("");
    expect(off.lines).toEqual([]);
    const loading = formatAgentStatus({ enabled: true, pending: true, now: NOW });
    expect(loading.mode).toBe("loading");
    expect(loading.headline).toBe("Reading Base Sepolia vault status…");
    expect(loading.headline).not.toMatch(/Not running yet|Not monitoring|Active/);
    const failedRead = formatAgentStatus({ enabled: true, failed: true, now: NOW });
    expect(failedRead.mode).toBe("unavailable");
    expect(failedRead.headline).toBe(UNAVAILABLE_AGENT_HEADLINE);
    const joined = [off, loading, failedRead].map((item) => [item.headline, ...item.lines].join(" ")).join(" ");
    expect(joined).not.toMatch(/Not running yet|Not monitoring/);
  });

  it("describes an active strategy, a fresh report, the idle split, and no registered keeper", () => {
    const status = formatAgentStatus({
      enabled: true,
      pending: false,
      failed: false,
      data: liveData(),
      now: NOW,
      keeper: { status: "none" },
    });
    expect(status.mode).toBe("live");
    expect(status.headline).toBe("Strategy is active");
    expect(status.lines[0]).toBe("Last reported 1 hour ago.");
    expect(status.lines[1]).toBe("Idle 1.5 USDC · In the strategy 4 USDC.");
    expect(status.lines[2]).toBe("The published allocator address is registered.");
    expect(status.lines[3]).toBe(NO_KEEPER);
    const text = [status.headline, ...status.lines].join(" ");
    expect(text).not.toMatch(/Chainlink Secured|CRE Verified|Not monitoring|schedule/);
    expect(text).not.toMatch(/\bActive\b/);
  });

  it("marks a missing or old report stale and an inactive strategy as not active", () => {
    const stale = formatAgentStatus({
      enabled: true,
      data: liveData({
        lastReport: BigInt(NOW - REPORT_STALE_AFTER_SECONDS),
        reporterReport: BigInt(NOW - REPORT_STALE_AFTER_SECONDS),
        allocator: false,
      }),
      now: NOW,
    });
    expect(stale.lines[0]).toBe("Last reported 12 hours ago. Stale.");
    expect(stale.lines[2]).toBe("The published allocator address is not registered.");

    const none = formatAgentStatus({
      enabled: true,
      data: liveData({ activation: 0n, lastReport: 0n, reporterReport: 0n, debt: 0n, idle: 0n }),
      now: NOW,
    });
    expect(none.headline).toBe("Strategy is not active");
    expect(none.lines[0]).toBe("No report has been recorded yet. Stale.");
    expect(none.lines[1]).toBe("Idle 0 USDC · In the strategy 0 USDC.");
  });

  it("uses a tuple result and falls back when one read failed", () => {
    const data = liveData();
    data[0] = { status: "success", result: [1n, BigInt(NOW - 120), 1_000_000n, 2_000_000n] };
    const tuple = formatAgentStatus({ enabled: true, data, now: NOW });
    expect(tuple.headline).toBe("Strategy is active");
    expect(tuple.lines[0]).toBe("Last reported 2 minutes ago.");

    const broken = liveData();
    broken[1] = { status: "failure", error: new Error("revert") };
    expect(formatAgentStatus({ enabled: true, data: broken, now: NOW }).mode).toBe("unavailable");
  });
});

describe("formatKeeperStatus", () => {
  const keeper = "0x1111111111111111111111111111111111111111";

  it("names a registered keeper and the strategy's last guarded move", () => {
    expect(formatKeeperStatus({ status: "none" })).toBe(NO_KEEPER);
    expect(formatKeeperStatus({ status: "loading" })).toBe("Reading keeper registration…");
    expect(formatKeeperStatus({ status: "unavailable" })).toBe("Keeper registration could not be read.");
    expect(formatKeeperStatus({
      status: "registered",
      address: keeper,
      lastMove: 0n,
      now: NOW,
    })).toBe("Keeper 0x11…11 is registered as an allocator. No guarded strategy move yet.");
    expect(formatKeeperStatus({
      status: "registered",
      address: keeper,
      lastMove: BigInt(NOW - 7200),
      now: NOW,
    })).toBe("Keeper 0x11…11 is registered as an allocator. Last guarded strategy move 2 hours ago.");
    expect(formatKeeperStatus({
      status: "registered",
      address: keeper,
      lastMove: BigInt(NOW + 10),
      now: NOW,
    })).toMatch(/Last guarded strategy move time is ahead of this clock/);
    const text = formatKeeperStatus({ status: "registered", address: keeper, lastMove: 0n, now: NOW });
    expect(text).not.toMatch(/schedule|has not moved funds/);
  });
});

describe("deriveAgentStatus", () => {
  const gate = readTestnetVaultDeployment();

  it("does not call the live formatter for other chains or a placeholder from the previous chain", () => {
    expect(deriveAgentStatus({ chainId: 1, gate, data: liveData(), now: NOW }).mode).toBe("preview");
    expect(deriveAgentStatus({ chainId: 8453, gate, data: liveData(), now: NOW }).headline).toBe("");
    const placeholder = deriveAgentStatus({
      chainId: 84532,
      gate,
      isPlaceholderData: true,
      data: liveData(),
      now: NOW,
    });
    expect(placeholder.mode).toBe("loading");
    const failed = deriveAgentStatus({ chainId: 84532, gate, isError: true, data: undefined, now: NOW });
    expect(failed.mode).toBe("unavailable");
    expect(failed.headline).toBe(UNAVAILABLE_AGENT_HEADLINE);
  });

  it("derives the live card only on Base Sepolia once the batch has settled", () => {
    const status = deriveAgentStatus({ chainId: 84532, gate, data: liveData(), now: NOW });
    expect(status.mode).toBe("live");
    expect(status.headline).toBe("Strategy is active");
  });
});
