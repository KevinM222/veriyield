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
  minIdleBps: 0n,
  epochMoveBps: 2_500n,
  cooldown: 3_600n,
  configs: [true, 40_000_000_000n, 10_000n],
  totalDebt: 1_761_446_389n,
  totalIdle: 1_248_499_677n,
};
LIVE.totalAssets = 3_009_946_066n;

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
      "Strategy cap: 100% of vault assets (now about 3,010 USDC) · hard max 40,000 USDC",
      "Whole vault (all depositors): Invested: 58.5% (1,761.446389 USDC in strategy · 1,248.499677 USDC idle)",
      "Idle floor: 0% (no minimum idle required)",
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
    expect(view.rows[0].value).toBe("Unavailable");
    expect(view.rows[4].value).toBe("1,000,000 USDC");
    expect(view.status).toBe("partial");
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

describe("Guardrails security follow-ups from #174", () => {
  it("L-1: a read that throws renders as Unavailable", async () => {
    const thrower = { readContract() { throw new Error("client exploded"); } };
    const view = await readOnchainGuardrails(thrower, GATE);
    expect(view.status).toBe("unavailable");
    expect(view.rows.length).toBeGreaterThan(0);
    expect(view.rows.every((row) => row.value === "Unavailable")).toBe(true);
    const hook = readFileSync("app/dashboard/_hooks/useOnchainGuardrails.js", "utf8");
    expect(hook).toContain("next = GUARDRAILS_UNAVAILABLE;");
  });

  it("L-2: when only some reads fail the card is partial, not live", async () => {
    const view = await readOnchainGuardrails(fakeClient({ ...LIVE, totalDebt: new Error("execution reverted") }), GATE);
    expect(view.status).toBe("partial");
    const invested = view.rows.find((row) => row.id === "invested");
    expect(invested.label).toBe("Whole vault (all depositors)");
    expect(invested.value).toBe("Unavailable");
    expect(view.rows.at(-1)).toMatchObject({ id: "partial" });
    expect(view.rows.at(-1).value).toMatch(/^Partial:/);
    const full = await readOnchainGuardrails(fakeClient(LIVE), GATE);
    expect(full.status).toBe("live");
    expect(full.rows.some((row) => row.id === "partial")).toBe(false);
  });

  it("I-1: if the primary RPC fails partway, the whole snapshot is redone on the fallback", async () => {
    const timeout = Object.assign(new Error("The request took too long to respond."), { name: "TimeoutError" });
    const primaryCalls = [];
    const fallbackCalls = [];
    const primary = fakeClient({ ...LIVE, minIdleBps: timeout }, primaryCalls);
    const fallback = fakeClient({ ...LIVE, totalDebt: 1_000_000_000n, totalIdle: 2_009_946_066n }, fallbackCalls);
    const view = await readOnchainGuardrails([primary, fallback], GATE);
    expect(primaryCalls.length).toBe(8);
    expect(fallbackCalls.length).toBe(8);
    const invested = view.rows.find((row) => row.id === "invested");
    // Values come only from the fallback snapshot.
    expect(invested.value).toBe("Invested: 33.2% (1,000 USDC in strategy · 2,009.946066 USDC idle)");
    expect(view.status).toBe("live");
  });

  it("I-1: a contract revert on the primary does not switch endpoints", async () => {
    const primaryCalls = [];
    const fallbackCalls = [];
    const revert = Object.assign(new Error("Execution reverted."), { name: "ContractFunctionExecutionError" });
    const view = await readOnchainGuardrails([
      fakeClient({ ...LIVE, cooldown: revert }, primaryCalls),
      fakeClient(LIVE, fallbackCalls),
    ], GATE);
    expect(fallbackCalls.length).toBe(0);
    expect(view.status).toBe("partial");
  });

  it("I-1: uses the primary snapshot when the primary answers every read", async () => {
    const fallbackCalls = [];
    const view = await readOnchainGuardrails([fakeClient(LIVE), fakeClient(LIVE, fallbackCalls)], GATE);
    expect(fallbackCalls.length).toBe(0);
    expect(view.status).toBe("live");
  });

  it("I-2: a missing hook or guard address shows Unavailable, not the preview text", async () => {
    for (const gate of [{ ...GATE, hook: null }, { ...GATE, allocatorGuard: null }, { ...GATE, hook: "0x0000000000000000000000000000000000000000" }]) {
      const calls = [];
      const view = await readOnchainGuardrails(fakeClient(LIVE, calls), gate);
      expect(view.status).toBe("unavailable");
      expect(view.rows.every((row) => row.value === "Unavailable")).toBe(true);
      expect(calls.length).toBe(0);
    }
    const off = await readOnchainGuardrails(fakeClient(LIVE), { ...GATE, enabled: false, hook: null });
    expect(off).toEqual({ status: "off", rows: [] });
  });

  it("shows the strategy cap without a current amount when total assets could not be read", async () => {
    const view = await readOnchainGuardrails(fakeClient({ ...LIVE, totalAssets: new Error("execution reverted") }), GATE);
    expect(view.rows[0].value).toBe("100% of vault assets · hard max 40,000 USDC");
    expect(view.status).toBe("partial");
  });
});

