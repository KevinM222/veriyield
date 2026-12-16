/**
 * Read for the CRE keeper dry run. ONE Multicall3 aggregate3 (allowFailure on every sub-call).
 * eth_call only: preview() on TestnetKeeper, and, when an adapter address is configured, the adapter's nonce cursor.
 * No transaction, no state change.
 *
 * Layout (fixed; decodeCreKeeperRead relies on it):
 *   0 Multicall3.getCurrentBlockTimestamp()   1 Multicall3.getBlockNumber()
 *   2 TestnetKeeper.preview()
 * then, only when an adapter address is configured:
 *   3 lastNonce()  4 highestSeenNonce()  5 maxNonceGap()  6 paused()  7 CHAIN_SELECTOR()  8 KEEPER()
 */
import { type Hex, decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import { type AdapterState, type KeeperPreview } from "./creKeeperReport";
import { type Call, type CallResult, errorText } from "./multicall";

export const creKeeperReadAbi = {
  multicall: parseAbi(["function getCurrentBlockTimestamp() view returns (uint256)", "function getBlockNumber() view returns (uint256)"]),
  keeper: parseAbi([
    "function preview() view returns (bool canReport, bool canAllocate, uint256 currentDebt, uint256 targetDebt, bytes32 reportSkip, bytes32 allocateSkip)",
  ]),
  adapter: parseAbi([
    "function lastNonce() view returns (uint64)",
    "function highestSeenNonce() view returns (uint64)",
    "function maxNonceGap() view returns (uint64)",
    "function paused() view returns (bool)",
    "function CHAIN_SELECTOR() view returns (uint64)",
    "function KEEPER() view returns (address)",
  ]),
};

export type CreKeeperTarget = {
  chainName: string;
  multicall3: string;
  readBlock: "finalized" | "latest";
  keeper: string;
  adapter: string | null;
};

/** 3 calls, or 9 when the adapter address is set. */
export const creKeeperCallCount = (adapter: string | null) => (adapter ? 9 : 3);

const h = (a: string) => a as Hex;

export function creKeeperCalls(t: CreKeeperTarget): Call[] {
  const A = creKeeperReadAbi;
  const calls: Call[] = [
    { target: h(t.multicall3), callData: encodeFunctionData({ abi: A.multicall, functionName: "getCurrentBlockTimestamp" }) },
    { target: h(t.multicall3), callData: encodeFunctionData({ abi: A.multicall, functionName: "getBlockNumber" }) },
    { target: h(t.keeper), callData: encodeFunctionData({ abi: A.keeper, functionName: "preview" }) },
  ];
  if (t.adapter) {
    const a = h(t.adapter);
    for (const fn of ["lastNonce", "highestSeenNonce", "maxNonceGap", "paused", "CHAIN_SELECTOR", "KEEPER"] as const) {
      calls.push({ target: a, callData: encodeFunctionData({ abi: A.adapter, functionName: fn }) });
    }
  }
  return calls;
}

/** ASCII of a right-padded Solidity bytes32 short string. bytes32(0) is "". */
export function bytes32Text(word: Hex): string {
  const hex = word.toLowerCase().replace(/^0x/, "").replace(/(00)+$/, "");
  let out = "";
  for (let i = 0; i < hex.length; i += 2) out += String.fromCharCode(Number.parseInt(hex.slice(i, i + 2), 16));
  return out;
}

type Dec<T> = { ok: true; v: T } | { ok: false; e: string };

function dec<T>(r: CallResult | undefined, abi: readonly unknown[], fn: string): Dec<T> {
  if (!r) return { ok: false, e: "missing result" };
  if (!r.success) return { ok: false, e: "reverted" };
  if (r.returnData === "0x") return { ok: false, e: "empty return data (no contract or no such function)" };
  try {
    return { ok: true, v: decodeFunctionResult({ abi, functionName: fn, data: r.returnData } as never) as T };
  } catch (e) {
    return { ok: false, e: errorText(e) };
  }
}

export type CreKeeperRead = {
  readAt: number;
  readAtSource: "block" | "clock";
  blockNumber: string | null;
  preview: KeeperPreview | null;
  adapterState: AdapterState | null;
  errors: Record<string, string>;
  readError?: string;
};

/** Decode the reply to creKeeperCalls. `nowSeconds` is the clock fallback when the block timestamp is missing. */
export function decodeCreKeeperRead(t: CreKeeperTarget, results: CallResult[] | null, error: string | undefined, nowSeconds: number): CreKeeperRead {
  const errors: Record<string, string> = {};
  const base: CreKeeperRead = { readAt: nowSeconds, readAtSource: "clock", blockNumber: null, preview: null, adapterState: null, errors };
  if (!results) return { ...base, readError: error ?? "multicall failed" };
  const expected = creKeeperCallCount(t.adapter);
  if (results.length !== expected) return { ...base, readError: "multicall returned " + results.length + " results, expected " + expected };
  const A = creKeeperReadAbi;
  const take = <T>(key: string, d: Dec<T>): T | null => {
    if (d.ok) return d.v;
    errors[key] = d.e;
    return null;
  };
  const ts = take<bigint>("blockTimestamp", dec(results[0], A.multicall, "getCurrentBlockTimestamp"));
  const bn = take<bigint>("blockNumber", dec(results[1], A.multicall, "getBlockNumber"));
  const raw = dec<readonly [boolean, boolean, bigint, bigint, Hex, Hex]>(results[2], A.keeper, "preview");
  let preview: KeeperPreview | null = null;
  if (raw.ok) {
    preview = {
      canReport: raw.v[0], canAllocate: raw.v[1], currentDebt: raw.v[2], targetDebt: raw.v[3],
      reportSkip: bytes32Text(raw.v[4]), allocateSkip: bytes32Text(raw.v[5]),
    };
  } else errors["preview"] = raw.e;

  let adapterState: AdapterState | null = null;
  if (t.adapter) {
    const ln = take<bigint>("adapter.lastNonce", dec(results[3], A.adapter, "lastNonce"));
    const hs = take<bigint>("adapter.highestSeenNonce", dec(results[4], A.adapter, "highestSeenNonce"));
    const gap = take<bigint>("adapter.maxNonceGap", dec(results[5], A.adapter, "maxNonceGap"));
    const paused = take<boolean>("adapter.paused", dec(results[6], A.adapter, "paused"));
    const sel = take<bigint>("adapter.CHAIN_SELECTOR", dec(results[7], A.adapter, "CHAIN_SELECTOR"));
    const who = take<string>("adapter.KEEPER", dec(results[8], A.adapter, "KEEPER"));
    if (ln != null && hs != null && gap != null && paused != null && sel != null && who != null) {
      adapterState = { lastNonce: ln, highestSeenNonce: hs, maxNonceGap: gap, paused, chainSelector: sel, keeper: who };
    }
  }
  return {
    readAt: ts != null ? Number(ts) : nowSeconds,
    readAtSource: ts != null ? "block" : "clock",
    blockNumber: bn != null ? bn.toString() : null,
    preview,
    adapterState,
    errors,
  };
}
