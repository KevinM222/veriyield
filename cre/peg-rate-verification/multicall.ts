/**
 * Multicall3 batching (pure; viem only). CRE caps EVM reads at 15 per execution
 * (`cre workflow limits export` → ChainRead.CallLimit), so each chain's reads are one
 * `aggregate3` call with allowFailure=true: one bad feed cannot hide the others.
 * Multicall3 is deployed at the same address on every chain used here
 * (https://github.com/mds1/multicall3; code presence checked on each chain's public RPC).
 */
import { type Hex, decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";

export const multicall3Abi = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
]);

export const aggregatorV3Abi = parseAbi([
  "function decimals() view returns (uint8)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);

export const aaveDataProviderAbi = parseAbi([
  "function getReserveData(address asset) view returns (uint256 unbacked, uint256 accruedToTreasuryScaled, uint256 totalAToken, uint256 totalStableDebt, uint256 totalVariableDebt, uint256 liquidityRate, uint256 variableBorrowRate, uint256 stableBorrowRate, uint256 averageStableBorrowRate, uint256 liquidityIndex, uint256 variableBorrowIndex, uint40 lastUpdateTimestamp)",
]);

export type Call = { target: `0x${string}`; callData: Hex };
export type CallResult = { success: boolean; returnData: Hex };

export type Failure = { ok: false; error: string };
export type FeedReading = { ok: true; answer: bigint; startedAt: bigint; updatedAt: bigint; decimals: number } | Failure;
export type SequencerReading = { ok: true; answer: bigint; startedAt: bigint } | Failure;
export type AaveReading = { ok: true; liquidityRate: bigint } | Failure;

export const errorText = (e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  // Keep details short: CRE log lines are capped at 1kb.
  const first = msg.split("\n")[0] ?? msg;
  // viem's message for an empty eth_call result; say what it usually means.
  if (first.startsWith("Cannot decode zero data")) return "empty return data (no contract at address?)";
  return first.length > 160 ? `${first.slice(0, 157)}...` : first;
};

export function encodeAggregate3(calls: Call[]): Hex {
  return encodeFunctionData({
    abi: multicall3Abi,
    functionName: "aggregate3",
    args: [calls.map((c) => ({ target: c.target, allowFailure: true, callData: c.callData }))],
  });
}

export function decodeAggregate3(data: Hex, expected: number): CallResult[] {
  const results = decodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", data }) as readonly CallResult[];
  if (results.length !== expected) {
    throw new Error(`multicall returned ${results.length} results, expected ${expected}`);
  }
  return results.map((r) => ({ success: r.success, returnData: r.returnData }));
}

export const latestRoundDataCall = (feed: `0x${string}`): Call => ({
  target: feed,
  callData: encodeFunctionData({ abi: aggregatorV3Abi, functionName: "latestRoundData" }),
});
export const decimalsCall = (feed: `0x${string}`): Call => ({
  target: feed,
  callData: encodeFunctionData({ abi: aggregatorV3Abi, functionName: "decimals" }),
});
export const reserveDataCall = (provider: `0x${string}`, asset: `0x${string}`): Call => ({
  target: provider,
  callData: encodeFunctionData({ abi: aaveDataProviderAbi, functionName: "getReserveData", args: [asset] }),
});

function decodeRound(r: CallResult | undefined) {
  if (!r) throw new Error("missing result");
  if (!r.success) throw new Error("call reverted");
  if (r.returnData === "0x") throw new Error("empty return data (no contract at address?)");
  const [, answer, startedAt, updatedAt] = decodeFunctionResult({
    abi: aggregatorV3Abi,
    functionName: "latestRoundData",
    data: r.returnData,
  });
  return { answer, startedAt, updatedAt };
}

export function decodeFeed(round: CallResult | undefined, decimals: CallResult | undefined): FeedReading {
  try {
    const r = decodeRound(round);
    if (!decimals) throw new Error("missing decimals result");
    if (!decimals.success) throw new Error("decimals() reverted");
    if (decimals.returnData === "0x") throw new Error("decimals() returned no data");
    const d = decodeFunctionResult({ abi: aggregatorV3Abi, functionName: "decimals", data: decimals.returnData });
    return { ok: true, ...r, decimals: Number(d) };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

export function decodeSequencer(round: CallResult | undefined): SequencerReading {
  try {
    const r = decodeRound(round);
    return { ok: true, answer: r.answer, startedAt: r.startedAt };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

export function decodeAave(r: CallResult | undefined): AaveReading {
  try {
    if (!r) throw new Error("missing result");
    if (!r.success) throw new Error("getReserveData reverted");
    if (r.returnData === "0x") throw new Error("empty return data (no contract at address?)");
    const out = decodeFunctionResult({ abi: aaveDataProviderAbi, functionName: "getReserveData", data: r.returnData });
    // viem returns multi-output results as tuples: liquidityRate is index 5.
    return { ok: true, liquidityRate: out[5] };
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
}

export const failure = (e: unknown): Failure => ({ ok: false, error: errorText(e) });
