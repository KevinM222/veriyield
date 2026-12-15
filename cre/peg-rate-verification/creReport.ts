/**
 * Shared CRE report encoder for VeriYieldCreReceiver (contracts/src/VeriYieldCreReceiver.sol on main).
 *
 * The receiver decodes, in onReport:
 *   abi.decode(report, (uint8 action, uint64 nonce, uint64 expiry, uint64 chainSelector, address receiver, bytes payload))
 * and in _dispatch, by action (each payload length is checked exactly; any other length reverts BadPayload):
 *   1 executeTrade   abi.decode(payload, (bytes32 intentId, address tokenIn, address tokenOut, uint256 amountIn,
 *                                         uint256 minAmountOut, uint24 poolFee, uint256 deadline))     224 bytes
 *   2 flattenToUSDC  abi.decode(payload, (bytes32 intentId, address tokenIn, uint256 minUsdcOut, uint24 poolFee,
 *                                         uint256 deadline))                                            160 bytes
 *   3 setTargetDebt  abi.decode(payload, (address strategy, uint256 targetDebt, uint256 maxLossBps))       96 bytes
 * Every payload is a tuple of static types, so its abi.encode is 32 bytes per field with no offsets. The outer report
 * has one dynamic member (payload): 6 head words (the 5 values + the offset 0xc0), then the length word, then the
 * payload (already a multiple of 32). So a report is 224 + payload bytes: 448 / 384 / 320.
 *
 * Pure: no CRE SDK, no network, no key. Encoding a report does not send it. contracts/test/CreReportVectors.t.sol
 * decodes the golden vectors in contracts/test/fixtures/cre-report-vectors.json (written by creReportVectors.ts)
 * with the receiver itself.
 */
import { type Hex, decodeAbiParameters, encodeAbiParameters, getAddress, isAddress, keccak256, size } from "viem";

/** VeriYieldCreReceiver.ACTION_EXECUTE_TRADE / ACTION_FLATTEN / ACTION_SET_TARGET_DEBT. */
export const CRE_ACTIONS = { executeTrade: 1, flattenToUSDC: 2, setTargetDebt: 3 } as const;
export type CreActionName = keyof typeof CRE_ACTIONS;
export type CreActionId = (typeof CRE_ACTIONS)[CreActionName];
export const actionName = (id: number): CreActionName | null => (Object.keys(CRE_ACTIONS) as CreActionName[]).find((k) => CRE_ACTIONS[k] === id) ?? null;

/** Exact payload lengths _dispatch requires. */
export const PAYLOAD_BYTES: Record<CreActionId, number> = { 1: 224, 2: 160, 3: 96 };
/** 6 head words + the bytes length word. */
export const REPORT_HEAD_BYTES = 224;

/**
 * Chainlink chain selector for Base Sepolia (ethereum-testnet-sepolia-base-1). Same value as
 * TestnetConstants.CRE_CHAIN_SELECTOR and docs.chain.link/ccip/directory/testnet/chain/ethereum-testnet-sepolia-base-1
 * (and smartcontractkit/chain-selectors selectors.yml, chain 84532). creReport.test.ts drift-tests the Solidity.
 */
export const BASE_SEPOLIA_CHAIN_SELECTOR = 10344971235874465080n;

/**
 * gasLimit for the EVM write of a report to the receiver. docs/CRE_RECEIVER.md: set it around 900,000 to 1,000,000.
 * executeTrade through the real forwarder is about 608k (forwarder overhead + onReport); the receiver needs
 * minGas (500k default) left before its strategy call. 950k leaves ~340k headroom over the 608k trade path.
 */
export const CRE_REPORT_GAS_LIMIT = 950_000;
export const CRE_REPORT_GAS_LIMIT_RANGE = { min: 900_000, max: 1_000_000 } as const;

/** VeriYieldCreReceiver.DEFAULT_MAX_NONCE_GAP: a nonce above max(lastNonce, highestSeenNonce) + gap is discarded. */
export const DEFAULT_MAX_NONCE_GAP = 1000n;
/**
 * The nonce is a small increasing counter (starts at 1, +1 per report). Anything at or above this looks like a unix
 * timestamp (seconds or ms) and is refused: a timestamp nonce would jump far past the receiver's nonce gap.
 */
export const MAX_COUNTER_NONCE = 1_000_000_000n;

const U64 = (1n << 64n) - 1n;
const U256 = (1n << 256n) - 1n;
const U24 = (1n << 24n) - 1n;

