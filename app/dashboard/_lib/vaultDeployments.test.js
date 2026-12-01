import { describe, expect, it } from "vitest";
import { isConfiguredAddress, vaultStatusForChain } from "./vaultDeployments";

describe("vaultStatusForChain", () => {
  it("reports not deployed on Base and Base Sepolia until addresses are published", () => {
    expect(vaultStatusForChain(8453).status).toBe("not_deployed");
    expect(vaultStatusForChain(8453).label).toBe("Not deployed");
    expect(vaultStatusForChain(8453).hookAddress).toBeNull();
    expect(vaultStatusForChain(84532).status).toBe("not_deployed");
    expect(vaultStatusForChain(1).status).toBe("none");
    expect(vaultStatusForChain(1).label).toBe("No vault planned on this network");
  });

  it("rejects missing, short, or zero addresses so undeployed configs cannot be called", () => {
    expect(isConfiguredAddress(null)).toBe(false);
    expect(isConfiguredAddress("0x0")).toBe(false);
    expect(isConfiguredAddress("0x0000000000000000000000000000000000000000")).toBe(false);
    expect(isConfiguredAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913")).toBe(true);
  });
});