const AFTER_DEC_31 = {
  ...LIVE,
  minIdleBps: 0n,
  configs: [true, 40_000_000_000n, 10_000n],
  totalDebt: 3_009_946_066n,
  totalIdle: 0n,
};

function viemRevert() {
  // Shape viem 2 throws for a reverted eth_call.
  const rpc = Object.assign(new Error("RPC Request failed.\n\nDetails: execution reverted"), {
    name: "RpcRequestError",
    code: 3,
  });
  const reverted = Object.assign(new Error("execution reverted"), { name: "ContractFunctionRevertedError", cause: rpc });
  return Object.assign(new Error("The contract function \"cooldown\" reverted."), {
    name: "ContractFunctionExecutionError",
    cause: reverted,
  });
}

describe("Guardrails copy follows the on-chain guard in both states", () => {
  it("shows the live 100% cap and 0% idle floor from the chain", async () => {
    const view = await readOnchainGuardrails(fakeClient(LIVE), GATE);
    expect(view.rows[0].value).toBe("100% of vault assets (now about 3,010 USDC) · hard max 40,000 USDC");
    expect(view.rows[2].value).toBe("0% (no minimum idle required)");
  });

  it("still formats an 80% cap and 20% idle floor when the chain returns those limits", async () => {
    const view = await readOnchainGuardrails(fakeClient({ ...LIVE, minIdleBps: 2_000n, configs: [true, 40_000_000_000n, 8_000n] }), GATE);
    expect(view.rows[0].value).toBe("80% of vault assets (now about 2,408 USDC) · hard max 40,000 USDC");
    expect(view.rows[2].value).toBe("20% (601.989213 USDC now)");
  });

  it("shows 100% cap and a 0% idle floor after the Dec 31 setParams, with no code change", async () => {
    const view = await readOnchainGuardrails(fakeClient(AFTER_DEC_31), GATE);
    expect(view.status).toBe("live");
    expect(view.rows.map((row) => row.label + ": " + row.value)).toEqual([
      "Strategy cap: 100% of vault assets (now about 3,010 USDC) · hard max 40,000 USDC",
      "Whole vault (all depositors): Invested: 100% (3,009.946066 USDC in strategy · 0 USDC idle)",
      "Idle floor: 0% (no minimum idle required)",
      "Epoch move cap: 25% · cooldown 1 hour",
      "Deposit cap: 1,000,000 USDC",
    ]);
    const text = view.rows.map((row) => row.value).join(" ");
    expect(text).not.toMatch(/80%|20%/);
  });

  it("still decodes the live v1 guard's 3-field configs and a later 4-field configs", async () => {
    const three = await readOnchainGuardrails(fakeClient({ ...AFTER_DEC_31, configs: [true, 40_000_000_000n, 10_000n] }), GATE);
    const four = await readOnchainGuardrails(fakeClient({ ...AFTER_DEC_31, configs: [true, 40_000_000_000n, 10_000n, 1n] }), GATE);
    const named = await readOnchainGuardrails(fakeClient({ ...AFTER_DEC_31, configs: { approved: true, capAbs: 40_000_000_000n, capBps: 10_000n, maxLossBps: 1n } }), GATE);
    for (const view of [three, four, named]) {
      expect(view.rows[0].value).toBe("100% of vault assets (now about 3,010 USDC) · hard max 40,000 USDC");
    }
  });
});

