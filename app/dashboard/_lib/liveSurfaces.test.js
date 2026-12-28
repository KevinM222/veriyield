import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  SEPOLIA_PANEL_ACTION,
  aaveRateDetail,
  showsHardcodedTargetApy,
  simulatedModalTitle,
} from "./liveSurfaces";
import { actionError } from "./statusCopy";

describe("network action mode", () => {
  it("names the missing vault for this network and does not claim a transaction was sent", () => {
    expect(simulatedModalTitle("deposit")).toBe("Deposit on this network (no vault is deployed here)");
    expect(simulatedModalTitle("withdraw")).toBe("Withdraw on this network (no vault is deployed here)");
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
    expect(SEPOLIA_PANEL_ACTION).toMatch(/Testnet vault/);
  });
});

describe("portfolio yield copy", () => {
  it("labels a live Aave supply rate as variable and drops the hardcoded target", () => {
    expect(showsHardcodedTargetApy()).toBe(false);
    expect(aaveRateDetail("live")).toBe(" · variable · from Aave");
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
