/**
 * Encoder for the action-5 rebalancer report (VeriYieldCreRebalancerAdapter.onReport).
 *
 * Envelope matches the other CRE consumers:
 *   abi.encode(uint8 action, uint64 nonce, uint64 expiry, uint64 chainSelector, address receiver, bytes payload)
 * Action 5 payload is abi.encode(address strategy, uint256 targetDebt, uint256 maxLossBps), 96 bytes.
 * The report is 320 bytes. The forwarder prepends the 64-byte metadata; this module does not.
 *
 * Pure: no CRE SDK, no network, no key. Encoding a report does not send it.
 */
import { type Hex, decodeAbiParameters, encodeAbiParameters, getAddress, isAddress, size } from "viem";
import { z } from "zod";
import { BASE_SEPOLIA_CHAIN_SELECTOR, DEFAULT_MAX_NONCE_GAP, MAX_COUNTER_NONCE, nextNonce } from "./creReport";

export const ACTION_SET_TARGET_DEBT = 5;
export const REBALANCER_PAYLOAD_BYTES = 96;
export const REBALANCER_REPORT_BYTES = 320;
export const CRE_REBALANCER_GAS_LIMIT = 950_000;
export const CRE_REBALANCER_REPORT_EXPIRY_SECONDS = 900;

const U64 = (1n << 64n) - 1n;
const REPORT_TYPES = [
  { type: "uint8", name: "action" }, { type: "uint64", name: "nonce" }, { type: "uint64", name: "expiry" },
  { type: "uint64", name: "chainSelector" }, { type: "address", name: "receiver" }, { type: "bytes", name: "payload" },
] as const;
const PAYLOAD_TYPES = [
  { type: "address", name: "strategy" }, { type: "uint256", name: "targetDebt" }, { type: "uint256", name: "maxLossBps" },
] as const;

const addressSchema = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

export const rebalancerExecuteConfigSchema = z.object({
  _note: z.string().optional(),
  /** VeriYieldCreRebalancerAdapter. Null while the adapter is not deployed. */
  adapter: addressSchema.nullable(),
  /** Off by default. Even when true this runner never calls writeReport or broadcasts. */
  executeEnabled: z.boolean(),
  reportExpirySeconds: z.number().int().positive().max(86_400).optional(),
  maxDeltaBps: z.number().int().min(1).max(10_000),
});
export type RebalancerExecutePolicy = z.infer<typeof rebalancerExecuteConfigSchema>;

function uint(name: string, v: bigint, max: bigint): bigint {
  if (typeof v !== "bigint") throw new Error(name + " must be a bigint");
  if (v < 0n || v > max) throw new Error(name + " out of range: " + v.toString());
  return v;
}
function addr(name: string, a: string): Hex {
  if (!isAddress(a, { strict: false })) throw new Error(name + " is not an address: " + a);
  const c = getAddress(a);
  if (/^0x0{40}$/i.test(c)) throw new Error(name + " is the zero address");
  return c;
}

export type RebalancerDebtPayload = { strategy: string; targetDebt: bigint; maxLossBps: bigint };
export type RebalancerDebtReport = RebalancerDebtPayload & { nonce: bigint; expiry: bigint; chainSelector: bigint; receiver: string };

export function encodeRebalancerPayload(p: RebalancerDebtPayload): Hex {
  const out = encodeAbiParameters(PAYLOAD_TYPES, [addr("strategy", p.strategy), uint("targetDebt", p.targetDebt, (1n << 256n) - 1n), uint("maxLossBps", p.maxLossBps, 10_000n)]);
  if (size(out) !== REBALANCER_PAYLOAD_BYTES) throw new Error("internal: payload length " + size(out));
  return out;
}

export function encodeRebalancerReport(r: RebalancerDebtReport): Hex {
  uint("nonce", r.nonce, U64);
  if (r.nonce === 0n) throw new Error("nonce must be >= 1");
  if (r.nonce >= MAX_COUNTER_NONCE) throw new Error("nonce looks like a timestamp");
  uint("expiry", r.expiry, U64);
  if (r.expiry === 0n) throw new Error("expiry must be a unix time");
  uint("chainSelector", r.chainSelector, U64);
  const payload = encodeRebalancerPayload(r);
  const out = encodeAbiParameters(REPORT_TYPES, [ACTION_SET_TARGET_DEBT, r.nonce, r.expiry, r.chainSelector, addr("receiver", r.receiver), payload]);
  if (size(out) !== REBALANCER_REPORT_BYTES) throw new Error("internal: report length " + size(out));
  return out;
}

export function decodeRebalancerReport(report: Hex) {
  const [action, nonce, expiry, chainSelector, receiver, payload] = decodeAbiParameters(REPORT_TYPES, report);
  const [strategy, targetDebt, maxLossBps] = decodeAbiParameters(PAYLOAD_TYPES, payload);
  return { action, nonce, expiry, chainSelector, receiver, payload, strategy, targetDebt, maxLossBps };
}

export { BASE_SEPOLIA_CHAIN_SELECTOR, DEFAULT_MAX_NONCE_GAP, nextNonce };