function uint(name: string, v: bigint, max: bigint): bigint {
  if (typeof v !== "bigint") throw new Error(name + " must be a bigint");
  if (v < 0n || v > max) throw new Error(name + " out of range: " + v.toString());
  return v;
}
function addr(name: string, a: string, allowZero = false): Hex {
  if (!isAddress(a, { strict: false })) throw new Error(name + " is not an address: " + a);
  const c = getAddress(a);
  if (!allowZero && /^0x0{40}$/i.test(c)) throw new Error(name + " is the zero address");
  return c;
}
function b32(name: string, v: string): Hex {
  if (!/^0x[0-9a-fA-F]{64}$/.test(v)) throw new Error(name + " must be 32 bytes of hex");
  return v.toLowerCase() as Hex;
}

export type TradePayload = { intentId: Hex; tokenIn: string; tokenOut: string; amountIn: bigint; minAmountOut: bigint; poolFee: number; deadline: bigint };
export type FlattenPayload = { intentId: Hex; tokenIn: string; minUsdcOut: bigint; poolFee: number; deadline: bigint };
export type SetTargetDebtPayload = { strategy: string; targetDebt: bigint; maxLossBps: bigint };

const TRADE_TYPES = [
  { type: "bytes32", name: "intentId" }, { type: "address", name: "tokenIn" }, { type: "address", name: "tokenOut" },
  { type: "uint256", name: "amountIn" }, { type: "uint256", name: "minAmountOut" }, { type: "uint24", name: "poolFee" }, { type: "uint256", name: "deadline" },
] as const;
const FLATTEN_TYPES = [
  { type: "bytes32", name: "intentId" }, { type: "address", name: "tokenIn" }, { type: "uint256", name: "minUsdcOut" }, { type: "uint24", name: "poolFee" }, { type: "uint256", name: "deadline" },
] as const;
const DEBT_TYPES = [{ type: "address", name: "strategy" }, { type: "uint256", name: "targetDebt" }, { type: "uint256", name: "maxLossBps" }] as const;
const REPORT_TYPES = [
  { type: "uint8", name: "action" }, { type: "uint64", name: "nonce" }, { type: "uint64", name: "expiry" },
  { type: "uint64", name: "chainSelector" }, { type: "address", name: "receiver" }, { type: "bytes", name: "payload" },
] as const;

const fee = (f: number) => {
  if (!Number.isInteger(f)) throw new Error("poolFee must be an integer");
  return Number(uint("poolFee", BigInt(f), U24));
};

/** executeTrade payload (224 bytes). Zero addresses are refused here; the strategy allow-lists USDC and WETH anyway. */
export function encodeTradePayload(p: TradePayload): Hex {
  const out = encodeAbiParameters(TRADE_TYPES, [
    b32("intentId", p.intentId), addr("tokenIn", p.tokenIn), addr("tokenOut", p.tokenOut),
    uint("amountIn", p.amountIn, U256), uint("minAmountOut", p.minAmountOut, U256), fee(p.poolFee), uint("deadline", p.deadline, U256),
  ]);
  return checkLen(1, out);
}

/** flattenToUSDC payload (160 bytes). */
export function encodeFlattenPayload(p: FlattenPayload): Hex {
  const out = encodeAbiParameters(FLATTEN_TYPES, [b32("intentId", p.intentId), addr("tokenIn", p.tokenIn), uint("minUsdcOut", p.minUsdcOut, U256), fee(p.poolFee), uint("deadline", p.deadline, U256)]);
  return checkLen(2, out);
}

/** setTargetDebt payload (96 bytes). maxLossBps is in basis points (<= 10,000, the guard's BPS). */
export function encodeSetTargetDebtPayload(p: SetTargetDebtPayload): Hex {
  const out = encodeAbiParameters(DEBT_TYPES, [addr("strategy", p.strategy), uint("targetDebt", p.targetDebt, U256), uint("maxLossBps", p.maxLossBps, 10_000n)]);
  return checkLen(3, out);
}

function checkLen(action: CreActionId, payload: Hex): Hex {
  if (size(payload) !== PAYLOAD_BYTES[action]) throw new Error("payload for action " + action + " is " + size(payload) + " bytes, the receiver requires " + PAYLOAD_BYTES[action]);
  return payload;
}

export type CreReport = { action: CreActionId; nonce: bigint; expiry: bigint; chainSelector: bigint; receiver: string; payload: Hex };

