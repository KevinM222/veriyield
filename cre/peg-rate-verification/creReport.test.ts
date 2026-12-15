import { readFileSync as nodeRead } from "node:fs";
import { type Hex, decodeAbiParameters, size, slice } from "viem";
import { describe, expect, it } from "vitest";
import {
  BASE_SEPOLIA_CHAIN_SELECTOR, CRE_ACTIONS, CRE_REPORT_GAS_LIMIT, CRE_REPORT_GAS_LIMIT_RANGE, DEFAULT_MAX_NONCE_GAP, MAX_COUNTER_NONCE, PAYLOAD_BYTES,
  REPORT_HEAD_BYTES, decodeCreReport, encodeCreReport, encodeFlattenPayload, encodeSetTargetDebtPayload, encodeTradePayload, intentId, nextNonce,
} from "./creReport";
import { FIXTURE_RECEIVER, FIXTURE_STRATEGY, FIXTURE_USDC, FIXTURE_WETH, buildGoldenVectors, goldenVectorsJson } from "./creReportVectors";

const readFileSync = nodeRead as unknown as (p: string, enc: string) => string;
const text = (rel: string) => readFileSync(new URL(rel, import.meta.url).pathname, "utf8");
const receiverSol = text("../../contracts/src/VeriYieldCreReceiver.sol");
const constantsSol = text("../../contracts/src/testnet/TestnetConstants.sol");
const receiverDoc = text("../../docs/CRE_RECEIVER.md");

const U64 = (1n << 64n) - 1n;
const U256 = (1n << 256n) - 1n;
const ID = ("0x" + "ab".repeat(32)) as Hex;
const trade = (o: Partial<Parameters<typeof encodeTradePayload>[0]> = {}) => encodeTradePayload({ intentId: ID, tokenIn: FIXTURE_USDC, tokenOut: FIXTURE_WETH, amountIn: 1n, minAmountOut: 0n, poolFee: 500, deadline: 1n, ...o });
const report = (o: Partial<Parameters<typeof encodeCreReport>[0]> = {}) =>
  encodeCreReport({ action: 3, nonce: 1n, expiry: 1_900_000_000n, chainSelector: BASE_SEPOLIA_CHAIN_SELECTOR, receiver: FIXTURE_RECEIVER, payload: encodeSetTargetDebtPayload({ strategy: FIXTURE_STRATEGY, targetDebt: 1n, maxLossBps: 0n }), ...o });
const flat = (s: string) => s.replace(/\s+/g, " ");

describe("CRE report encoder: drift against VeriYieldCreReceiver.sol on main", () => {
  it("action ids, the report tuple and every payload tuple are the receiver's", () => {
    expect(receiverSol).toContain("uint8 public constant ACTION_EXECUTE_TRADE = 1;");
    expect(receiverSol).toContain("uint8 public constant ACTION_FLATTEN = 2;");
    expect(receiverSol).toContain("uint8 public constant ACTION_SET_TARGET_DEBT = 3;");
    expect(CRE_ACTIONS).toEqual({ executeTrade: 1, flattenToUSDC: 2, setTargetDebt: 3 });
    expect(flat(receiverSol)).toContain("abi.decode(report, (uint8, uint64, uint64, uint64, address, bytes))");
    expect(flat(receiverSol)).toContain("abi.decode(payload, (bytes32, address, address, uint256, uint256, uint24, uint256))");
    expect(flat(receiverSol)).toContain("abi.decode(payload, (bytes32, address, uint256, uint24, uint256))");
    expect(flat(receiverSol)).toContain("abi.decode(payload, (address, uint256, uint256))");
  });
  it("payload lengths are the receiver's exact checks (224 / 160 / 96)", () => {
    expect(receiverSol).toContain("if (payload.length != 224) revert BadPayload();");
    expect(receiverSol).toContain("if (payload.length != 160) revert BadPayload();");
    expect(receiverSol).toContain("if (payload.length != 96) revert BadPayload();");
    expect(PAYLOAD_BYTES).toEqual({ 1: 224, 2: 160, 3: 96 });
  });
  it("Base Sepolia chain selector = TestnetConstants.CRE_CHAIN_SELECTOR = the documented one", () => {
    const m = constantsSol.match(/CRE_CHAIN_SELECTOR = ([\d_]+);/);
    expect(BigInt(m![1]!.replace(/_/g, ""))).toBe(BASE_SEPOLIA_CHAIN_SELECTOR);
    expect(receiverDoc).toContain("10344971235874465080");
    expect(BASE_SEPOLIA_CHAIN_SELECTOR).toBe(10344971235874465080n);
  });
  it("gasLimit sits in the 900k-1M window CRE_RECEIVER.md asks for and covers the ~608k executeTrade path", () => {
    expect(receiverDoc).toMatch(/gasLimit.{1,2}around 900_000 to 1_000_000/);
    expect(CRE_REPORT_GAS_LIMIT).toBeGreaterThanOrEqual(CRE_REPORT_GAS_LIMIT_RANGE.min);
    expect(CRE_REPORT_GAS_LIMIT).toBeLessThanOrEqual(CRE_REPORT_GAS_LIMIT_RANGE.max);
    expect(CRE_REPORT_GAS_LIMIT).toBeGreaterThan(608_000);
    expect(receiverSol).toContain("uint256 public constant DEFAULT_MIN_GAS = 500_000;");
  });
  it("the nonce gap constant matches DEFAULT_MAX_NONCE_GAP", () => {
    expect(receiverSol).toContain("uint64 public constant DEFAULT_MAX_NONCE_GAP = 1000;");
    expect(DEFAULT_MAX_NONCE_GAP).toBe(1000n);
  });
});

