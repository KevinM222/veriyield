import { readFileSync as nodeRead } from "node:fs";
import {
  type Hex, decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, getAddress, parseAbi, size, stringToHex, zeroHash,
} from "viem";
import { describe, expect, it } from "vitest";
import { configSchema } from "./config";
import sepoliaJson from "./config.sepolia.json";
import sepoliaV2Json from "./config.sepolia-v2.json";
import { aggregate3Reply } from "./fixtures.sepolia";
import {
  ACTION_POKE, CALL_FAILED_RETRY, CRE_KEEPER_GAS_LIMIT, CRE_KEEPER_GAS_LIMIT_RANGE, CRE_KEEPER_REPORT_EXPIRY_SECONDS,
  KEEPER_POKE_PAYLOAD, KEEPER_REPORT_BYTES, POKE_DUE_MAPPING, REJECT_SELECTORS, STALE_NONCE_NOTE, V1_TESTNET_KEEPER,
  UNSET_ADAPTER_EVENTS_NOTE, agent2ReportView, buildCreKeeperPoke, classifyKeeperLogs, classifyNonce, decodeKeeperPokeReport,
  encodeKeeperPokeReport, pokeDue, selectKeeperNonce,
} from "./creKeeperReport";
import { BASE_SEPOLIA_CHAIN_SELECTOR, PAYLOAD_BYTES, encodeCreReport, encodeSetTargetDebtPayload } from "./creReport";
import { FIXTURE_STRATEGY } from "./creReportVectors";
import {
  CRE_KEEPER_SCENARIOS, FIXTURE_ADAPTER, FIXTURE_NOW, parseCreKeeperArgs, parseSuppliedLogs, runCreKeeperCli,
} from "./creKeeperCli";
import { type KeeperSnapshot, evaluateKeeper } from "./keeper";
import { bytes32Text, creKeeperCallCount, creKeeperCalls, creKeeperReadAbi, decodeCreKeeperRead } from "./creKeeperRead";
import type { Transport } from "./live";
import { type CallResult, multicall3Abi } from "./multicall";

const readFileSync = nodeRead as unknown as (p: string, enc: string) => string;
const text = (rel: string) => readFileSync(new URL(rel, import.meta.url).pathname, "utf8");
const adapterSol = text("../../contracts/src/VeriYieldCreKeeperAdapter.sol");
const keeperSol = text("../../contracts/src/testnet/TestnetKeeper.sol");
const deploySol = text("../../contracts/script/DeployCreKeeperAdapter.s.sol");
const adapterDoc = text("../../docs/CRE_KEEPER_ADAPTER.md");
const vector = JSON.parse(text("../../contracts/test/fixtures/cre-keeper-poke-vector.json")) as {
  action: number; nonce: string; expiry: string; chainSelector: string; receiver: string; keeper: string;
  payload: Hex; payloadBytes: number; reportBytes: number; gasLimit: number; report: Hex;
};

const U64 = (1n << 64n) - 1n;
const policy = configSchema.parse(sepoliaV2Json).sepoliaV2!.keeper!;
const enc = (o: Partial<Parameters<typeof encodeKeeperPokeReport>[0]> = {}) =>
  encodeKeeperPokeReport({
    nonce: BigInt(vector.nonce), expiry: BigInt(vector.expiry), chainSelector: BigInt(vector.chainSelector), receiver: vector.receiver, ...o,
  });

