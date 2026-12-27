import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GUARDRAILS_RPC_URLS, GUARDRAILS_UNAVAILABLE, readOnchainGuardrails } from "./guardrailsRead";

const GATE = {
  enabled: true,
  vault: "0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2",
  hook: "0x0f7e0f9725e1c7f30def1b30a55a39385dce1b33",
  strategy: "0x901a7b8633e3d5b90781bb80e4ed6f5ecef7ebfd",
  allocatorGuard: "0xc0ce57d45b5028fa982ddd9683069f5830b711e5",
};

const LIVE = {
  cap: 1_000_000_000_000n,
  totalAssets: 3_009_999_760n,
  minIdleBps: 2_000n,
  epochMoveBps: 2_500n,
  cooldown: 3_600n,
  configs: [true, 40_000_000_000n, 8_000n],
};

function fakeClient(values, calls = []) {
  return {
    async readContract(call) {
      calls.push(call);
      const value = values[call.functionName];
      if (value instanceof Error) throw value;
      return value;
    },
  };
}

describe("Guardrails read from Base Sepolia on every network", () => {
  it("tries sepolia.base.org first and falls back to publicnode", () => {
    expect(GUARDRAILS_RPC_URLS).toEqual([
      "https://sepolia.base.org",
      "https://base-sepolia-rpc.publicnode.com",
    ]);
  });

  it("reads the v1 vault, hook, and guard and formats the live values", async () => {
    const calls = [];
    const view = await readOnchainGuardrails(fakeClient(LIVE, calls), GATE);
    expect(view.status).toBe("live");
    expect(view.rows.map((row) => row.label + ": " + row.value)).toEqual([
      "Strategy cap: 80% of vault assets · up to 40,000 USDC",
      "Idle floor: 20% (601.999952 USDC now)",
      "Epoch move cap: 25% · cooldown 1 hour",
      "Deposit cap: 1,000,000 USDC",
    ]);
    const targets = calls.map((call) => call.address.toLowerCase() + " " + call.functionName);
    expect(targets).toContain(GATE.vault + " totalAssets");
    expect(targets).toContain(GATE.hook + " cap");
    expect(targets).toContain(GATE.allocatorGuard + " configs");
    const configs = calls.find((call) => call.functionName === "configs");
    expect(configs.args).toEqual([GATE.strategy]);
    // The 3-word decode of the live v1 guard.
    expect(configs.abi.find((item) => item.name === "configs").outputs.map((output) => output.type)).toEqual(["bool", "uint256", "uint256"]);
  });

  it("marks only the failed read Unavailable", async () => {
    const view = await readOnchainGuardrails(fakeClient({ ...LIVE, configs: new Error("reverted") }), GATE);
    expect(view.status).toBe("live");
    expect(view.rows[0].value).toBe("Unavailable");
    expect(view.rows[3].value).toBe("1,000,000 USDC");
  });

  it("reports unavailable when every read fails", async () => {
    const fail = new Error("rpc down");
    const view = await readOnchainGuardrails(fakeClient({
      cap: fail, totalAssets: fail, minIdleBps: fail, epochMoveBps: fail, cooldown: fail, configs: fail,
    }), GATE);
    expect(view.status).toBe("unavailable");
    expect(view.rows.every((row) => row.value === "Unavailable")).toBe(true);
    expect(GUARDRAILS_UNAVAILABLE.status).toBe("unavailable");
  });

  it("stays off when the testnet vault is not deployed", async () => {
    const view = await readOnchainGuardrails(fakeClient(LIVE), { ...GATE, enabled: false });
    expect(view).toEqual({ status: "off", rows: [] });
  });

  it("is wired to the dashboard without depending on the selected network", () => {
    const page = readFileSync("app/dashboard/page.js", "utf8");
    const hook = readFileSync("app/dashboard/_hooks/useOnchainGuardrails.js", "utf8");
    expect(page).toContain("const guardrails = useOnchainGuardrails();");
    expect(page).not.toContain("useVaultLimits");
    expect(hook).not.toMatch(/chainId/);
    expect(hook).toContain("subscribeVaultReads");
  });

  it("leaves the Testnet vault panel as the only Deposit and Withdraw", () => {
    const page = readFileSync("app/dashboard/page.js", "utf8");
    expect(page).not.toContain("px-8");
    expect(page).not.toContain("simulatedModalTitle");
    expect(page).not.toContain("no vault is deployed here");
    expect(page).toContain("<VaultActions");
  });
});
