/**
 * End-to-end handler tests on the official CRE SDK test runtime (bun only: the SDK's test harness
 * imports bun:test). They run the real `onCronTrigger` with the SDK's EvmMock and HttpActionsMock,
 * so the multicall plumbing, consensus and the HTTP alert request are exercised exactly as wired.
 *
 *   bun test ./handler_spec.ts
 *
 * Named *_spec.ts so vitest (which runs the pure unit tests) does not pick it up.
 */
import { expect } from "bun:test";
import { getNetwork } from "@chainlink/cre-sdk";
import { EvmMock, HttpActionsMock, newTestRuntime, test } from "@chainlink/cre-sdk/test";
import { bytesToHex, decodeFunctionData, encodeFunctionResult, parseAbi, type Hex } from "viem";
import { configSchema, type Config } from "./config";
import simulationJson from "./config.simulation.json";
import sepoliaJson from "./config.sepolia.json";
import { aggregate3Reply, FIXTURE_NOW, flowResults, govResults, liveResults } from "./fixtures.sepolia";
import { onCronTrigger } from "./main";
import { aaveDataProviderAbi, aggregatorV3Abi, multicall3Abi, type CallResult } from "./multicall";
import { RAY } from "./report";
import { strategyAbi } from "./sepolia";

const parse = (j: unknown) => configSchema.parse(JSON.parse(JSON.stringify(j)));
const b64 = (hex: Hex) => Buffer.from(hex.slice(2), "hex").toString("base64");
const selectorOf = (name: string) => getNetwork({ chainFamily: "evm", chainSelectorName: name })!.chainSelector.selector;
const RELAY = "https://relay.example.org/veriyield";

type Sent = { url: string; method: string; headers: Record<string, string[]>; body: unknown; store: boolean | undefined };

function run(config: Config) {
  const runtime = newTestRuntime<Config>(null, { timeProvider: () => FIXTURE_NOW * 1000 }, config);
  const out = JSON.parse(onCronTrigger(runtime as never) as string);
  return { out, logs: runtime.getLogs() };
}

function mockRelay(reply: (req: Sent) => number | Error) {
  const sent: Sent[] = [];
  HttpActionsMock.testInstance().sendRequest = (req) => {
    const s: Sent = {
      url: req.url,
      method: req.method,
      headers: Object.fromEntries(Object.entries(req.multiHeaders).map(([k, v]) => [k, v.values])),
      body: JSON.parse(new TextDecoder().decode(req.body)),
      store: req.cacheSettings?.store,
    };
    sent.push(s);
    const r = reply(s);
    if (r instanceof Error) throw r;
    return { statusCode: r, body: "" };
  };
  return sent;
}

/** Block selector of every Sepolia multicall in the current test: "-2" is latest, "-3" is finalized. */
let blocks: string[] = [];
function mockSepolia(results: CallResult[] | Error, gov: CallResult[] | Error = govResults(), flow: CallResult[] | Error = flowResults()) {
  const cfg = parse(sepoliaJson).sepolia!;
  let calls = 0;
  blocks = [];
  EvmMock.testInstance(selectorOf(cfg.chainName)).callContract = (req) => {
    calls++;
    expect(bytesToHex(req.call!.to).toLowerCase()).toBe(cfg.multicall3.toLowerCase());
    // The profile makes exactly three multicalls: vault/feed (14 sub-calls), governance (31), flow (13).
    const n = decodeFunctionData({ abi: multicall3Abi, data: bytesToHex(req.call!.data) }).args[0].length;
    const r = n === 14 ? results : n === 31 ? gov : flow;
    // Block selector on the wire: |value| 2 with sign -1 is latest, 3 with sign -1 is finalized (cre-sdk 1.23.0).
    const b = req.blockNumber as unknown as { absVal: Uint8Array; sign: bigint };
    blocks.push(`${Number(b.sign) < 0 ? "-" : ""}${b.absVal[0]}`);
    if (r instanceof Error) throw r;
    return { data: b64(aggregate3Reply(r)) };
  };
  return () => calls;
}

// ---------------- Sepolia profile ----------------

test("sepolia: live state passes 26/26 with three reads, and alerting (off) makes no HTTP call", () => {
  const reads = mockSepolia(liveResults());
  const sent = mockRelay(() => 200);
  const { out, logs } = run(parse(sepoliaJson));
  expect(out.summary).toBe("PASS: 26/26 checks passed");
  expect(reads()).toBe(3);
  // The committed config reads the latest block on all three multicalls.
  expect(blocks).toHaveLength(3);
  for (const b of blocks) expect(b).toBe("-2");
  expect(out.alertDelivery).toEqual({ status: "disabled", detail: "alerting is disabled in config" });
  expect(sent).toHaveLength(0);
  expect(logs.some((l) => l.includes("PASS: 26/26"))).toBe(true);
});