describe("action-4 poke encoder: drift against the adapter", () => {
  it("action 4, empty payload, 224-byte body, Base Sepolia selector, gas 950000, v1 keeper", () => {
    expect(adapterSol).toContain("uint8 public constant ACTION_POKE = 4;");
    expect(adapterSol).toContain("if (payload.length != 0) revert BadPayload();");
    expect(adapterSol).toContain("abi.decode(report, (uint8, uint64, uint64, uint64, address, bytes))");
    expect(adapterSol).toContain("uint64 public constant DEFAULT_MAX_NONCE_GAP = 1000;");
    expect(ACTION_POKE).toBe(4);
    expect(KEEPER_POKE_PAYLOAD).toBe("0x");
    expect(KEEPER_REPORT_BYTES).toBe(224);
    expect(BASE_SEPOLIA_CHAIN_SELECTOR).toBe(10344971235874465080n);
    expect(adapterDoc).toContain("950,000");
    expect(CRE_KEEPER_GAS_LIMIT).toBe(950_000);
    expect(CRE_KEEPER_GAS_LIMIT).toBeGreaterThanOrEqual(CRE_KEEPER_GAS_LIMIT_RANGE.min);
    expect(CRE_KEEPER_GAS_LIMIT).toBeLessThanOrEqual(CRE_KEEPER_GAS_LIMIT_RANGE.max);
    expect(deploySol).toContain("address public constant KEEPER = " + V1_TESTNET_KEEPER + ";");
    expect(V1_TESTNET_KEEPER).toBe(getAddress(vector.keeper));
    expect(keeperSol).toContain("function preview() external view returns (Preview memory)");
    expect(keeperSol).toContain("function poke() external returns (bool reported, bool allocated)");
    const reb = configSchema.parse(sepoliaV2Json).sepoliaV2!.rebalancer!;
    expect(CRE_KEEPER_REPORT_EXPIRY_SECONDS).toBe(reb.reportExpirySeconds);
  });
  it("encodeCreReport still rejects action 4; actions 1-3 keep their payload lengths", () => {
    expect(PAYLOAD_BYTES).toEqual({ 1: 224, 2: 160, 3: 96 });
    expect(4 in PAYLOAD_BYTES).toBe(false);
    expect(() => encodeCreReport({
      action: 4 as never, nonce: 1n, expiry: 1n, chainSelector: BASE_SEPOLIA_CHAIN_SELECTOR, receiver: FIXTURE_ADAPTER,
      payload: "0x",
    })).toThrow(/unknown action/);
    const debt = encodeSetTargetDebtPayload({ strategy: FIXTURE_STRATEGY, targetDebt: 1n, maxLossBps: 0n });
    expect(size(encodeCreReport({ action: 3, nonce: 1n, expiry: 1_900_000_000n, chainSelector: BASE_SEPOLIA_CHAIN_SELECTOR, receiver: FIXTURE_ADAPTER, payload: debt }))).toBe(320);
  });
});

describe("action-4 poke encoder: cast vector and an independent viem encoding", () => {
  const independent = () => encodeAbiParameters(
    [
      { type: "uint8", name: "action" }, { type: "uint64", name: "nonce" }, { type: "uint64", name: "expiry" },
      { type: "uint64", name: "chainSelector" }, { type: "address", name: "receiver" }, { type: "bytes", name: "payload" },
    ],
    [4, 7n, 1_900_000_000n, 10344971235874465080n, getAddress(vector.receiver), "0x"],
  );

  it("the encoder, viem, and the checked-in cast vector are the same 224 bytes", () => {
    const report = enc();
    expect(report).toBe(independent());
    expect(report).toBe(vector.report);
    expect(size(report)).toBe(224);
    expect(vector.reportBytes).toBe(224);
    expect(vector.payloadBytes).toBe(0);
    expect(vector.gasLimit).toBe(950_000);
    expect(vector.action).toBe(4);
    const decoded = decodeKeeperPokeReport(report);
    expect(decoded.action).toBe(4);
    expect(decoded.nonce).toBe(7n);
    expect(decoded.expiry).toBe(1_900_000_000n);
    expect(decoded.chainSelector).toBe(BASE_SEPOLIA_CHAIN_SELECTOR);
    expect(decoded.receiver.toLowerCase()).toBe(vector.receiver.toLowerCase());
    expect(decoded.payload).toBe("0x");
    expect(report.toLowerCase().includes(vector.keeper.slice(2).toLowerCase())).toBe(false);
    expect(report.toLowerCase().includes(vector.receiver.slice(2).toLowerCase())).toBe(true);
  });
  it("refuses a zero nonce, a timestamp nonce, a zero expiry, a zero selector, and a zero receiver", () => {
    expect(() => enc({ nonce: 0n })).toThrow(/nonce must be >= 1/);
    expect(() => enc({ nonce: 1_765_000_000n })).toThrow(/timestamp/);
    expect(() => enc({ nonce: U64 + 1n })).toThrow(/out of range/);
    expect(() => enc({ expiry: 0n })).toThrow(/expiry/);
    expect(() => enc({ chainSelector: 0n })).toThrow(/chainSelector/);
    expect(() => enc({ receiver: "0x0000000000000000000000000000000000000000" })).toThrow(/zero address/);
  });
});