describe("CRE report encoder: golden vectors (also decoded by contracts/test/CreReportVectors.t.sol)", () => {
  it("the committed JSON is exactly what the encoder produces", () => {
    expect(text("../../contracts/test/fixtures/cre-report-vectors.json")).toBe(goldenVectorsJson());
  });
  it("each vector has the receiver's lengths and round-trips", () => {
    const v = buildGoldenVectors();
    for (const k of ["trade", "flatten", "setTargetDebt", "wrongChain", "tradeMax", "debtZero"] as const) {
      const x = v[k];
      expect(size(x.payload)).toBe(PAYLOAD_BYTES[x.action]);
      expect(size(x.report)).toBe(REPORT_HEAD_BYTES + PAYLOAD_BYTES[x.action]);
      const d = decodeCreReport(x.report);
      expect([d.action, d.nonce.toString(), d.expiry.toString(), d.chainSelector.toString(), d.receiver.toLowerCase(), d.payload]).toEqual([x.action, x.nonce, x.expiry, x.chainSelector, x.receiver.toLowerCase(), x.payload]);
    }
    expect([v.trade.reportBytes, v.flatten.reportBytes, v.setTargetDebt.reportBytes]).toEqual([448, 384, 320]);
  });
  it("byte layout: 5 static head words, offset 0xc0, length word, then the payload", () => {
    const r = report({ nonce: 9n, expiry: 77n });
    const word = (i: number) => BigInt(slice(r, i * 32, i * 32 + 32));
    expect(word(0)).toBe(3n);
    expect(word(1)).toBe(9n);
    expect(word(2)).toBe(77n);
    expect(word(3)).toBe(BASE_SEPOLIA_CHAIN_SELECTOR);
    expect(word(4)).toBe(BigInt(FIXTURE_RECEIVER));
    expect(word(5)).toBe(0xc0n);
    expect(word(6)).toBe(96n);
    const [s, t, l] = decodeAbiParameters([{ type: "address" }, { type: "uint256" }, { type: "uint256" }], slice(r, 224));
    expect([s.toLowerCase(), t, l]).toEqual([FIXTURE_STRATEGY, 1n, 0n]);
  });
  it("payload fields decode back exactly (trade, flatten, setTargetDebt, max boundary)", () => {
    const v = buildGoldenVectors();
    expect(decodeCreReport(v.trade.report).decodedPayload).toMatchObject({ amountIn: 100_000_000n, minAmountOut: 0n, poolFee: 500, deadline: 1_900_000_000n });
    expect(decodeCreReport(v.flatten.report).decodedPayload).toMatchObject({ minUsdcOut: 99_000_000n, poolFee: 500 });
    expect(decodeCreReport(v.setTargetDebt.report).decodedPayload).toMatchObject({ targetDebt: 30_000_000n, maxLossBps: 1n });
    expect(decodeCreReport(v.tradeMax.report).decodedPayload).toMatchObject({ amountIn: U256, minAmountOut: U256, poolFee: 16_777_215, deadline: U256 });
  });
});