const enabled = (j: unknown, minSeverity = "critical") => parse({ ...(j as object), alerting: { enabled: true, relayUrl: RELAY, minSeverity, dedupeWindowSeconds: 3600 } });
const shortfall = () => liveResults({ strategyAssets: { success: true, returnData: encodeFunctionResult({ abi: strategyAbi, functionName: "totalAssets", result: 1_000_000n }) } });

test("sepolia: a backing shortfall POSTs one critical alert to the relay", () => {
  mockSepolia(shortfall());
  const sent = mockRelay(() => 202);
  const { out } = run(enabled(sepoliaJson));
  expect(out.severity).toBe("critical");
  expect(out.failedChecks).toEqual(["vault-backing"]);
  expect(sent).toHaveLength(1);
  const s = sent[0]!;
  expect(s.url).toBe(RELAY);
  expect(s.method).toBe("POST");
  expect(s.store).toBe(false);
  expect(s.headers["Content-Type"]).toEqual(["application/json"]);
  expect(s.body).toMatchObject({ schema: "veriyield.cre.alert/v1", profile: "sepolia", severity: "critical", failedChecks: ["vault-backing"] });
  expect(s.headers["Idempotency-Key"]).toEqual([(s.body as { dedupeKey: string }).dedupeKey]);
  expect(out.alertDelivery.status).toBe("sent");
});

test("sepolia: relay rejection or transport error is reported, never thrown", () => {
  mockSepolia(shortfall());
  mockRelay(() => 500);
  expect(run(enabled(sepoliaJson)).out.alertDelivery).toEqual({ status: "failed", detail: "relay rejected:500" });
});

test("sepolia: relay transport error is reported, report still returned", () => {
  mockSepolia(shortfall());
  mockRelay(() => new Error("connection refused"));
  const { out } = run(enabled(sepoliaJson));
  expect(out.alertDelivery.status).toBe("failed");
  expect(out.alertDelivery.detail).toContain("connection refused");
  expect(out.failedChecks).toEqual(["vault-backing"]);
});

test("sepolia: a governance flag (guardian pause) alerts critical while vault checks stay green", () => {
  const paused = govResults({ hookPausedUntil: { success: true, returnData: encodeFunctionResult({ abi: parseAbi(["function pausedUntil() view returns (uint256)"]), functionName: "pausedUntil", result: BigInt(FIXTURE_NOW + 7200) }) } });
  mockSepolia(liveResults(), paused);
  const sent = mockRelay(() => 200);
  const { out } = run(enabled(sepoliaJson));
  expect(out.failedChecks).toEqual(["deposits-paused"]);
  expect(out.severity).toBe("critical");
  expect(sent).toHaveLength(1);
  expect((sent[0]!.body as { failedChecks: string[] }).failedChecks).toEqual(["deposits-paused"]);
});

test("sepolia: readBlock omitted means finalized on every multicall", () => {
  mockSepolia(liveResults());
  const j = JSON.parse(JSON.stringify(sepoliaJson));
  delete j.sepolia.readBlock;
  const { out } = run(parse(j));
  expect(blocks).toHaveLength(3);
  for (const b of blocks) expect(b).toBe("-3");
  // The finalized lag is exactly what the flow read-lag check exists to show (fixture block is 30s old, so it still passes here).
  expect(out.checks.find((c: { name: string }) => c.name === "read-lag").detail).toContain("read at finalized block");
});