describe("nonce selection", () => {
  const gap = 1000n;
  it("next nonce is max(lastNonce, highestSeenNonce) + 1, starting at 1, inside the default gap", () => {
    expect(selectKeeperNonce({ lastNonce: 0n, highestSeenNonce: 0n, maxNonceGap: gap })).toEqual({ ok: true, nonce: 1n, anchor: 0n });
    expect(selectKeeperNonce({ lastNonce: 4n, highestSeenNonce: 6n, maxNonceGap: gap })).toEqual({ ok: true, nonce: 7n, anchor: 6n });
    expect(selectKeeperNonce({ lastNonce: 9n, highestSeenNonce: 3n, maxNonceGap: gap })).toEqual({ ok: true, nonce: 10n, anchor: 9n });
  });
  it("a jump past the anchor plus the gap is NonceGap; a nonce at or below lastNonce is StaleNonce", () => {
    expect(classifyNonce(1000n, { lastNonce: 0n, highestSeenNonce: 0n, maxNonceGap: gap })).toBe("ok");
    expect(classifyNonce(1001n, { lastNonce: 0n, highestSeenNonce: 0n, maxNonceGap: gap })).toBe("NonceGap");
    expect(classifyNonce(5n, { lastNonce: 5n, highestSeenNonce: 5n, maxNonceGap: gap })).toBe("StaleNonce");
    expect(selectKeeperNonce({ lastNonce: 0n, highestSeenNonce: 0n, maxNonceGap: 0n }).ok).toBe(false);
  });
  it("after CallFailed, the failed nonce may be retried and the selected nonce is still the next counter", () => {
    const window = { lastNonce: 4n, highestSeenNonce: 5n, maxNonceGap: gap };
    expect(classifyNonce(5n, window)).toBe("ok");
    expect(selectKeeperNonce(window)).toMatchObject({ ok: true, nonce: 6n });
  });
});

describe("due decision", () => {
  const view = (p: Parameters<typeof pokeDue>[0]) => pokeDue(p);
  it("the poke is due when canReport or canAllocate is true", () => {
    expect(view({ canReport: true, canAllocate: false, currentDebt: 1n, targetDebt: 1n, reportSkip: "", allocateSkip: "IDLE_FLOOR" })).toEqual({ due: true, reasons: ["CAN_REPORT"] });
    expect(view({ canReport: false, canAllocate: true, currentDebt: 1n, targetDebt: 2n, reportSkip: "TOO_SOON", allocateSkip: "" })).toEqual({ due: true, reasons: ["CAN_ALLOCATE"] });
    expect(view({ canReport: true, canAllocate: true, currentDebt: 1n, targetDebt: 2n, reportSkip: "", allocateSkip: "" }).reasons).toEqual(["CAN_REPORT", "CAN_ALLOCATE"]);
    expect(view({ canReport: false, canAllocate: false, currentDebt: 1n, targetDebt: 1n, reportSkip: "TOO_SOON", allocateSkip: "IDLE_FLOOR" }).due).toBe(false);
    expect(view(null)).toEqual({ due: false, reasons: [] });
    expect(POKE_DUE_MAPPING).toContain("canReport");
    expect(POKE_DUE_MAPPING).toContain("canAllocate");
  });
  it("maps Agent 2 reportStrategy onto canReport, and allocation only onto preview.canAllocate", () => {
    const dueReport = evaluateKeeper(snap({ lastReport: BigInt(FIXTURE_NOW) - 50_000n, currentDebt: 4_000_066n, estimatedAssets: 4_000_066n }), policy);
    expect(agent2ReportView(dueReport.due)).toEqual({ reportStrategyDue: true, reportStrategyCode: "PACE_ELAPSED", allocates: false });
    expect(dueReport.due.some((d) => d.action === "reportStrategy")).toBe(true);
    const nothing = evaluateKeeper(snap({ lastReport: BigInt(FIXTURE_NOW) - 50_000n, currentDebt: 0n, estimatedAssets: 0n }), policy);
    expect(agent2ReportView(nothing.due).reportStrategyDue).toBe(false);
    expect(nothing.skipped.find((s) => s.action === "reportStrategy")?.code).toBe("NOTHING_TO_BOOK");
    const poke = buildCreKeeperPoke({
      readAt: FIXTURE_NOW, keeper: V1_TESTNET_KEEPER, adapter: FIXTURE_ADAPTER,
      preview: { canReport: true, canAllocate: true, currentDebt: 0n, targetDebt: 1n, reportSkip: "", allocateSkip: "" },
      adapterState: { lastNonce: 0n, highestSeenNonce: 0n, maxNonceGap: 1000n, paused: false, chainSelector: BASE_SEPOLIA_CHAIN_SELECTOR, keeper: V1_TESTNET_KEEPER },
      agent2: agent2ReportView(nothing.due),
    });
    expect(poke.due).toBe(true);
    expect(poke.dueReasons).toEqual(["CAN_REPORT", "CAN_ALLOCATE"]);
    expect(poke.agent2).toEqual({ reportStrategyDue: false, reportStrategyCode: null, allocates: false });
    expect(poke.transmit).toBe(true);
  });
});