/** The full report body the forwarder hands to onReport (the metadata is added by the forwarder, not here). */
export function encodeCreReport(r: CreReport): Hex {
  if (!(r.action in PAYLOAD_BYTES)) throw new Error("unknown action " + String(r.action) + " (the receiver reverts UnknownAction)");
  uint("nonce", r.nonce, U64);
  if (r.nonce === 0n) throw new Error("nonce must be >= 1 (the receiver's lastNonce starts at 0 and needs nonce > lastNonce)");
  if (r.nonce >= MAX_COUNTER_NONCE) throw new Error("nonce " + r.nonce.toString() + " looks like a timestamp; use the small counter (max(lastNonce, highestSeenNonce) + 1)");
  uint("expiry", r.expiry, U64);
  if (r.expiry === 0n) throw new Error("expiry must be a unix time (0 is already expired)");
  uint("chainSelector", r.chainSelector, U64);
  if (r.chainSelector === 0n) throw new Error("chainSelector must be set");
  if (!/^0x[0-9a-fA-F]*$/.test(r.payload) || r.payload.length % 2) throw new Error("payload must be hex");
  if (size(r.payload) !== PAYLOAD_BYTES[r.action]) throw new Error("payload for action " + r.action + " is " + size(r.payload) + " bytes, the receiver requires " + PAYLOAD_BYTES[r.action]);
  const out = encodeAbiParameters(REPORT_TYPES, [r.action, r.nonce, r.expiry, r.chainSelector, addr("receiver", r.receiver), r.payload]);
  if (size(out) !== REPORT_HEAD_BYTES + PAYLOAD_BYTES[r.action]) throw new Error("internal: report length " + size(out));
  return out;
}

export type DecodedCreReport = CreReport & { actionName: CreActionName | null; decodedPayload: TradePayload | FlattenPayload | SetTargetDebtPayload | null };

/** Inverse of encodeCreReport, mirroring the receiver's abi.decode calls (for logs, tests and review). */
export function decodeCreReport(report: Hex): DecodedCreReport {
  const [action, nonce, expiry, chainSelector, receiver, payload] = decodeAbiParameters(REPORT_TYPES, report);
  const a = action as CreActionId;
  let decodedPayload: DecodedCreReport["decodedPayload"] = null;
  if (a === 1 && size(payload) === 224) {
    const [intentId, tokenIn, tokenOut, amountIn, minAmountOut, poolFee, deadline] = decodeAbiParameters(TRADE_TYPES, payload);
    decodedPayload = { intentId, tokenIn, tokenOut, amountIn, minAmountOut, poolFee, deadline };
  } else if (a === 2 && size(payload) === 160) {
    const [intentId, tokenIn, minUsdcOut, poolFee, deadline] = decodeAbiParameters(FLATTEN_TYPES, payload);
    decodedPayload = { intentId, tokenIn, minUsdcOut, poolFee, deadline };
  } else if (a === 3 && size(payload) === 96) {
    const [strategy, targetDebt, maxLossBps] = decodeAbiParameters(DEBT_TYPES, payload);
    decodedPayload = { strategy, targetDebt, maxLossBps };
  }
  return { action: a, nonce, expiry, chainSelector, receiver, payload, actionName: actionName(a), decodedPayload };
}

/**
 * Next nonce for the receiver: one above the larger of lastNonce and highestSeenNonce (the receiver measures its gap
 * from that anchor). A counter, never a timestamp.
 */
export function nextNonce(lastNonce: bigint, highestSeenNonce: bigint): bigint {
  const anchor = lastNonce > highestSeenNonce ? lastNonce : highestSeenNonce;
  const n = anchor + 1n;
  if (n > U64) throw new Error("receiver nonce exhausted");
  return n;
}

/**
 * Deterministic intent id: keccak256(abi.encode("veriyield.agent3a.intent", chainId, strategy, nonce, action)). The
 * strategy refuses a reused id (IntentUsed), and the nonce makes each proposal's id unique.
 */
export function intentId(chainId: number, strategy: string, nonce: bigint, action: CreActionId): Hex {
  return keccak256(encodeAbiParameters(
    [{ type: "string" }, { type: "uint256" }, { type: "address" }, { type: "uint64" }, { type: "uint8" }],
    ["veriyield.agent3a.intent", BigInt(chainId), addr("strategy", strategy), uint("nonce", nonce, U64), action],
  ));
}
