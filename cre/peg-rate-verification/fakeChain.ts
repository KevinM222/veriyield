/**
 * An in-memory fake chain used by BOTH the vitest tests of the live harness and the bun parity test against the
 * CRE handler (handler_spec.ts). Test support only: no network, no CRE SDK. One function answers every read the
 * three profiles make, so feeding it to both paths proves they produce identical reports.
 *
 * Times are relative to `now` so any clock works: mainnet feeds updated 30 s ago, Sepolia feed/flow data from the
 * captured Base Sepolia fixtures (retimed by the caller's `now`), Solana round 55 s old with the real captured bytes.
 */
import { bytesToHex, decodeFunctionData, encodeFunctionResult, type Hex } from "viem";
import { configSchema } from "./config";
import simulationJson from "./config.simulation.json";
import solanaJson from "./config.solana.json";
import { aggregate3Reply, flowResults, govResults, liveResults } from "./fixtures.sepolia";
import { isV2Call, liveV2State, v2Reply, type V2State } from "./fixtures.v2";
import { EVM_REAL, REAL_DATA, realAccount } from "./fixtures.solana";
import { aaveDataProviderAbi, aggregatorV3Abi, multicall3Abi, type CallResult } from "./multicall";
import { RAY } from "./report";
import type { Block, Transport } from "./live";
import type { SolanaAccountReading } from "./solana";

const monitorCfg = configSchema.parse(JSON.parse(JSON.stringify(simulationJson))).monitor!;
const solanaCfg = configSchema.parse(JSON.parse(JSON.stringify(solanaJson))).solana!;

const DEFAULT: Record<string, number> = { "USDC/USD": 1.0, "ETH/USD": 3000, "MATIC/USD": 0.25, "POL/USD": 0.25, "AVAX/USD": 30 };

export type FakeOptions = {
  /** Unix seconds the fake pretends it is (mainnet/Solana data is timed relative to it). */
  now: number;
  /** chain id -> pair -> price overrides for the mainnet profile. */
  prices?: Record<string, Record<string, number>>;
  /** Same shape: prices returned when the read block is `latest` (default: same as `prices`). */
  latestPrices?: Record<string, Record<string, number>>;
  /** Chain names (CRE names) whose reads throw this message. */
  down?: Record<string, string>;
  /** Replace the Solana feed account bytes (default: real capture, retimed to now - 55). */
  solanaData?: Uint8Array;
  /** Replace the Solana account owner. */
  solanaOwner?: Uint8Array;
  solanaError?: string;
  /** Sepolia sub-results overrides (see fixtures.sepolia). */
  sepolia?: ReturnType<typeof liveResults>;
  /** v2 vault state (fixtures.v2); default is the live v2 state retimed to `now`. */
  v2?: V2State;
};

export type Seen = { chain: string; to: string; block: Block; subcalls: number };

/** Real Solana account bytes with the round timestamp set to `ts` (u32 LE at offset 8 + 192 + 8). */
export function solanaDataAt(ts: number): Uint8Array {
  const d = Uint8Array.from(REAL_DATA);
  new DataView(d.buffer).setUint32(8 + 192 + 8, ts, true);
  return d;
}