describe("unset adapter, pause, and chain", () => {
  const base = {
    readAt: FIXTURE_NOW, keeper: V1_TESTNET_KEEPER,
    preview: { canReport: true, canAllocate: false, currentDebt: 4_000_066n, targetDebt: 4_000_066n, reportSkip: "", allocateSkip: "IDLE_FLOOR" },
    adapterState: { lastNonce: 4n, highestSeenNonce: 6n, maxNonceGap: 1000n, paused: false, chainSelector: BASE_SEPOLIA_CHAIN_SELECTOR, keeper: V1_TESTNET_KEEPER },
  };
  it("an unset adapter is a labeled preview and does not invent a receiver", () => {
    const d = buildCreKeeperPoke({ ...base, adapter: null, adapterState: null });
    expect(d.mode).toBe("preview");
    expect(d.previewLabel).toMatch(/not deployed/);
    expect(d.receiver).toBeNull();
    expect(d.report).toBeNull();
    expect(d.adapter).toBeNull();
    expect(d.nonceSource).toBe("preview");
    expect(d.nonce).toBe("1");
    expect(d.transmit).toBe(false);
    expect(d.sent).toBe(false);
    expect(d.broadcast).toBe(false);
    expect(d.metadataIncluded).toBe(false);
    expect(d.undeliverable.map((u) => u.code)).toEqual(["ADAPTER_NOT_CONFIGURED"]);
    expect(d.keeper.toLowerCase()).not.toBe(d.receiver);
  });
  it("a configured adapter encodes nonce 7 and expiry readAt + 900", () => {
    const d = buildCreKeeperPoke({ ...base, adapter: FIXTURE_ADAPTER });
    expect(d.mode).toBe("report");
    expect(d.receiver?.toLowerCase()).toBe(FIXTURE_ADAPTER.toLowerCase());
    expect(d.receiver?.toLowerCase()).not.toBe(V1_TESTNET_KEEPER.toLowerCase());
    expect(d.nonce).toBe("7");
    expect(d.nonceSource).toBe("adapter");
    expect(d.expiry).toBe(String(FIXTURE_NOW + 900));
    expect(d.reportBytes).toBe(224);
    expect(d.gasLimit).toBe(950_000);
    expect(d.deliverable).toBe(true);
    expect(d.transmit).toBe(true);
    expect(d.payload).toBe("0x");
    const decoded = decodeKeeperPokeReport(d.report!);
    expect([decoded.action, decoded.nonce, decoded.payload]).toEqual([4, 7n, "0x"]);
  });
  it("pause, the wrong chain, a keeper mismatch, and using the keeper as the receiver are not for transmission", () => {
    expect(buildCreKeeperPoke({ ...base, adapter: FIXTURE_ADAPTER, adapterState: { ...base.adapterState, paused: true } }).transmit).toBe(false);
    expect(buildCreKeeperPoke({ ...base, adapter: FIXTURE_ADAPTER, adapterState: { ...base.adapterState, paused: true } }).undeliverable.map((u) => u.code)).toContain("ADAPTER_PAUSED");
    const wrong = buildCreKeeperPoke({ ...base, adapter: FIXTURE_ADAPTER, adapterState: { ...base.adapterState, chainSelector: 1n } });
    expect(wrong.report).not.toBeNull();
    expect(wrong.undeliverable.map((u) => u.code)).toContain("ADAPTER_WRONG_CHAIN");
    expect(wrong.transmit).toBe(false);
    const mismatch = buildCreKeeperPoke({ ...base, adapter: FIXTURE_ADAPTER, adapterState: { ...base.adapterState, keeper: FIXTURE_ADAPTER } });
    expect(mismatch.undeliverable.map((u) => u.code)).toContain("ADAPTER_KEEPER_MISMATCH");
    const swapped = buildCreKeeperPoke({ ...base, adapter: V1_TESTNET_KEEPER });
    expect(swapped.report).toBeNull();
    expect(swapped.undeliverable.map((u) => u.code)).toEqual(["RECEIVER_IS_KEEPER"]);
  });
  it("an idle preview encodes the body and does not mark it for transmission", () => {
    const d = buildCreKeeperPoke({
      ...base, adapter: FIXTURE_ADAPTER,
      preview: { canReport: false, canAllocate: false, currentDebt: 1n, targetDebt: 1n, reportSkip: "TOO_SOON", allocateSkip: "IDLE_FLOOR" },
    });
    expect(d.due).toBe(false);
    expect(d.reportBytes).toBe(224);
    expect(d.deliverable).toBe(true);
    expect(d.transmit).toBe(false);
    expect(d.notDueReason).toContain("TOO_SOON");
  });
});

