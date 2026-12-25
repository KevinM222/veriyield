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
import { getNetwork, solanaAddressToBytes } from "@chainlink/cre-sdk";
import { EvmMock, HttpActionsMock, newTestRuntime, SolanaMock, test } from "@chainlink/cre-sdk/test";
import { bytesToHex, decodeFunctionData, encodeFunctionResult, parseAbi, type Hex } from "viem";
import { configSchema, type Config } from "./config";
import simulationJson from "./config.simulation.json";
import sepoliaJson from "./config.sepolia.json";
import sepoliaV2Json from "./config.sepolia-v2.json";
import solanaJson from "./config.solana.json";
import { EVM_REAL, NOW as SOLANA_NOW, REAL_DATA, ROUND_TS } from "./fixtures.solana";
import realSolana from "./fixtures/real-solana.json";
import { fakeChain, type FakeOptions } from "./fakeChain";
import { runProfile } from "./live";
import { liveV2State, withV2 } from "./fixtures.v2";
import { aggregate3Reply, FIXTURE_NOW, flowResults, govResults, liveResults } from "./fixtures.sepolia";
import { onCronTrigger } from "./main";
import { aaveDataProviderAbi, aggregatorV3Abi, multicall3Abi, type CallResult } from "./multicall";
import { RAY } from "./report";
import { strategyAbi } from "./sepolia";

const parse = (j: unknown) => configSchema.parse(JSON.parse(JSON.stringify(j)));
/** The 9 Dec fixture vault is open. The committed config expects the current vault to be shut. */
const parseOpenV2 = () => {
  const cfg = parse(sepoliaV2Json);
  cfg.sepoliaV2 = { ...cfg.sepoliaV2!, expectShutdown: false };
  return cfg;
};
const b64 = (hex: Hex) => Buffer.from(hex.slice(2), "hex").toString("base64");
const selectorOf = (name: string) => getNetwork({ chainFamily: "evm", chainSelectorName: name })!.chainSelector.selector;
const RELAY = "https://relay.example.org/veriyield";

type Sent = { url: string; method: string; headers: Record<string, string[]>; body: unknown; store: boolean | undefined };

function run(config: Config, nowSeconds = FIXTURE_NOW) {
  const runtime = newTestRuntime<Config>(null, { timeProvider: () => nowSeconds * 1000 }, config);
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

// ---------------- Solana profile ----------------

const solSelector = () => getNetwork({ chainFamily: "solana", chainSelectorName: "solana-mainnet" })!.chainSelector.selector;
type SolReq = { accounts: Uint8Array[]; opts?: { encoding: unknown; commitment: unknown } };
const solanaHealthy = () => ({
  value: [{ account: { lamports: realSolana.solana.lamports, owner: realSolana.solana.owner ? b58ToB64(realSolana.solana.owner) : "", data: { encoding: "ENCODING_TYPE_BASE64", raw: Buffer.from(REAL_DATA).toString("base64") }, executable: false } }],
});
/** base58 -> base64 through the SDK's own helper, the same conversion the handler uses. */
function b58ToB64(a: string) {
  return Buffer.from(solanaAddressToBytes(a)).toString("base64");
}

/** Mocks one Solana read and one Ethereum cross-check read; returns call recorders. */
function mockSolana(opts: { reply?: () => unknown; evmAnswer?: bigint; evmUpdatedAt?: bigint; evmError?: Error } = {}) {
  const cfg = parse(solanaJson).solana!;
  const solCalls: SolReq[] = [];
  SolanaMock.testInstance(solSelector()).getMultipleAccountsWithOpts = ((req: SolReq) => {
    solCalls.push(req);
    if (opts.reply) return opts.reply() as never;
    return solanaHealthy() as never;
  }) as never;
  const evmTargets: string[] = [];
  EvmMock.testInstance(selectorOf(cfg.crossChecks![0]!.chainName)).callContract = (req) => {
    if (opts.evmError) throw opts.evmError;
    evmTargets.push(bytesToHex(req.call!.to).toLowerCase());
    const { args } = decodeFunctionData({ abi: multicall3Abi, data: bytesToHex(req.call!.data) });
    const results = args[0].map((c): CallResult =>
      c.callData.slice(0, 10) === "0x313ce567"
        ? { success: true, returnData: encodeFunctionResult({ abi: aggregatorV3Abi, functionName: "decimals", result: 8 }) }
        : {
            success: true,
            returnData: encodeFunctionResult({
              abi: aggregatorV3Abi,
              functionName: "latestRoundData",
              result: [1n, opts.evmAnswer ?? EVM_REAL.answer!, 0n, opts.evmUpdatedAt ?? EVM_REAL.updatedAt!, 1n] as never,
            }),
          },
    );
    return { data: b64(encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: results })) };
  };
  return { solCalls, evmTargets, cfg };
}
const solRun = (j: unknown = solanaJson) => run(parse(j), SOLANA_NOW);

