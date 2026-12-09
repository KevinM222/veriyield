import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  NO_VAULT_ON_NETWORK,
  SEPOLIA_PANEL_ACTION,
  aaveRateDetail,
  networkActionMode,
  showsHardcodedTargetApy,
  simulatedActionCopy,
  simulatedModalTitle,
} from "./liveSurfaces";
import { actionError } from "./statusCopy";

describe("network action mode", () => {
  it("sends Base Sepolia to the live panel and keeps other supported chains simulated", () => {
    expect(networkActionMode(84532, false)).toBe("vault-panel");
    expect(networkActionMode(84532, true)).toBe("vault-panel");
    expect(networkActionMode(137, true)).toBe("simulated");
    expect(networkActionMode(1, true)).toBe("simulated");
    expect(networkActionMode(999, false)).toBe("blocked");
  });

  it("names the missing vault for this network and does not claim a transaction was sent", () => {
    expect(simulatedModalTitle("deposit")).toBe("Deposit on this network (no vault is deployed here)");
    expect(simulatedModalTitle("withdraw")).toBe("Withdraw on this network (no vault is deployed here)");
    expect(simulatedActionCopy("deposit", "1.5", "USDC")).toContain(NO_VAULT_ON_NETWORK);
    expect(simulatedActionCopy("withdraw", "2", "POL")).toMatch(/Simulated withdrawal of 2 POL/);
    expect(simulatedActionCopy("deposit", "1", "USDC")).toMatch(/No transaction was sent/);
    expect(simulatedActionCopy("deposit", ".5", "USDC")).toBe(
      `Simulated deposit of 0.5 USDC. No transaction was sent. ${NO_VAULT_ON_NETWORK}`,
    );
    expect(simulatedActionCopy("withdraw", ".10", "ETH")).toBe(
      `Simulated withdrawal of 0.10 ETH. No transaction was sent. ${NO_VAULT_ON_NETWORK}`,
    );
    expect(simulatedActionCopy("deposit", "1.", "USDC")).toBe(
      `Simulated deposit of 1 USDC. No transaction was sent. ${NO_VAULT_ON_NETWORK}`,
    );
    expect(simulatedActionCopy("withdraw", " .50 ", "POL")).toBe(
      `Simulated withdrawal of 0.50 POL. No transaction was sent. ${NO_VAULT_ON_NETWORK}`,
    );
    const oneUsdc = { ok: true, raw: 1_000000n, decimals: 6, display: "1" };
    expect(actionError({
      kind: "deposit",
      connected: true,
      supported: true,
      amount: ".5",
      loading: false,
      balance: oneUsdc,
    })).toBe("");
    expect(actionError({
      kind: "withdraw",
      connected: true,
      supported: true,
      amount: ".10",
      loading: false,
      balance: oneUsdc,
    })).toBe("");
    expect(SEPOLIA_PANEL_ACTION).toMatch(/Testnet vault panel/);
  });
});

describe("portfolio yield copy", () => {
  it("labels a live Aave supply rate as variable and drops the hardcoded target", () => {
    expect(showsHardcodedTargetApy()).toBe(false);
    expect(aaveRateDetail("live")).toBe(" · variable · sourced from Aave, not Chainlink, not vault earnings");
    expect(aaveRateDetail("loading")).toBe("");
    expect(aaveRateDetail("none")).toBe("");
    const page = readFileSync(new URL("../page.js", import.meta.url), "utf8");
    expect(page).not.toContain("Target ~8.4% APY");
    expect(page).not.toContain("Not running yet");
    expect(page).not.toContain("Not monitoring");
    expect(page).toContain("<ChainlinkStatusLines />");
    expect(page).toContain("CRE Verified");
  });
});