export function fakeChain(o: FakeOptions) {
  const seen: Seen[] = [];
  const evm = (chainName: string, to: string, data: Hex, block: Block): Hex => {
    if (o.down?.[chainName]) throw new Error(o.down[chainName]);
    const calls = decodeFunctionData({ abi: multicall3Abi, data }).args[0];
    seen.push({ chain: chainName, to: to.toLowerCase(), block, subcalls: calls.length });
    const chain = monitorCfg.chains.find((c) => c.chainName === chainName);
    // --- Solana cross-check feed on the Ethereum chain (2 sub-calls on a feed that is not in the mainnet list)
    const crossFeed = solanaCfg.crossChecks?.[0]?.feed.toLowerCase();
    if (calls.length === 2 && calls.every((c) => c.target.toLowerCase() === crossFeed)) {
      const results = calls.map((c): CallResult =>
        c.callData.slice(0, 10) === "0x313ce567"
          ? { success: true, returnData: encodeFunctionResult({ abi: aggregatorV3Abi, functionName: "decimals", result: EVM_REAL.ok ? EVM_REAL.decimals : 8 }) }
          : { success: true, returnData: encodeFunctionResult({ abi: aggregatorV3Abi, functionName: "latestRoundData", result: [1n, EVM_REAL.ok ? EVM_REAL.answer : 0n, 0n, BigInt(o.now - 100), 1n] }) },
      );
      return aggregate3Reply(results);
    }
    // --- Sepolia v2 vault: ONE multicall, answered by the ABI-driven fake (fixtures.v2)
    if (chainName === "ethereum-testnet-sepolia-base-1" && isV2Call(calls)) return v2Reply(calls, o.v2 ?? liveV2State(o.now));
    // --- Sepolia vault: three multicalls told apart by size (14 vault/feed, 31 governance, 13 flow)
    if (chainName === "ethereum-testnet-sepolia-base-1") {
      const n = calls.length;
      return aggregate3Reply(n === 14 ? (o.sepolia ?? liveResults()) : n === 31 ? govResults() : flowResults());
    }
    // --- Mainnet monitor chain
    if (!chain) throw new Error(`fake chain has no data for ${chainName}`);
    const byAddr = new Map<string, number>();
    for (const f of chain.feeds) byAddr.set(f.address.toLowerCase(), (block === "latest" ? o.latestPrices?.[chain.id]?.[f.pair] : undefined) ?? o.prices?.[chain.id]?.[f.pair] ?? DEFAULT[f.pair] ?? 1);
    const known = new Set([...chain.feeds.map((f) => f.address.toLowerCase()), chain.sequencerUptimeFeed?.toLowerCase(), chain.aave?.dataProvider.toLowerCase()]);
    const results = calls.map((c): CallResult => {
      const target = c.target.toLowerCase();
      const fn = c.callData.slice(0, 10);
      // A wrong address is an account with no code: the call "succeeds" with empty return data (what Multicall3 reports).
      if (!known.has(target)) return { success: true, returnData: "0x" };
      if (fn === "0x313ce567") return { success: true, returnData: encodeFunctionResult({ abi: aggregatorV3Abi, functionName: "decimals", result: 8 }) };
      if (fn === "0xfeaf968c") {
        const isSeq = target === chain.sequencerUptimeFeed?.toLowerCase();
        const answer = isSeq ? 0n : BigInt(Math.round(byAddr.get(target)! * 1e8));
        const startedAt = BigInt(o.now - (isSeq ? 100_000 : 30));
        return { success: true, returnData: encodeFunctionResult({ abi: aggregatorV3Abi, functionName: "latestRoundData", result: [1n, answer, startedAt, BigInt(o.now - 30), 1n] }) };
      }
      return { success: true, returnData: encodeFunctionResult({ abi: aaveDataProviderAbi, functionName: "getReserveData", result: [0n, 0n, 0n, 0n, 0n, RAY / 20n, 0n, 0n, 0n, RAY, RAY, o.now] }) };
    });
    return aggregate3Reply(results);
  };
  const solana = (): SolanaAccountReading[] => {
    if (o.solanaError) throw new Error(o.solanaError);
    const base = realAccount({ data: o.solanaData ?? solanaDataAt(o.now - 55) });
    return [o.solanaOwner ? { ...base!, owner: o.solanaOwner } : base];
  };
  const transport: Transport = {
    async evmCall(chainName, to, data, block) {
      return evm(chainName, to, data, block);
    },
    async solanaAccounts() {
      return solana();
    },
  };
  return { transport, evm, solana, seen, bytesToHex };
}