test("solana: live SOL/USD bytes pass 5/5 with one Solana read and one Ethereum read, alerting (off) sends nothing", () => {
  const m = mockSolana();
  const sent = mockRelay(() => 200);
  const { out, logs } = solRun();
  expect(out.summary).toBe("PASS: 5/5 checks passed");
  expect(out.feeds[0]).toMatchObject({ id: "sol-usd", ok: true, price: 67.36730948, ageSeconds: SOLANA_NOW - ROUND_TS });
  expect(m.solCalls).toHaveLength(1);
  expect(m.evmTargets).toEqual([m.cfg.crossChecks![0]!.multicall3.toLowerCase()]);
  expect(out.alertDelivery).toEqual({ status: "disabled", detail: "alerting is disabled in config" });
  expect(sent).toHaveLength(0);
  expect(logs.some((l) => l.includes("PASS: 5/5"))).toBe(true);
});

test("solana: the request names the Transmissions account (base64 of its 32 bytes) and finalized commitment", () => {
  const m = mockSolana();
  solRun();
  const req = m.solCalls[0]!;
  expect(req.accounts).toHaveLength(1);
  expect(Buffer.from(req.accounts[0]!).toString("base64")).toBe(b58ToB64("CH31Xns5z3M1cTAbKW34jcxPPciazARpijcHj9rxtemt"));
  expect(String(req.opts?.commitment)).toMatch(/FINALIZED|1/);
  expect(String(req.opts?.encoding)).toMatch(/BASE64|2/);
});

test("solana: commitment confirmed is honored", () => {
  const m = mockSolana();
  const j = JSON.parse(JSON.stringify(solanaJson));
  j.solana.commitment = "confirmed";
  solRun(j);
  expect(String(m.solCalls[0]!.opts?.commitment)).toMatch(/CONFIRMED|2/);
});

test("solana: a Solana RPC failure fails every check without throwing", () => {
  mockSolana({ reply: () => { throw new Error("solana rpc down"); } });
  const { out } = solRun();
  expect(out.ok).toBe(false);
  expect(out.failedChecks).toHaveLength(5);
  expect(out.checks[0].detail).toContain("solana rpc down");
});

test("solana: a wrong account owner is critical and, with alerting on, posts one alert", () => {
  const wrong = solanaHealthy();
  wrong.value[0]!.account.owner = b58ToB64("cjg3oHmg9uuPsP8D6g29NWvhySJkdYdAo9D25PRbKXJ");
  mockSolana({ reply: () => wrong });
  const sent = mockRelay(() => 202);
  const { out } = solRun(enabled(solanaJson));
  expect(out.severity).toBe("critical");
  expect(out.failedChecks).toContain("solana:sol-usd:account");
  expect(sent).toHaveLength(1);
  expect(sent[0]!.body).toMatchObject({ schema: "veriyield.cre.alert/v1", profile: "solana", severity: "critical" });
});

test("solana: a missing account fails closed", () => {
  mockSolana({ reply: () => ({ value: [{}] }) });
  const { out } = solRun();
  expect(out.checks[0].detail).toContain("account missing or empty");
});

test("solana: a stale Solana round (older than heartbeat + margin) warns only on freshness", () => {
  mockSolana();
  const { out } = run(parse(solanaJson), ROUND_TS + 301);
  expect(out.failedChecks).toEqual(["solana:sol-usd:freshness"]);
  expect(out.severity).toBe("warning");
});

