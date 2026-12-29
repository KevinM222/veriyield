import { describe, expect, it } from "vitest";
import {
  CHAIN_STATUS_SCHEMA,
  FALLBACK_SEPOLIA_REL_PATH,
  INDEX_REL_PATH,
  buildChainStatusPayload,
  chainStatusGet,
  loadChainRegistry,
  methodNotAllowed,
  probeEvmVault,
  sanitizeHttpsUrl,
} from "./chains";

// Draft index.json schema fixture (test-only; never committed under contracts/deployments/).
const DRAFT_INDEX_FIXTURE = {
  schema: "veriyield.deployments/v1",
  chains: [
    {
      chainId: 84532,
      name: "Base Sepolia",
      version: "v1",
      status: "deployed",
      vault: "0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2",
      guard: "0xc0ce57d45b5028fa982ddd9683069f5830b711e5",
      strategy: "0x901a7b8633e3d5b90781bb80e4ed6f5ecef7ebfd",
      keeper: "0x50fbcf3d2BF63C923b8f710A82AA919714B06513",
      deploymentBlock: 19000000,
      explorer: "https://sepolia.basescan.org",
      usdc: "0xba50cd2a20f6da35d788639e581bca8d0b5d4d5f",
      manifestPath: "contracts/deployments/base-sepolia.json",
      abiVersion: "v1",
    },
    {
      chainId: 421614,
      name: "Arbitrum Sepolia",
      version: "v2",
      status: "planned",
      vault: null,
      guard: null,
      strategy: null,
      keeper: null,
      deploymentBlock: null,
      explorer: "https://sepolia.arbiscan.io",
      usdc: null,
      manifestPath: null,
      abiVersion: "v2",
    },
    {
      chainId: 11155420,
      name: "OP Sepolia",
      version: "v2",
      status: "deployed",
      vault: "0x2222222222222222222222222222222222222222",
      guard: "0x3333333333333333333333333333333333333333",
      strategy: "0x4444444444444444444444444444444444444444",
      keeper: null,
      deploymentBlock: 21000000,
      explorer: "https://sepolia-optimism.etherscan.io",
      usdc: "0x5555555555555555555555555555555555555555",
      manifestPath: "contracts/deployments/op-sepolia.json",
      abiVersion: "v2",
    },
    {
      chainId: 80002,
      name: "Polygon Amoy",
      version: "v1",
      status: "retired",
      vault: "0x6666666666666666666666666666666666666666",
      guard: null,
      strategy: null,
      keeper: null,
      deploymentBlock: 100,
      explorer: "https://amoy.polygonscan.com",
      usdc: null,
      manifestPath: "contracts/deployments/polygon-amoy.json",
      abiVersion: "v1",
    },
    {
      type: "svm",
      chainId: "solana-mainnet",
      name: "Solana",
      version: "kamino",
      status: "deployed",
      vault: null,
      explorer: "https://solscan.io",
    },
  ],
};

const LEGACY_SEPOLIA = {
  kind: "base-sepolia-testnet",
  chainId: 84532,
  broadcast: true,
  usdc: "0xba50cd2a20f6da35d788639e581bca8d0b5d4d5f",
  vault: "0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2",
  strategy: "0x901a7b8633e3d5b90781bb80e4ed6f5ecef7ebfd",
  allocatorGuard: "0xc0ce57d45b5028fa982ddd9683069f5830b711e5",
};

