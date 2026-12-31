import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CHAIN_STATUS_SCHEMA,
  FALLBACK_SEPOLIA_REL_PATH,
  INDEX_REL_PATH,
  buildChainStatusPayload,
  chainStatusGet,
  coverageBadgeFor,
  loadChainRegistry,
  methodNotAllowed,
  probeEvmVault,
  sanitizeHttpsUrl,
} from "./chains";

const REAL_INDEX = JSON.parse(readFileSync(join(process.cwd(), INDEX_REL_PATH), "utf8"));

const LEGACY_SEPOLIA = {
  kind: "base-sepolia-testnet",
  chainId: 84532,
  broadcast: true,
  usdc: "0xba50cd2a20f6da35d788639e581bca8d0b5d4d5f",
  vault: "0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2",
  strategy: "0x901a7b8633e3d5b90781bb80e4ed6f5ecef7ebfd",
  allocatorGuard: "0xc0ce57d45b5028fa982ddd9683069f5830b711e5",
};

function indexFs(index) {
  return {
    cwd: "/fake",
    exists: (p) => p.endsWith(INDEX_REL_PATH),
    readText: () => JSON.stringify(index),
  };
}

describe("chain-status registry and live verification", () => {
  it("reads the real index.json from main, including explorerBaseUrl, deployBlock, rpcUrls, and coverage", async () => {
    const probeEvm = async (entry) => ({ ok: entry.chainId === 84532 && entry.status === "deployed", reason: "verified" });
    const payload = await buildChainStatusPayload({
      ...indexFs(REAL_INDEX),
      probeEvm,
      now: () => 1_798_555_000_000,
    });

    expect(payload.ok).toBe(true);
    expect(payload.schema).toBe(CHAIN_STATUS_SCHEMA);
    expect(payload.source).toBe("index");

    const v1 = payload.chains.find((c) => c.chainId === 84532 && c.version === "v1");
    expect(v1.name).toBe("Base Sepolia");
    expect(v1.manifestStatus).toBe("deployed");
    expect(v1.abiVersion).toBe("legacy");
    expect(v1.explorer).toBe("https://sepolia.basescan.org");
    expect(v1.manifestPath).toBe("contracts/deployments/base-sepolia.json");
    expect(v1).not.toHaveProperty("rpcUrls");
    expect(v1.displayStatus).toBe("live");
    expect(v1.label).toBe("Live");
    expect(v1.coverageBadge).toBeNull();

    const v2 = payload.chains.find((c) => c.chainId === 84532 && c.version === "v2");
    expect(v2.displayStatus).toBe("retired");
    expect(v2.label).toBe("Retired");

    const ethSepolia = payload.chains.find((c) => c.chainId === 11155111);
    expect(ethSepolia.displayStatus).toBe("coming_soon");
    expect(ethSepolia.label).toBe("Coming soon");
    expect(ethSepolia.coverageBadge).toBe("Partial: Aave USDC supply cap is full");

    const fuji = payload.chains.find((c) => c.chainId === 43113);
    expect(fuji.coverageBadge).toBe("Partial: no Uniswap");

    const amoy = payload.chains.find((c) => c.chainId === 80002);
    expect(amoy.coverageBadge).toBe("Fork test only");
    expect(amoy.label).not.toBe("Live");

    const optimism = payload.chains.find((c) => c.chainId === 10);
    expect(optimism.coverageBadge).toBe("Partial: no Yearn");

    const solana = payload.chains.find((c) => c.type === "svm");
    expect(solana.displayStatus).toBe("solana_separate");
    expect(solana.label).toBe("Solana dashboard");
    expect(solana.label).not.toBe("Coming soon");
    expect(solana.coverageBadge).toBeNull();
  });

  it("keeps a legacy status from becoming Coming soon, and treats unknown status as Unavailable", async () => {
    const index = {
      chains: [
        {
          chainId: 84532,
          name: "base-sepolia",
          type: "evm",
          status: "legacy",
          version: "v1",
          vault: "0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2",
          explorerBaseUrl: "https://sepolia.basescan.org",
          deployBlock: 12,
          manifestPath: "deployments/base-sepolia.json",
          coverage: { mode: "live", aave: true, uniswap: true, feeds: true, yearn: false },
          rpcUrls: ["https://sepolia.base.org"],
        },
        {
          chainId: 421614,
          name: "arbitrum-sepolia",
          type: "evm",
          status: "mystery",
          version: "v3",
          vault: "0x2222222222222222222222222222222222222222",
          coverage: { mode: "live", aave: true, uniswap: true, feeds: true, yearn: false },
        },
        {
          chainId: 80002,
          name: "polygon-amoy",
          type: "evm",
          status: "deployed",
          version: "v3",
          vault: "0x6666666666666666666666666666666666666666",
          coverage: { mode: "fork-only", aave: false, uniswap: false, feeds: true, yearn: false },
        },
        {
          chainId: 11155420,
          name: "optimism-sepolia",
          type: "evm",
          status: "retired",
          version: "v3",
        },
        {
          chainId: "solana",
          name: "solana",
          type: "svm",
          status: "planned",
          coverage: { mode: "fork-only", aave: false, uniswap: false, feeds: false, yearn: false, notes: "PLACEHOLDER" },
        },
      ],
    };
    const payload = await buildChainStatusPayload({
      ...indexFs(index),
      probeEvm: async () => ({ ok: true, reason: "verified" }),
      now: () => 1_798_555_000_000,
    });
    const byKey = Object.fromEntries(payload.chains.map((c) => [String(c.chainId) + ":" + c.version, c]));
    expect(byKey["84532:v1"].displayStatus).toBe("live");
    expect(byKey["84532:v1"].label).toBe("Live");
    expect(byKey["84532:v1"].deploymentBlock).toBe("12");
    expect(byKey["421614:v3"].displayStatus).toBe("unavailable");
    expect(byKey["421614:v3"].label).toBe("Unavailable");
    expect(byKey["80002:v3"].displayStatus).toBe("fork_only");
    expect(byKey["80002:v3"].label).toBe("Fork test only");
    expect(byKey["80002:v3"].label).not.toBe("Live");
    expect(byKey["11155420:v3"].label).toBe("Retired");
    const solana = payload.chains.find((c) => c.type === "svm");
    expect(solana.label).toBe("Solana dashboard");
    expect(solana.coverageBadge).toBeNull();
  });

  it("falls back to base-sepolia.json when index.json is absent without hardcoding other chains", async () => {
    const payload = await buildChainStatusPayload({
      cwd: "/fake",
      exists: (p) => p.endsWith(FALLBACK_SEPOLIA_REL_PATH),
      readText: () => JSON.stringify(LEGACY_SEPOLIA),
      probeEvm: async () => ({ ok: true, reason: "verified" }),
      now: () => 1_798_555_000_000,
    });
    expect(payload.source).toBe("fallback-base-sepolia");
    expect(payload.chains).toHaveLength(1);
    expect(payload.chains[0].chainId).toBe(84532);
    expect(payload.chains[0].displayStatus).toBe("live");
  });

  it("marks Base Sepolia Unavailable when deployed but the live read fails", async () => {
    const payload = await buildChainStatusPayload({
      cwd: "/fake",
      exists: (p) => p.endsWith(FALLBACK_SEPOLIA_REL_PATH),
      readText: () => JSON.stringify(LEGACY_SEPOLIA),
      probeEvm: async () => ({ ok: false, reason: "read_failed" }),
      now: () => 1_798_555_000_000,
    });
    expect(payload.chains[0].displayStatus).toBe("unavailable");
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

  it("tries index rpcUrls in order and falls back when an earlier RPC fails", async () => {
    const seen = [];
    const fetchImpl = async (url, init) => {
      seen.push(url);
      if (url.includes("dead")) return { ok: false, status: 503 };
      const body = JSON.parse(init.body);
      const result = body.method === "eth_getCode" ? "0x60806040" : "0x" + "0".repeat(62) + "64";
      return { ok: true, json: async () => ({ jsonrpc: "2.0", id: 1, result }) };
    };
    const res = await probeEvmVault(
      {
        type: "evm",
        vault: "0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2",
        rpcUrls: ["https://dead.example", "https://backup.example"],
      },
      { fetchImpl, timeoutMs: 1000 },
    );
    expect(res.ok).toBe(true);
    expect(seen[0]).toBe("https://dead.example");
    expect(seen).toContain("https://backup.example");
  });

  it("builds partial badges from false flags and notes", () => {
    expect(coverageBadgeFor({ mode: "live", aave: true, uniswap: true, feeds: true, yearn: false }, 84532)).toBeNull();
    expect(coverageBadgeFor({ mode: "partial", aave: true, uniswap: false, feeds: true, yearn: false }, 43113)).toBe("Partial: no Uniswap");
    expect(coverageBadgeFor({ mode: "partial", aave: true, uniswap: true, feeds: true, yearn: false }, 10)).toBe("Partial: no Yearn");
    expect(coverageBadgeFor({
      mode: "partial",
      aave: true,
      uniswap: true,
      feeds: true,
      yearn: false,
      notes: "Aave USDC supply cap is full, so allocation reverts.",
    }, 11155111)).toBe("Partial: Aave USDC supply cap is full");
    expect(coverageBadgeFor({ mode: "fork-only" }, 80002)).toBe("Fork test only");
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
  it("omits RPC URLs from every chain in the public status response", async () => {
    const payload = await buildChainStatusPayload({
      ...indexFs(REAL_INDEX),
      probeEvm: async () => ({ ok: true, reason: "verified" }),
    });
    expect(payload.chains.length).toBeGreaterThan(0);
    for (const chain of payload.chains) expect(chain).not.toHaveProperty("rpcUrls");
    expect(JSON.stringify(payload)).not.toContain("https://base-sepolia.publicnode.com");
  });
});