test("solana: Solana vs Ethereum divergence of 4% warns, 13% is critical", () => {
  mockSolana({ evmAnswer: BigInt(Math.round(67.3673 * 1.04 * 1e8)), evmUpdatedAt: BigInt(SOLANA_NOW - 100) });
  let r = solRun();
  expect(r.out.failedChecks).toEqual(["cross:sol-usd:solana-vs-ethereum-mainnet"]);
  expect(r.out.severity).toBe("warning");
  mockSolana({ evmAnswer: BigInt(Math.round(67.3673 * 1.13 * 1e8)), evmUpdatedAt: BigInt(SOLANA_NOW - 100) });
  r = solRun();
  expect(r.out.severity).toBe("critical");
});

test("solana: if the Ethereum read fails only the cross-check fails", () => {
  mockSolana({ evmError: new Error("eth rpc down") });
  const { out } = solRun();
  expect(out.failedChecks).toEqual(["cross:sol-usd:solana-vs-ethereum-mainnet"]);
  expect(out.checks[4].detail).toContain("eth rpc down");
});

test("solana: a chainSelector that does not match the chain name is refused", () => {
  mockSolana();
  const j = JSON.parse(JSON.stringify(solanaJson));
  j.solana.chainSelector = "16423721717087811551"; // devnet's selector
  const { out } = solRun(j);
  expect(out.checks[0].detail).toContain("does not match solana-mainnet");
  expect(out.ok).toBe(false);
});

// ---------------- Parity: CRE handler vs the live harness (monitor:live) ----------------
// The same fake chain feeds both paths. Identical reports prove the harness runs the same check code and the
// same read plan as the CRE workflow, so `monitor:live` results can stand in for a CRE run.

function wireFake(o: FakeOptions) {
  const f = fakeChain(o);
  const names = new Set<string>([
    ...parse(simulationJson).monitor!.chains.map((c) => c.chainName),
    parse(sepoliaJson).sepolia!.chainName,
    ...(parse(solanaJson).solana!.crossChecks ?? []).map((c) => c.chainName),
  ]);
  for (const name of names) {
    EvmMock.testInstance(selectorOf(name)).callContract = (req) => {
      const b = req.blockNumber as unknown as { absVal: Uint8Array; sign: bigint };
      const block = Number(b.sign) < 0 && b.absVal[0] === 2 ? "latest" : "finalized";
      return { data: b64(f.evm(name, bytesToHex(req.call!.to), bytesToHex(req.call!.data), block)) };
    };
  }
  SolanaMock.testInstance(solSelector()).getMultipleAccountsWithOpts = (() => {
    const a = f.solana()[0]!;
    return { value: [{ account: { lamports: String(a.lamports), owner: Buffer.from(a.owner).toString("base64"), data: { encoding: "ENCODING_TYPE_BASE64", raw: Buffer.from(a.data).toString("base64") }, executable: false } }] } as never;
  }) as never;
  return f;
}