describe("Guardrails security follow-ups from #178", () => {
  it("Low1: the hook's load path turns a thrown read into Unavailable", async () => {
    const { loadGuardrailsView } = await import("../_hooks/useOnchainGuardrails.js");
    const thrown = await loadGuardrailsView(async () => { throw new Error("read exploded"); });
    expect(thrown.status).toBe("unavailable");
    expect(thrown.rows.length).toBeGreaterThan(0);
    expect(thrown.rows.every((row) => row.value === "Unavailable")).toBe(true);
    const rejected = await loadGuardrailsView(() => Promise.reject(new Error("rejected")));
    expect(rejected.status).toBe("unavailable");
    expect((await loadGuardrailsView(async () => undefined)).status).toBe("unavailable");
    expect((await loadGuardrailsView(async () => ({ status: "live" }))).status).toBe("unavailable");
    const ok = await loadGuardrailsView(() => readOnchainGuardrails(fakeClient(LIVE), GATE));
    expect(ok.status).toBe("live");
    const hook = readFileSync("app/dashboard/_hooks/useOnchainGuardrails.js", "utf8");
    expect(hook).toContain("const next = await loadGuardrailsView();");
  });

  it("Low2: a viem revert wrapped around RpcRequestError code 3 is a per-field failure, not a transport failure", async () => {
    const { isTransportFailure, isContractCallFailure } = await import("./guardrailsRead");
    expect(isContractCallFailure(viemRevert())).toBe(true);
    expect(isTransportFailure(viemRevert())).toBe(false);
    const bareCode3 = Object.assign(new Error("RPC Request failed."), { name: "RpcRequestError", code: 3 });
    expect(isTransportFailure(bareCode3)).toBe(false);
    const timeout = Object.assign(new Error("The request took too long to respond."), { name: "TimeoutError" });
    expect(isTransportFailure(timeout)).toBe(true);
    const limited = Object.assign(new Error("Too Many Requests"), { name: "HttpRequestError", status: 429 });
    expect(isTransportFailure(limited)).toBe(true);
  });

  it("Low2: a revert on the primary marks only that row Unavailable (Partial) and does not reread from publicnode", async () => {
    const primaryCalls = [];
    const fallbackCalls = [];
    const view = await readOnchainGuardrails([
      fakeClient({ ...LIVE, cooldown: viemRevert() }, primaryCalls),
      fakeClient({ ...LIVE, cooldown: viemRevert() }, fallbackCalls),
    ], GATE);
    expect(fallbackCalls.length).toBe(0);
    expect(view.status).toBe("partial");
    expect(view.rows.find((row) => row.id === "epoch").value).toBe("Unavailable");
    expect(view.rows.find((row) => row.id === "strategy").value).toMatch(/^100% of vault assets/);
    expect(view.rows.at(-1).id).toBe("partial");
  });

  it("Low2: a transport failure on the primary still falls back to publicnode", async () => {
    const fallbackCalls = [];
    const down = Object.assign(new Error("HTTP request failed."), { name: "HttpRequestError", status: 503 });
    const view = await readOnchainGuardrails([
      fakeClient({ ...LIVE, cap: down }, []),
      fakeClient(AFTER_DEC_31, fallbackCalls),
    ], GATE);
    expect(fallbackCalls.length).toBe(8);
    expect(view.status).toBe("live");
    expect(view.rows[0].value).toMatch(/^100% of vault assets/);
  });

  it("reads the whole snapshot at one block when the client reports a block number", async () => {
    const calls = [];
    const client = { ...fakeClient(LIVE, calls), async getBlockNumber() { return 77_918_938n; } };
    const view = await readOnchainGuardrails(client, GATE);
    expect(view.status).toBe("live");
    expect(calls.length).toBe(8);
    for (const call of calls) expect(call.blockNumber).toBe(77_918_938n);
  });

  it("falls back when the primary cannot report a block number because of a transport failure", async () => {
    const fallbackCalls = [];
    const primary = { ...fakeClient(LIVE), async getBlockNumber() { throw Object.assign(new Error("fetch failed"), { name: "HttpRequestError" }); } };
    const view = await readOnchainGuardrails([primary, fakeClient(LIVE, fallbackCalls)], GATE);
    expect(fallbackCalls.length).toBe(8);
    expect(view.status).toBe("live");
  });

  it("Info: the primary RPC does not retry before the fallback, and dead helpers are gone", () => {
    const source = readFileSync("app/dashboard/_lib/guardrailsRead.js", "utf8");
    expect(source).toContain("retryCount: index === 0 ? 0 : 1");
    expect(source).not.toContain("guardrailsReadClient()");
    const limits = readFileSync("app/dashboard/_lib/vaultLimits.js", "utf8");
    expect(limits).not.toMatch(/selectVaultLimits|formatVaultLimits|LIMITS_/);
  });
});