describe("event classification", () => {
  const workflowId = ("0x" + "ab".repeat(32)) as Hex;
  const rejectAbi = parseAbi(["event ReportRejected(bytes32 indexed workflowId, uint64 indexed nonce, uint8 action, bytes4 reason)"]);
  const pokeAbi = parseAbi(["event KeeperPoked(bytes32 indexed workflowId, uint64 indexed nonce, bool reported, bool allocated)"]);
  const asTopics = (topics: readonly (Hex | readonly Hex[] | null)[]): Hex[] => topics.filter((t): t is Hex => typeof t === "string");
  const rejected = (reason: Hex, nonce = 5n) => ({
    topics: asTopics(encodeEventTopics({ abi: rejectAbi, eventName: "ReportRejected", args: { workflowId, nonce } })),
    data: encodeAbiParameters([{ type: "uint8" }, { type: "bytes4" }], [4, reason]),
  });
  const poked = {
    topics: asTopics(encodeEventTopics({ abi: pokeAbi, eventName: "KeeperPoked", args: { workflowId, nonce: 5n } })),
    data: encodeAbiParameters([{ type: "bool" }, { type: "bool" }], [false, true]),
  };

  const from = (address: string, log: { topics: Hex[]; data: Hex }) => ({ address, ...log });

  it("names CallFailed and StaleNonce, and decodes KeeperPoked, only from the adapter address", () => {
    expect(REJECT_SELECTORS.CallFailed).toBe("0x3204506f");
    expect(REJECT_SELECTORS.StaleNonce).toBe("0xd8d01cf0");
    const callFailed = rejected(REJECT_SELECTORS.CallFailed);
    const stale = rejected(REJECT_SELECTORS.StaleNonce, 4n);
    const receiver = "0x00000000000000000000000000000000000C4E01";
    const out = classifyKeeperLogs([
      from(FIXTURE_ADAPTER, callFailed),
      from(FIXTURE_ADAPTER, stale),
      from(FIXTURE_ADAPTER, poked),
      from(FIXTURE_ADAPTER, { topics: [("0x" + "11".repeat(32)) as Hex], data: "0x" }),
      from(receiver, callFailed),
      { topics: callFailed.topics, data: callFailed.data },
    ], FIXTURE_ADAPTER);
    expect(out.scope).toBe("adapter");
    expect(out.unrecognized).toBe(3);
    expect(out.events.map((e) => e.event + (e.reasonName ? " " + e.reasonName : ""))).toEqual([
      "ReportRejected CallFailed", "ReportRejected StaleNonce", "KeeperPoked",
    ]);
    expect(out.events[0]!.note).toBe(CALL_FAILED_RETRY);
    expect(out.events[0]!.note).toMatch(/same nonce may be retried/);
    expect(out.events[1]!.note).toBe(STALE_NONCE_NOTE);
    expect(out.events[2]).toMatchObject({ reported: false, allocated: true, nonce: "5" });
    const withLogs = buildCreKeeperPoke({
      readAt: FIXTURE_NOW, keeper: V1_TESTNET_KEEPER, adapter: FIXTURE_ADAPTER, preview: null, adapterState: null,
      logs: [from(FIXTURE_ADAPTER, callFailed), from(receiver, callFailed)],
    });
    expect(withLogs.eventsNote).toBeNull();
    expect(withLogs.callFailedRetry).toBe(CALL_FAILED_RETRY);
    expect(withLogs.events).toHaveLength(1);
    expect(withLogs.unrecognizedLogs).toBe(1);
  });
  it("a preview with no adapter address does not classify a same-signature log", () => {
    const callFailed = rejected(REJECT_SELECTORS.CallFailed);
    const receiver = "0x00000000000000000000000000000000000C4E01";
    const bare = classifyKeeperLogs([from(receiver, callFailed), from(FIXTURE_ADAPTER, callFailed)], null);
    expect(bare).toEqual({ events: [], unrecognized: 2, scope: "unset" });
    const preview = buildCreKeeperPoke({
      readAt: FIXTURE_NOW, keeper: V1_TESTNET_KEEPER, adapter: null, adapterState: null,
      preview: { canReport: true, canAllocate: false, currentDebt: 1n, targetDebt: 1n, reportSkip: "", allocateSkip: "" },
      logs: [from(receiver, callFailed)],
    });
    expect(preview.mode).toBe("preview");
    expect(preview.events).toEqual([]);
    expect(preview.unrecognizedLogs).toBe(1);
    expect(preview.callFailedRetry).toBeNull();
    expect(preview.eventsNote).toBe(UNSET_ADAPTER_EVENTS_NOTE);
    expect(preview.eventsNote).toMatch(/VeriYieldCreReceiver/);
  });
  it("decodes a bytes32 skip word the way the keeper stores it", () => {
    expect(bytes32Text(stringToHex("TOO_SOON", { size: 32 }))).toBe("TOO_SOON");
    expect(bytes32Text(zeroHash)).toBe("");
    expect(bytes32Text(stringToHex("NOT_ALLOCATOR", { size: 32 }))).toBe("NOT_ALLOCATOR");
  });
});