const parityCases: [string, "monitor" | "sepolia" | "sepoliaV2" | "solana", unknown, Partial<FakeOptions>][] = [
  ["mainnet healthy", "monitor", simulationJson, {}],
  ["mainnet USDC off-peg on Base (critical)", "monitor", simulationJson, { prices: { base: { "USDC/USD": 0.9 } } }],
  ["mainnet one chain down", "monitor", simulationJson, { down: { "polygon-mainnet": "rpc down" } }],
  ["sepolia healthy", "sepolia", sepoliaJson, {}],
  ["sepolia RPC down", "sepolia", sepoliaJson, { down: { "ethereum-testnet-sepolia-base-1": "sepolia rpc down" } }],
  ["sepolia v2 healthy", "sepoliaV2", sepoliaV2Json, {}],
  ["sepolia v2 stale feed past the hook cutoff (critical)", "sepoliaV2", sepoliaV2Json, { v2: withV2({ feed: { ageSeconds: 90_001 } }, liveV2State(FIXTURE_NOW)) }],
  ["sepolia v2 timelock delays raised to 48h and 72h", "sepoliaV2", sepoliaV2Json, { v2: withV2({ timelocks: { tl48: { minDelay: 172_800n }, tl72: { minDelay: 259_200n } } }, liveV2State(FIXTURE_NOW)) }],
  ["sepolia v2 RPC down", "sepoliaV2", sepoliaV2Json, { down: { "ethereum-testnet-sepolia-base-1": "sepolia rpc down" } }],
  ["sepolia v2 keeper: reportStrategy due at sentinel CRITICAL", "sepoliaV2", sepoliaV2Json, { v2: withV2({ feed: { answer: 97_500_000n }, vault: { totalAssets: 50_000_000_000n, totalSupply: 50_000_000_000n, idle: 12_000_000_000n, debt: 38_000_000_000n, cash: 12_000_000_000n }, strategy: { totalAssets: 38_001_000_000n, currentDebt: 38_000_000_000n, aTokenBalance: 38_001_000_000n, lastReportAgoSeconds: 50_000 }, reporter: { lastReportAgoSeconds: 50_000 } }, liveV2State(FIXTURE_NOW)) }],
  ["sepolia v2 keeper: tend ready but held at sentinel WARNING", "sepoliaV2", sepoliaV2Json, { v2: withV2({ feed: { answer: 98_900_000n }, strategy: { tendReady: true } }, liveV2State(FIXTURE_NOW)) }],
  ["solana healthy", "solana", solanaJson, {}],
  ["solana wrong owner (critical)", "solana", solanaJson, { solanaOwner: new Uint8Array(32) }],
  ["solana stale round", "solana", solanaJson, { solanaData: undefined }],
];

for (const [label, profile, cfgJson, over] of parityCases) {
  test(`parity: ${label}: CRE handler and monitor:live return identical reports`, async () => {
    const opts: FakeOptions = { now: FIXTURE_NOW, ...over };
    // "stale round": retime the Solana round far into the past relative to now
    if (label.includes("stale")) opts.solanaData = (await import("./fakeChain")).solanaDataAt(FIXTURE_NOW - 1000);
    const f = wireFake(opts);
    const cre = run(parse(cfgJson), FIXTURE_NOW).out;
    const callsAfterCre = f.seen.length;
    const live = await runProfile(profile, parse(cfgJson), f.transport, { now: () => FIXTURE_NOW });
    expect(JSON.parse(JSON.stringify(live.report))).toEqual(cre);
    // same read plan: the harness made the same number of EVM reads as the handler did
    expect(f.seen.length - callsAfterCre).toBe(callsAfterCre);
    const sig = (xs: typeof f.seen) => xs.map((x) => `${x.chain}|${x.to}|${x.block}|${x.subcalls}`).sort();
    expect(sig(f.seen.slice(callsAfterCre))).toEqual(sig(f.seen.slice(0, callsAfterCre)));
  });
}

// ---------------- Sepolia v2 profile ----------------

test("sepolia v2: live state passes 31/31 (+2 informational) with one check read plus one keeper read at the latest block, alerting off", () => {
  const cfg = parse(sepoliaV2Json).sepoliaV2!;
  const f = wireFake({ now: FIXTURE_NOW });
  const sent = mockRelay(() => 200);
  const { out, logs } = run(parseOpenV2(), FIXTURE_NOW);
  expect(out.summary).toBe("PASS: 31/31 checks passed (+2 informational: v2-timelock-min-delay, v2-temp-signers)");
  expect(out.severity).toBe("ok");
  expect(out.checks).toHaveLength(34);
  expect(out.facts.feed).toMatchObject({ hookAccepts: true, cutoffSeconds: 90_000 });
  expect(out.facts.timelocks.tl48).toEqual({ minDelay: 60, floor: 60, expected: 172_800 });
  // one EVM read for the checks + one isolated Agent 2 keeper read (2 of CRE's 15 per run)
  expect(f.seen).toHaveLength(3);
  expect(f.seen[0]).toMatchObject({ chain: cfg.chainName, block: "latest", to: cfg.multicall3.toLowerCase() });
  expect(f.seen[1]).toMatchObject({ chain: cfg.chainName, block: "latest", to: cfg.multicall3.toLowerCase(), subcalls: 16 });
  // keeper: nothing due on the live 9 Dec state; nothing signed or sent
  expect(out.keeper).toMatchObject({ schema: "veriyield.keeper/v1", due: [], broadcast: false, requiresSignature: true });
  expect(out.keeper.skipped.map((k: { action: string; code: string }) => k.action + ":" + k.code)).toEqual(["reportStrategy:NOTHING_TO_BOOK", "reportVaultIdle:NOTHING_TO_BOOK", "tend:TEND_UNSUPPORTED"]);
  expect(logs.some((l) => l.includes("keeper v2: nothing due"))).toBe(true);
  expect(out.rebalancerExecute).toMatchObject({ schema: "veriyield.rebalancer-execute/v1", sent: false, broadcast: false, mode: "simulation", executeEnabled: false, deployed: false });
  expect(logs.some((l) => l.includes("3b ") && l.includes("sent false"))).toBe(true);
  expect(out.alertDelivery).toEqual({ status: "disabled", detail: "alerting is disabled in config" });
  expect(sent).toHaveLength(0);
  expect(logs.some((l) => l.includes("PASS: 31/31"))).toBe(true);
});

