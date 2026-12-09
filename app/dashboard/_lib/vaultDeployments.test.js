import { afterEach, describe, expect, it, vi } from "vitest";
import baseSepoliaManifest from "../../../contracts/deployments/base-sepolia.json";
import {
  LIVE_HOOK,
  LIVE_USDC,
  LIVE_VAULT,
  dryRunVaultManifest,
  injectedVaultManifest,
} from "../../../tests/fixtures/baseSepoliaManifests";
import {
  isConfiguredAddress,
  readTestnetVaultDeployment,
  vaultStatusForChain,
} from "./vaultDeployments";

describe("vaultStatusForChain", () => {
  it("keeps Base mainnet undeployed and treats the live Base Sepolia manifest as configured", () => {
    const mainnet = vaultStatusForChain(8453);
    expect(mainnet.status).toBe("not_deployed");
    expect(mainnet.label).toBe("Not deployed");
    expect(mainnet.hookAddress).toBeNull();
    expect(mainnet.vaultAddress).toBeNull();

    const sepolia = vaultStatusForChain(84532);
    expect(sepolia.status).toBe("configured");
    expect(sepolia.label).toBe("Deployed");
    expect(sepolia.vaultAddress).toBe(baseSepoliaManifest.vault);
    expect(sepolia.hookAddress).toBe(baseSepoliaManifest.hook);
    expect(sepolia.vaultAddress.toLowerCase()).toBe(LIVE_VAULT.toLowerCase());
    expect(sepolia.hookAddress.toLowerCase()).toBe(LIVE_HOOK.toLowerCase());

    const unplanned = vaultStatusForChain(1);
    expect(unplanned.status).toBe("none");
    expect(unplanned.label).toBe("No vault planned on this network");
    expect(unplanned.hookAddress).toBeNull();
  });

  it("rejects missing, short, or zero addresses so undeployed configs cannot be called", () => {
    expect(isConfiguredAddress(null)).toBe(false);
    expect(isConfiguredAddress("0x0")).toBe(false);
    expect(isConfiguredAddress("0x0000000000000000000000000000000000000000")).toBe(false);
    expect(isConfiguredAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913")).toBe(true);
  });
});

describe("vaultStatusForChain with an injected manifest", () => {
  afterEach(() => {
    vi.doUnmock("../../../contracts/deployments/base-sepolia.json");
    vi.resetModules();
  });

  async function statusFor(manifest) {
    vi.resetModules();
    vi.doMock("../../../contracts/deployments/base-sepolia.json", () => ({
      default: manifest,
    }));
    const mod = await import("./vaultDeployments.js");
    return mod.vaultStatusForChain;
  }

  it("reports chain 84532 configured for an injected broadcast and not deployed when that broadcast is inactive", async () => {
    const active = await statusFor(injectedVaultManifest());
    const configured = active(84532);
    expect(configured.status).toBe("configured");
    expect(configured.label).toBe("Deployed");
    expect(configured.vaultAddress).toBe(LIVE_VAULT);
    expect(configured.hookAddress).toBe(LIVE_HOOK);
    expect(active(8453).status).toBe("not_deployed");
    expect(active(8453).label).toBe("Not deployed");
    expect(active(8453).hookAddress).toBeNull();

    const inactiveCases = [
      dryRunVaultManifest(),
      injectedVaultManifest({ broadcast: false }),
      injectedVaultManifest({ broadcast: "true" }),
      injectedVaultManifest({ chainId: 8453 }),
      injectedVaultManifest({ kind: "mainnet" }),
      injectedVaultManifest({ vault: null }),
      injectedVaultManifest({ usdc: "0x1234" }),
      injectedVaultManifest({ vault: "0x0000000000000000000000000000000000000000" }),
    ];
    for (const manifest of inactiveCases) {
      const status = await statusFor(manifest);
      expect(status(84532).status).toBe("not_deployed");
      expect(status(84532).label).toBe("Not deployed");
      expect(status(84532).hookAddress).toBeNull();
      expect(status(84532).vaultAddress).toBeNull();
      expect(status(8453).status).toBe("not_deployed");
      expect(status(8453).hookAddress).toBeNull();
    }
  });
});

describe("readTestnetVaultDeployment", () => {
  it("enables the committed live manifest and an injected broadcast on chain 84532", () => {
    const committed = readTestnetVaultDeployment();
    expect(baseSepoliaManifest.broadcast).toBe(true);
    expect(baseSepoliaManifest.kind).toBe("base-sepolia-testnet");
    expect(Number(baseSepoliaManifest.chainId)).toBe(84532);
    expect(committed.enabled).toBe(true);
    expect(committed.broadcast).toBe(true);
    expect(committed.label).toBe("Base Sepolia testnet vault");
    expect(committed.chainId).toBe(84532);
    expect(committed.vault).toBe(baseSepoliaManifest.vault);
    expect(committed.usdc).toBe(baseSepoliaManifest.usdc);
    expect(committed.hook).toBe(baseSepoliaManifest.hook);
    expect(committed.strategy).toBe(baseSepoliaManifest.strategy);
    expect(committed.reporter).toBe(baseSepoliaManifest.reporter);
    expect(committed.allocator).toBe(baseSepoliaManifest.allocator);
    expect(committed.allocatorGuard).toBe(baseSepoliaManifest.allocatorGuard);
    expect(committed.vault.toLowerCase()).toBe(LIVE_VAULT.toLowerCase());
    expect(committed.usdc.toLowerCase()).toBe(LIVE_USDC.toLowerCase());

    const injected = readTestnetVaultDeployment(injectedVaultManifest());
    expect(injected.enabled).toBe(true);
    expect(injected.broadcast).toBe(true);
    expect(injected.chainId).toBe(84532);
    expect(injected.vault).toBe(LIVE_VAULT);
    expect(injected.usdc).toBe(LIVE_USDC);
    expect(injected.hook).toBe(LIVE_HOOK);
  });

  it("stays inactive for an injected dry-run, a bad broadcast flag, missing or invalid addresses, or the wrong chain", () => {
    const cases = [
      dryRunVaultManifest(),
      injectedVaultManifest({ broadcast: false }),
      injectedVaultManifest({ broadcast: "true" }),
      injectedVaultManifest({ broadcast: 1 }),
      injectedVaultManifest({ broadcast: undefined }),
      injectedVaultManifest({ chainId: 8453 }),
      injectedVaultManifest({ chainId: 1 }),
      injectedVaultManifest({ kind: "mainnet" }),
      injectedVaultManifest({ vault: "0x0000000000000000000000000000000000000000" }),
      injectedVaultManifest({ vault: "0x1234" }),
      injectedVaultManifest({ usdc: "0x1234" }),
      injectedVaultManifest({ vault: null }),
      injectedVaultManifest({ usdc: "" }),
      injectedVaultManifest({ usdc: null }),
      null,
    ];
    for (const manifest of cases) {
      const gate = readTestnetVaultDeployment(manifest);
      expect(gate.enabled).toBe(false);
      expect(gate.label).toBe("Testnet vault not deployed yet");
      expect(gate.chainId).toBe(84532);
      expect(gate.vault).toBeNull();
      expect(gate.usdc).toBeNull();
      expect(gate.hook).toBeNull();
      expect(gate.strategy).toBeNull();
      expect(gate.reporter).toBeNull();
      expect(gate.allocator).toBeNull();
      expect(gate.allocatorGuard).toBeNull();
    }
  });
});