import { createPublicClient, custom, encodeFunctionResult, HttpRequestError, TimeoutError } from "viem";
import { baseSepolia } from "viem/chains";

/**
 * A real viem public client over a mocked transport. `failCall(call)` may
 * return an Error to throw, "0x" to answer with no data, or nothing to answer
 * normally. getBlockNumber always succeeds.
 */
function viemClient(values, failCall = () => undefined, log = []) {
  return createPublicClient({
    chain: baseSepolia,
    transport: custom({
      async request({ method, params }) {
        if (method === "eth_blockNumber") {
          log.push({ method });
          return "0x4a4f0fa";
        }
        if (method !== "eth_call") return "0x0";
        const [{ to, data }, block] = params;
        const selector = data.slice(0, 10);
        const abi = [
          { type: "function", name: "cap", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
          { type: "function", name: "totalAssets", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
          { type: "function", name: "minIdleBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
          { type: "function", name: "epochMoveBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
          { type: "function", name: "cooldown", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
          { type: "function", name: "configs", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "bool" }, { type: "uint256" }, { type: "uint256" }] },
          { type: "function", name: "totalDebt", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
          { type: "function", name: "totalIdle", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
        ];
        const { toFunctionSelector } = await import("viem");
        const fn = abi.find((item) => toFunctionSelector(item) === selector);
        const call = { method, to: String(to).toLowerCase(), functionName: fn?.name, block };
        log.push(call);
        const failure = failCall(call);
        if (failure instanceof Error) throw failure;
        if (failure === "0x") return "0x";
        const result = fn.name === "configs" ? values.configs : values[fn.name];
        return encodeFunctionResult({ abi, functionName: fn.name, result });
      },
    }, { retryCount: 0 }),
  });
}

const rpcError = (code, message, data) => Object.assign(new Error(message), { code, data });

describe("Guardrails fallback with real viem clients (security review of #181, Medium 1)", () => {
  const transportFailures = {
    "HTTP 503": () => new HttpRequestError({ status: 503, url: "https://sepolia.base.org" }),
    "HTTP 429": () => new HttpRequestError({ status: 429, url: "https://sepolia.base.org" }),
    timeout: () => new TimeoutError({ url: "https://sepolia.base.org" }),
    "JSON-RPC -32005 limit": () => rpcError(-32005, "limit exceeded"),
    "JSON-RPC -32603 internal error": () => rpcError(-32603, "internal error"),
    "JSON-RPC -32000 header not found": () => rpcError(-32000, "header not found"),
  };

  for (const [label, makeError] of Object.entries(transportFailures)) {
    it(`${label} on one eth_call after a good block number falls back to the second RPC and renders full values`, async () => {
      const primaryLog = [];
      const fallbackLog = [];
      let failedOnce = false;
      const primary = viemClient(LIVE, (call) => {
        if (call.functionName === "cooldown" && !failedOnce) {
          failedOnce = true;
          return makeError();
        }
        return undefined;
      }, primaryLog);
      const fallback = viemClient(AFTER_DEC_31, () => undefined, fallbackLog);
      const view = await readOnchainGuardrails([primary, fallback], GATE);
      expect(primaryLog.some((entry) => entry.method === "eth_blockNumber")).toBe(true);
      expect(fallbackLog.filter((entry) => entry.method === "eth_call").length).toBe(8);
      expect(view.status).toBe("live");
      // Every row comes from the fallback snapshot.
      expect(view.rows[0].value).toBe("100% of vault assets (now about 3,010 USDC) · hard max 40,000 USDC");
      expect(view.rows[2].value).toBe("0% (no minimum idle required)");
    });
  }

  it("HTTP 503 on every eth_call falls back and renders full values", async () => {
    const fallbackLog = [];
    const primary = viemClient(LIVE, () => new HttpRequestError({ status: 503, url: "https://sepolia.base.org" }));
    const view = await readOnchainGuardrails([primary, viemClient(LIVE, () => undefined, fallbackLog)], GATE);
    expect(fallbackLog.filter((entry) => entry.method === "eth_call").length).toBe(8);
    expect(view.status).toBe("live");
  });

  const reverts = {
    "revert code 3": () => rpcError(3, "execution reverted", "0x"),
    "revert -32000 execution reverted": () => rpcError(-32000, "execution reverted"),
    "no data (0x)": () => "0x",
  };

  for (const [label, makeFailure] of Object.entries(reverts)) {
    it(`${label} on one eth_call shows Partial and does not fall back`, async () => {
      const fallbackLog = [];
      const primary = viemClient(LIVE, (call) => (call.functionName === "cooldown" ? makeFailure() : undefined));
      const view = await readOnchainGuardrails([primary, viemClient(LIVE, () => undefined, fallbackLog)], GATE);
      expect(fallbackLog.length).toBe(0);
      expect(view.status).toBe("partial");
      expect(view.rows.find((row) => row.id === "epoch").value).toBe("Unavailable");
      expect(view.rows[0].value).toMatch(/^100% of vault assets/);
    });
  }

  it("pins every eth_call to the block number it read", async () => {
    const log = [];
    const view = await readOnchainGuardrails(viemClient(LIVE, () => undefined, log), GATE);
    expect(view.status).toBe("live");
    const calls = log.filter((entry) => entry.method === "eth_call");
    expect(calls.length).toBe(8);
    for (const call of calls) expect(call.block).toBe("0x4a4f0fa");
  });

  it("classifies wrapped viem errors by their cause", async () => {
    const { isContractCallFailure, isTransportFailure } = await import("./guardrailsRead");
    const capture = async (failure) => {
      const client = viemClient(LIVE, () => failure);
      try {
        await client.readContract({ address: GATE.allocatorGuard, abi: [{ type: "function", name: "cooldown", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] }], functionName: "cooldown" });
      } catch (error) {
        return error;
      }
      return null;
    };
    for (const makeError of Object.values(transportFailures)) {
      const error = await capture(makeError());
      expect(error.name).toBe("ContractFunctionExecutionError");
      expect(isTransportFailure(error)).toBe(true);
      expect(isContractCallFailure(error)).toBe(false);
    }
    for (const makeFailure of Object.values(reverts)) {
      const error = await capture(makeFailure());
      expect(isContractCallFailure(error)).toBe(true);
      expect(isTransportFailure(error)).toBe(false);
    }
    expect(isTransportFailure(new Error("something unexpected"))).toBe(true);
  });
});