describe("chain-status registry and live verification", () => {
  it("loads index.json when present and resolves Live, Coming soon, Unavailable, Retired, and Solana", async () => {
    const exists = (p) => p.endsWith(INDEX_REL_PATH);
    const readText = () => JSON.stringify(DRAFT_INDEX_FIXTURE);
    const probeEvm = async (entry) => ({
      ok: entry.chainId === 84532,
      reason: entry.chainId === 84532 ? "verified" : "read_failed",
    });

    const payload = await buildChainStatusPayload({
      cwd: "/fake",
      exists,
      readText,
      probeEvm,
      now: () => 1_798_555_000_000,
    });

    expect(payload.ok).toBe(true);
    expect(payload.schema).toBe(CHAIN_STATUS_SCHEMA);
    expect(payload.source).toBe("index");
    expect(payload.chains).toHaveLength(5);

    const byId = Object.fromEntries(payload.chains.map((c) => [String(c.chainId), c]));
    expect(byId["84532"].displayStatus).toBe("live");
    expect(byId["84532"].label).toBe("Live");
    expect(byId["421614"].displayStatus).toBe("coming_soon");
    expect(byId["421614"].label).toBe("Coming soon");
    expect(byId["11155420"].displayStatus).toBe("unavailable");
    expect(byId["11155420"].label).toBe("Unavailable");
    expect(byId["80002"].displayStatus).toBe("retired");
    expect(byId["80002"].label).toBe("Retired");
    expect(byId["solana-mainnet"].displayStatus).toBe("solana_separate");
    expect(byId["solana-mainnet"].type).toBe("svm");
  });

  it("falls back to base-sepolia.json when index.json is absent without hardcoding other chains", async () => {
    const exists = (p) => p.endsWith(FALLBACK_SEPOLIA_REL_PATH);
    const readText = () => JSON.stringify(LEGACY_SEPOLIA);
    const payload = await buildChainStatusPayload({
      cwd: "/fake",
      exists,
      readText,
      probeEvm: async () => ({ ok: true, reason: "verified" }),
      now: () => 1_798_555_000_000,
    });

    expect(payload.source).toBe("fallback-base-sepolia");
    expect(payload.chains).toHaveLength(1);
    expect(payload.chains[0].chainId).toBe(84532);
    expect(payload.chains[0].displayStatus).toBe("live");
    expect(payload.chains[0].explorer).toBe("https://sepolia.basescan.org");
  });

  it("marks Base Sepolia Unavailable when deployed but the live read fails", async () => {
    const exists = (p) => p.endsWith(FALLBACK_SEPOLIA_REL_PATH);
    const readText = () => JSON.stringify(LEGACY_SEPOLIA);
    const payload = await buildChainStatusPayload({
      cwd: "/fake",
      exists,
      readText,
      probeEvm: async () => ({ ok: false, reason: "read_failed" }),
      now: () => 1_798_555_000_000,
    });

    expect(payload.chains[0].displayStatus).toBe("unavailable");
    expect(payload.chains[0].label).toBe("Unavailable");
  });

  it("handles corrupt index.json without throwing", () => {
    const reg = loadChainRegistry({
      cwd: "/fake",
      exists: (p) => p.endsWith(INDEX_REL_PATH),
      readText: () => "{bad json",
    });
    expect(reg.source).toBe("index-error");
    expect(reg.entries).toEqual([]);
  });

  it("rejects non-https explorer URLs", () => {
    expect(sanitizeHttpsUrl("https://sepolia.basescan.org/")).toBe("https://sepolia.basescan.org");
    expect(sanitizeHttpsUrl("http://sepolia.basescan.org")).toBeNull();
    expect(sanitizeHttpsUrl("javascript:alert(1)")).toBeNull();
  });

  it("verifies EVM vault via eth_getCode and eth_call with fallback", async () => {
    let calls = 0;
    const fetchImpl = async (url, init) => {
      calls += 1;
      if (url.includes("first")) return { ok: false, status: 503 };
      const body = JSON.parse(init.body);
      const result = body.method === "eth_getCode"
        ? "0x60806040"
        : "0x" + "0".repeat(62) + "64";
      return { ok: true, json: async () => ({ jsonrpc: "2.0", id: 1, result }) };
    };
    const res = await probeEvmVault(
      {
        type: "evm",
        vault: "0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2",
        rpcUrls: ["https://first.invalid", "https://second.valid"],
      },
      { fetchImpl, timeoutMs: 1000 },
    );
    expect(res.ok).toBe(true);
    expect(calls).toBe(4);
  });

  it("refuses query params with 400 and write methods with 405", async () => {
    const bad = await chainStatusGet("https://veriyield.vercel.app/api/chain-status?chainId=84532", {
      state: { cache: null, flight: null },
    });
    expect(bad.status).toBe(400);

    const denied = methodNotAllowed();
    expect(denied.status).toBe(405);
    expect(denied.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
  });
});