test("sepolia: a flow breach (idle cash short of booked idle) alerts critical while other checks stay green", () => {
  const short = flowResults({ vaultCash: { success: true, returnData: encodeFunctionResult({ abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", result: 5_000_000n }) } });
  mockSepolia(liveResults(), govResults(), short);
  const sent = mockRelay(() => 200);
  const { out } = run(enabled(sepoliaJson));
  expect(out.failedChecks).toEqual(["vault-idle-cash-shortfall", "withdraw-liquidity"]);
  expect(out.severity).toBe("critical");
  expect(sent).toHaveLength(1);
});

test("sepolia: if the flow multicall fails, only its 6 checks fail", () => {
  mockSepolia(liveResults(), govResults(), new Error("flow rpc down"));
  const { out } = run(parse(sepoliaJson));
  expect(out.failedChecks).toHaveLength(6);
  expect(out.checks.filter((c: { status: string }) => c.status === "pass")).toHaveLength(20);
  expect(out.checks.find((c: { name: string }) => c.name === "read-lag").detail).toContain("flow rpc down");
});

test("sepolia: if the governance multicall fails, only its 11 checks fail", () => {
  mockSepolia(liveResults(), new Error("gov rpc down"));
  const { out } = run(parse(sepoliaJson));
  expect(out.failedChecks).toHaveLength(11);
  expect(out.checks.filter((c: { status: string }) => c.status === "pass")).toHaveLength(15);
  expect(out.checks.find((c: { name: string }) => c.name === "hook-wiring").detail).toContain("gov rpc down");
});

test("sepolia: an RPC failure fails every check without throwing", () => {
  mockSepolia(new Error("rpc down"), new Error("rpc down"), new Error("rpc down"));
  const { out } = run(parse(sepoliaJson));
  expect(out.ok).toBe(false);
  expect(out.checks.every((c: { status: string }) => c.status === "fail")).toBe(true);
  expect(out.checks[0].detail).toContain("rpc down");
});

// ---------------- Mainnet monitor profile ----------------

type Prices = Record<string, Record<string, number>>; // chain id -> pair -> price
const DEFAULT: Record<string, number> = { "USDC/USD": 1.0, "ETH/USD": 3000, "MATIC/USD": 0.25, "POL/USD": 0.25, "AVAX/USD": 30 };

function mockMainnets(over: Prices = {}) {
  const m = parse(simulationJson).monitor!;
  for (const chain of m.chains) {
    const byAddr = new Map<string, number>();
    for (const f of chain.feeds) byAddr.set(f.address.toLowerCase(), over[chain.id]?.[f.pair] ?? DEFAULT[f.pair] ?? 1);
    EvmMock.testInstance(selectorOf(chain.chainName)).callContract = (req) => {
      const { args } = decodeFunctionData({ abi: multicall3Abi, data: bytesToHex(req.call!.data) });
      const results = args[0].map((c): CallResult => {
        const target = c.target.toLowerCase();
        const fn = c.callData.slice(0, 10);
        if (fn === "0x313ce567") return { success: true, returnData: encodeFunctionResult({ abi: aggregatorV3Abi, functionName: "decimals", result: 8 }) };
        if (fn === "0xfeaf968c") {
          const isSeq = target === chain.sequencerUptimeFeed?.toLowerCase();
          const answer = isSeq ? 0n : BigInt(Math.round(byAddr.get(target)! * 1e8));
          const startedAt = BigInt(FIXTURE_NOW - (isSeq ? 100_000 : 30));
          return { success: true, returnData: encodeFunctionResult({ abi: aggregatorV3Abi, functionName: "latestRoundData", result: [1n, answer, startedAt, BigInt(FIXTURE_NOW - 30), 1n] }) };
        }
        // Aave getReserveData: 5% APY-ish liquidity rate.
        return {
          success: true,
          returnData: encodeFunctionResult({ abi: aaveDataProviderAbi, functionName: "getReserveData", result: [0n, 0n, 0n, 0n, 0n, RAY / 20n, 0n, 0n, 0n, RAY, RAY, FIXTURE_NOW] }),
        };
      });
      return { data: b64(encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: results })) };
    };
  }
}

test("monitor: six healthy chains pass every check including both cross-chain spreads", () => {
  mockMainnets();
  const sent = mockRelay(() => 200);
  const { out } = run(parse(simulationJson));
  expect(out.ok).toBe(true);
  expect(out.chains).toHaveLength(6);
  const cross = out.checks.filter((c: { name: string }) => c.name.startsWith("cross:"));
  expect(cross.map((c: { name: string; status: string }) => `${c.name}=${c.status}`)).toEqual(["cross:usdc-usd:spread=pass", "cross:eth-usd:spread=pass"]);
  expect(out.alertDelivery.status).toBe("disabled");
  expect(sent).toHaveLength(0);
});

test("monitor: USDC diverging between chains (each still in band) goes critical and alerts", () => {
  mockMainnets({ arbitrum: { "USDC/USD": 1.015 }, polygon: { "USDC/USD": 0.985 } });
  const sent = mockRelay(() => 200);
  const { out } = run(enabled(simulationJson));
  expect(out.severity).toBe("critical");
  expect(out.failedChecks).toEqual(["cross:usdc-usd:spread"]);
  expect(sent).toHaveLength(1);
  expect((sent[0]!.body as { profile: string }).profile).toBe("monitor");
  expect(out.alertDelivery.status).toBe("sent");
});

test("monitor: a warning does not alert when minSeverity is critical", () => {
  mockMainnets({ base: { "ETH/USD": 3100 } }); // ~330 bps ETH spread: warning only
  const sent = mockRelay(() => 200);
  const { out } = run(enabled(simulationJson, "critical"));
  expect(out.severity).toBe("warning");
  expect(out.failedChecks).toEqual(["cross:eth-usd:spread"]);
  expect(out.alertDelivery.status).toBe("below-threshold");
  expect(sent).toHaveLength(0);
});