test("sepolia v2: Agent 2 keeper in the CRE handler proposes an unsigned reportStrategy when the pace elapsed, even at sentinel CRITICAL", () => {
  const U = 1_000_000n;
  const due = withV2(
    {
      feed: { answer: 97_500_000n },
      vault: { totalAssets: 50_000n * U, totalSupply: 50_000n * U, idle: 12_000n * U, debt: 38_000n * U, cash: 12_000n * U },
      strategy: { totalAssets: 38_001n * U, currentDebt: 38_000n * U, aTokenBalance: 38_001n * U, lastReportAgoSeconds: 50_000 },
      reporter: { lastReportAgoSeconds: 50_000 },
    },
    liveV2State(FIXTURE_NOW),
  );
  wireFake({ now: FIXTURE_NOW, v2: due });
  const { out, logs } = run(parseOpenV2(), FIXTURE_NOW);
  expect(out.sentinel.tier).toBe("CRITICAL");
  expect(out.keeper.due).toHaveLength(1);
  expect(out.keeper.due[0]).toMatchObject({ action: "reportStrategy", code: "PACE_ELAPSED", preflight: "ok", accountingOnly: true, calldata: "0xd9aba111000000000000000000000000f601913951b09889067badc2ebd582ec9366db46" });
  expect(out.keeper.due[0].tx).toMatchObject({ chainId: 84532, to: "0x0d0eed81ade020a29eb483d660d73162f5ba550f", broadcast: false, requiresSignature: true, from: null });
  expect(logs.some((l) => l.includes("due reportStrategy") && l.includes("broadcast false"))).toBe(true);
});

test("sepolia v2: a stale feed POSTs one critical alert (alerting enabled); informational findings alone never do", () => {
  wireFake({ now: FIXTURE_NOW, v2: withV2({ feed: { ageSeconds: 90_001 } }, liveV2State(FIXTURE_NOW)) });
  const sent = mockRelay(() => 202);
  const staleCfg = enabled(sepoliaV2Json);
  staleCfg.sepoliaV2 = { ...staleCfg.sepoliaV2!, expectShutdown: false };
  const { out } = run(staleCfg, FIXTURE_NOW);
  expect(out.severity).toBe("critical");
  expect(out.failedChecks).toEqual(expect.arrayContaining(["v2-hook-price-ok"]));
  expect(sent).toHaveLength(1);
  expect(sent[0]!.body).toMatchObject({ schema: "veriyield.cre.alert/v1", profile: "sepoliaV2", severity: "critical" });

  wireFake({ now: FIXTURE_NOW });
  const none = mockRelay(() => 202);
  const healthyCfg = enabled(sepoliaV2Json, "warning");
  healthyCfg.sepoliaV2 = { ...healthyCfg.sepoliaV2!, expectShutdown: false };
  const healthy = run(healthyCfg, FIXTURE_NOW);
  expect(healthy.out.severity).toBe("ok");
  expect(none).toHaveLength(0);
});