describe("CRE report encoder: boundaries", () => {
  it("nonce: >= 1, a small counter, never a timestamp", () => {
    expect(() => report({ nonce: 0n })).toThrow(/nonce must be >= 1/);
    expect(() => report({ nonce: 1n })).not.toThrow();
    expect(() => report({ nonce: MAX_COUNTER_NONCE - 1n })).not.toThrow();
    expect(() => report({ nonce: MAX_COUNTER_NONCE })).toThrow(/looks like a timestamp/);
    expect(() => report({ nonce: 1_765_000_000n })).toThrow(/looks like a timestamp/);
    expect(() => report({ nonce: 1_765_000_000_000n })).toThrow(/looks like a timestamp/);
    expect(() => report({ nonce: U64 + 1n })).toThrow(/out of range/);
    expect(() => report({ nonce: -1n })).toThrow(/out of range/);
  });
  it("expiry and chain selector are uint64 and non-zero", () => {
    expect(() => report({ expiry: 0n })).toThrow(/expiry/);
    expect(() => report({ expiry: U64 })).not.toThrow();
    expect(() => report({ expiry: U64 + 1n })).toThrow(/out of range/);
    expect(() => report({ chainSelector: 0n })).toThrow(/chainSelector/);
    expect(() => report({ chainSelector: U64 + 1n })).toThrow(/out of range/);
  });
  it("receiver must be a non-zero address; unknown actions and wrong-length payloads are refused", () => {
    expect(() => report({ receiver: "0x0000000000000000000000000000000000000000" })).toThrow(/zero address/);
    expect(() => report({ receiver: "0x1234" })).toThrow(/not an address/);
    expect(() => report({ action: 4 as never })).toThrow(/unknown action/);
    expect(() => report({ action: 0 as never })).toThrow(/unknown action/);
    expect(() => report({ action: 1 })).toThrow(/requires 224/);
    expect(() => report({ action: 2, payload: trade() })).toThrow(/requires 160/);
    expect(() => report({ payload: "0x1" as Hex })).toThrow(/hex/);
  });
  it("trade payload: uint24 fee, uint256 amounts, 32-byte intent, real addresses", () => {
    expect(size(trade())).toBe(224);
    expect(() => trade({ poolFee: 16_777_215 })).not.toThrow();
    expect(() => trade({ poolFee: 16_777_216 })).toThrow(/poolFee out of range/);
    expect(() => trade({ poolFee: -1 })).toThrow(/poolFee out of range/);
    expect(() => trade({ poolFee: 500.5 })).toThrow(/integer/);
    expect(() => trade({ amountIn: U256 })).not.toThrow();
    expect(() => trade({ amountIn: U256 + 1n })).toThrow(/amountIn out of range/);
    expect(() => trade({ minAmountOut: -1n })).toThrow(/minAmountOut out of range/);
    expect(() => trade({ intentId: "0x1234" as Hex })).toThrow(/32 bytes/);
    expect(() => trade({ tokenOut: "0x0000000000000000000000000000000000000000" })).toThrow(/zero address/);
  });
  it("flatten (160) and setTargetDebt (96) payloads; maxLossBps <= 10,000", () => {
    expect(size(encodeFlattenPayload({ intentId: ID, tokenIn: FIXTURE_WETH, minUsdcOut: 0n, poolFee: 500, deadline: 1n }))).toBe(160);
    expect(size(encodeSetTargetDebtPayload({ strategy: FIXTURE_STRATEGY, targetDebt: 0n, maxLossBps: 10_000n }))).toBe(96);
    expect(() => encodeSetTargetDebtPayload({ strategy: FIXTURE_STRATEGY, targetDebt: 0n, maxLossBps: 10_001n })).toThrow(/maxLossBps out of range/);
    expect(() => encodeSetTargetDebtPayload({ strategy: FIXTURE_STRATEGY, targetDebt: -1n, maxLossBps: 0n })).toThrow(/targetDebt out of range/);
  });
  it("nextNonce is max(lastNonce, highestSeenNonce) + 1", () => {
    expect(nextNonce(0n, 0n)).toBe(1n);
    expect(nextNonce(4n, 6n)).toBe(7n);
    expect(nextNonce(9n, 3n)).toBe(10n);
    expect(() => nextNonce(U64, 0n)).toThrow(/exhausted/);
  });
  it("intent ids are deterministic and unique per nonce, action and chain", () => {
    const a = intentId(84532, FIXTURE_STRATEGY, 1n, 2);
    expect(intentId(84532, FIXTURE_STRATEGY, 1n, 2)).toBe(a);
    expect(intentId(84532, FIXTURE_STRATEGY, 2n, 2)).not.toBe(a);
    expect(intentId(84532, FIXTURE_STRATEGY, 1n, 1)).not.toBe(a);
    expect(intentId(8453, FIXTURE_STRATEGY, 1n, 2)).not.toBe(a);
  });
});