describe("the read", () => {
  it("preview and adapter calls are one multicall, and an empty payload stays 224 bytes after a round trip", () => {
    const target = { chainName: "ethereum-testnet-sepolia-base-1", multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11", readBlock: "latest" as const, keeper: V1_TESTNET_KEEPER, adapter: FIXTURE_ADAPTER };
    expect(creKeeperCalls(target)).toHaveLength(9);
    expect(creKeeperCallCount(null)).toBe(3);
    const encResult = (abi: readonly unknown[], fn: string, result: unknown): CallResult => ({
      success: true, returnData: encodeFunctionResult({ abi, functionName: fn, result } as never),
    });
    const A = creKeeperReadAbi;
    const results: CallResult[] = [
      encResult(A.multicall, "getCurrentBlockTimestamp", FIXTURE_NOW),
      encResult(A.multicall, "getBlockNumber", 72_520_493n),
      encResult(A.keeper, "preview", [false, true, 4_000_066n, 6_500_082n, stringToHex("TOO_SOON", { size: 32 }), zeroHash]),
      encResult(A.adapter, "lastNonce", 4n),
      encResult(A.adapter, "highestSeenNonce", 6n),
      encResult(A.adapter, "maxNonceGap", 1000n),
      encResult(A.adapter, "paused", false),
      encResult(A.adapter, "CHAIN_SELECTOR", BASE_SEPOLIA_CHAIN_SELECTOR),
      encResult(A.adapter, "KEEPER", V1_TESTNET_KEEPER),
    ];
    const decoded = decodeCreKeeperRead(target, results, undefined, 0);
    expect(decoded.preview).toMatchObject({ canReport: false, canAllocate: true, reportSkip: "TOO_SOON", allocateSkip: "" });
    expect(decoded.adapterState).toMatchObject({ lastNonce: 4n, highestSeenNonce: 6n, paused: false });
    expect(decoded.readAt).toBe(FIXTURE_NOW);
    expect(decoded.blockNumber).toBe("72520493");
    const built = buildCreKeeperPoke({
      readAt: decoded.readAt, keeper: target.keeper, adapter: target.adapter, preview: decoded.preview, adapterState: decoded.adapterState,
    });
    expect(built.dueReasons).toEqual(["CAN_ALLOCATE"]);
    expect(built.transmit).toBe(true);
    expect(built.nonce).toBe("7");
  });
});

type Io = { out: string[]; err: string[]; files: Record<string, string> };
function deps(files: Record<string, string> = {}) {
  const io: Io = { out: [], err: [], files: { ...files } };
  return {
    io,
    d: {
      readText: (p: string) => {
        if (p in io.files) return io.files[p]!;
        return readFileSync(p, "utf8");
      },
      writeText: (p: string, t: string) => { io.files[p] = t; },
      out: (s: string) => io.out.push(s),
      err: (s: string) => io.err.push(s),
      now: () => FIXTURE_NOW * 1000,
    },
  };
}
const BASE = new URL(".", import.meta.url).pathname.replace(/\/$/, "");

describe("keeper:cre CLI", () => {
  it("refuses every signing / sending flag", async () => {
    for (const argv of [["--execute"], ["--broadcast=1"], ["--send"], ["--sign"], ["--private-key", "0xabc"], ["--help", "--broadcast"]]) {
      const { io, d } = deps();
      expect(await runCreKeeperCli(argv, d, BASE)).toBe(3);
      expect(io.err.join("")).toMatch(/dry-run only/);
    }
    expect(() => parseCreKeeperArgs(["--broadcast"])).toThrow(/dry-run only/);
    expect(() => parseCreKeeperArgs(["--mode", "fixture", "--adapter", FIXTURE_ADAPTER])).toThrow(/--adapter is for --mode live/);
    expect(() => parseCreKeeperArgs(["--rpc", "http://x"])).toThrow(/https/);
  });
  it("--help prints the refused flags", async () => {
    const { io, d } = deps();
    expect(await runCreKeeperCli(["--help"], d, BASE)).toBe(0);
    expect(io.out.join("")).toContain("Refused: --execute");
  });

  const expected: Record<string, { due: boolean; transmit: boolean; report: boolean; mode: "report" | "preview" }> = {
    "report-due": { due: true, transmit: true, report: true, mode: "report" },
    "allocate-due": { due: true, transmit: true, report: true, mode: "report" },
    "both-due": { due: true, transmit: true, report: true, mode: "report" },
    idle: { due: false, transmit: false, report: true, mode: "report" },
    "unset-adapter": { due: true, transmit: false, report: false, mode: "preview" },
    paused: { due: true, transmit: false, report: true, mode: "report" },
    "wrong-chain": { due: true, transmit: false, report: true, mode: "report" },
    "keeper-mismatch": { due: true, transmit: false, report: true, mode: "report" },
    "preview-unreadable": { due: false, transmit: false, report: true, mode: "report" },
    "adapter-unreadable": { due: true, transmit: false, report: false, mode: "report" },
  };
  it("covers every scenario", () => expect(Object.keys(CRE_KEEPER_SCENARIOS).sort()).toEqual(Object.keys(expected).sort()));
  for (const [name, want] of Object.entries(expected)) {
    it("fixture " + name, async () => {
      const { io, d } = deps();
      expect(await runCreKeeperCli(["--mode", "fixture", "--scenario", name, "--dry-run"], d, BASE)).toBe(0);
      const rep = JSON.parse(io.out.join(""));
      expect(rep).toMatchObject({ schema: "veriyield.cre-keeper.run/v1", mode: "fixture", scenario: name, dryRun: true, broadcast: false, sent: false });
      expect(rep.poke).toMatchObject({ due: want.due, transmit: want.transmit, mode: want.mode, broadcast: false, sent: false, metadataIncluded: false, action: 4, gasLimit: 950_000, payload: "0x" });
      expect(rep.poke.report == null).toBe(!want.report);
      if (rep.poke.report) {
        expect(size(rep.poke.report)).toBe(224);
        expect(decodeKeeperPokeReport(rep.poke.report).receiver.toLowerCase()).not.toBe(V1_TESTNET_KEEPER.toLowerCase());
      }
      if (name === "unset-adapter") {
        expect(rep.poke.previewLabel).toMatch(/not a report for a receiver/);
        expect(rep.poke.receiver).toBeNull();
        expect(rep.poke.eventsNote).toMatch(/not classified/);
      }
      expect(rep.summary).toContain("dry run: nothing signed or sent");
    });
  }
  it("classifies a supplied receipt and writes --out", async () => {
    const workflowId = ("0x" + "cd".repeat(32)) as Hex;
    const log = {
      topics: encodeEventTopics({
        abi: parseAbi(["event ReportRejected(bytes32 indexed workflowId, uint64 indexed nonce, uint8 action, bytes4 reason)"]),
        eventName: "ReportRejected",
        args: { workflowId, nonce: 5n },
      }).filter((t): t is Hex => typeof t === "string"),
      data: encodeAbiParameters([{ type: "uint8" }, { type: "bytes4" }], [4, REJECT_SELECTORS.CallFailed]),
      address: FIXTURE_ADAPTER,
    };
    const receiverLog = { ...log, address: "0x00000000000000000000000000000000000C4E01" };
    const { io, d } = deps({ "/tmp/receipt.json": JSON.stringify({ logs: [log, receiverLog] }) });
    expect(parseSuppliedLogs(d.readText("/tmp/receipt.json"))).toHaveLength(2);
    expect(await runCreKeeperCli(["--mode", "fixture", "--scenario", "report-due", "--result", "/tmp/receipt.json", "--out", "/tmp/poke.json"], d, BASE)).toBe(0);
    const rep = JSON.parse(io.out.join(""));
    expect(rep.poke.callFailedRetry).toMatch(/same nonce may be retried/);
    expect(rep.poke.events).toHaveLength(1);
    expect(rep.poke.events[0].reasonName).toBe("CallFailed");
    expect(rep.poke.unrecognizedLogs).toBe(1);
    expect(JSON.parse(io.files["/tmp/poke.json"]!).schema).toBe("veriyield.cre-keeper.run/v1");
  });
  it("live mode reads preview through multicall and does not send", async () => {
    const targets: string[] = [];
    const encResult = (abi: readonly unknown[], fn: string, result: unknown): CallResult => ({
      success: true, returnData: encodeFunctionResult({ abi, functionName: fn, result } as never),
    });
    const A = creKeeperReadAbi;
    const poke = aggregate3Reply([
      encResult(A.multicall, "getCurrentBlockTimestamp", FIXTURE_NOW),
      encResult(A.multicall, "getBlockNumber", 100n),
      encResult(A.keeper, "preview", [true, false, 4_000_066n, 4_000_066n, zeroHash, stringToHex("IDLE_FLOOR", { size: 32 })]),
      encResult(A.adapter, "lastNonce", 0n),
      encResult(A.adapter, "highestSeenNonce", 0n),
      encResult(A.adapter, "maxNonceGap", 1000n),
      encResult(A.adapter, "paused", false),
      encResult(A.adapter, "CHAIN_SELECTOR", BASE_SEPOLIA_CHAIN_SELECTOR),
      encResult(A.adapter, "KEEPER", V1_TESTNET_KEEPER),
    ]);
    const transport: Transport = {
      evmCall: async (_chain, to, data) => {
        targets.push(to.toLowerCase());
        const decoded = decodeFunctionData({ abi: multicall3Abi, data });
        const n = (decoded.args[0] as readonly unknown[]).length;
        if (n === 9) return poke;
        return aggregate3Reply(Array.from({ length: n }, () => ({ success: false, returnData: "0x" as Hex })));
      },
      solanaAccounts: async () => { throw new Error("solana"); },
    };
    const { io, d } = deps();
    expect(await runCreKeeperCli(["--mode", "live", "--adapter", FIXTURE_ADAPTER], { ...d, transport }, BASE)).toBe(0);
    const mc = (configSchema.parse(sepoliaJson).sepolia!.multicall3).toLowerCase();
    expect(new Set(targets)).toEqual(new Set([mc]));
    expect(targets.length).toBeGreaterThan(0);
    const rep = JSON.parse(io.out.join(""));
    expect(rep).toMatchObject({ mode: "live-rpc", dryRun: true, broadcast: false, sent: false, blockNumber: "100" });
    expect(rep.poke).toMatchObject({ due: true, dueReasons: ["CAN_REPORT"], transmit: true, nonce: "1", nonceSource: "adapter", gasLimit: 950_000 });
    expect(rep.poke.receiver.toLowerCase()).toBe(FIXTURE_ADAPTER.toLowerCase());
    expect(rep.keeperResult).not.toBeNull();
    expect(rep.poke.agent2.allocates).toBe(false);
  });
});

type SnapArgs = { lastReport: bigint; currentDebt: bigint; estimatedAssets: bigint };

function snap(a: SnapArgs): KeeperSnapshot {
  const vault = "0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2";
  const strategy = "0x901a7b8633e3d5b90781bb80e4ed6f5ecef7ebfd";
  return {
    label: "v1",
    readAt: FIXTURE_NOW,
    readAtSource: "clock",
    blockNumber: "1",
    addresses: { reporter: "0x57be0545518ea564dee1e359719e7541fd701c3a", vault, strategy },
    reporterVault: vault,
    lastReport: a.lastReport,
    lastVaultReport: BigInt(FIXTURE_NOW),
    strategy: { activation: 1n, lastReport: 0n, currentDebt: a.currentDebt, maxDebt: 10n ** 12n },
    estimatedAssets: a.estimatedAssets,
    strategyIsShutdown: false,
    vaultIsShutdown: false,
    vaultIdle: 1n,
    vaultCash: 1n,
    reporterRoles: BigInt(policy.reportingManagerRole),
    tendTrigger: { supported: false, error: "no tendTrigger" },
    preflight: { reportStrategy: { ok: true }, reportVaultIdle: { ok: true }, tend: null },
    sentinelTier: null,
    errors: {},
  };
}
