/**
 * Rebuild closed 4h ETH/USD bars from Chainlink round history.
 * Each bar close is the last valid round at or before the bar boundary.
 */
import { lastClosedBarStart } from './smaTrend.js';

const PROXY_ABI = [
  { type: 'function', name: 'latestRoundData', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint80' }, { type: 'int256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint80' }] },
  { type: 'function', name: 'getRoundData', stateMutability: 'view', inputs: [{ type: 'uint80' }], outputs: [{ type: 'uint80' }, { type: 'int256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint80' }] },
  { type: 'function', name: 'phaseId', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint16' }] },
  { type: 'function', name: 'phaseAggregators', stateMutability: 'view', inputs: [{ type: 'uint16' }], outputs: [{ type: 'address' }] },
];

const PHASE_SHIFT = 64n;
const AGG_MASK = (1n << PHASE_SHIFT) - 1n;
export const BACKFILL_SOURCE = 'chainlink-backfill';
export const DEFAULT_BACKFILL_CALLS = 1_500;

function validRound(round) {
  if (!round) return false;
  const answer = BigInt(round.answer ?? round[1] ?? 0);
  const updatedAt = Number(round.updatedAt ?? round[3] ?? 0);
  return answer > 0n && updatedAt > 0;
}

function asRound(raw) {
  return {
    roundId: BigInt(raw.roundId ?? raw[0]),
    answer: BigInt(raw.answer ?? raw[1]),
    updatedAt: Number(raw.updatedAt ?? raw[3]),
  };
}

async function readRound(client, feed, roundId) {
  const raw = await client.readContract({
    address: feed,
    abi: PROXY_ABI,
    functionName: 'getRoundData',
    args: [roundId],
  });
  return asRound(raw);
}

async function previousPhaseRoundId(client, feed, phase) {
  if (phase <= 0) return null;
  const aggregator = await client.readContract({
    address: feed,
    abi: PROXY_ABI,
    functionName: 'phaseAggregators',
    args: [phase],
  });
  if (!aggregator || /^0x0{40}$/i.test(aggregator)) return null;
  const latest = await client.readContract({
    address: aggregator,
    abi: PROXY_ABI,
    functionName: 'latestRoundData',
  });
  const aggRound = BigInt(latest[0]) & AGG_MASK;
  if (aggRound === 0n) return null;
  return (BigInt(phase) << PHASE_SHIFT) | aggRound;
}

/** Walk proxy rounds backward. Bounded by maxCalls. Skips invalid or zero rounds. */
export async function walkRoundHistory(client, feed, { maxCalls = DEFAULT_BACKFILL_CALLS, oldestUpdatedAt = 0 } = {}) {
  const latestRaw = await client.readContract({ address: feed, abi: PROXY_ABI, functionName: 'latestRoundData' });
  let calls = 1;
  const rounds = [];
  let roundId = BigInt(latestRaw[0]);
  let phase = Number(roundId >> PHASE_SHIFT);
  if (validRound(latestRaw)) rounds.push(asRound(latestRaw));

  while (calls < maxCalls) {
    const agg = roundId & AGG_MASK;
    if (agg > 1n) {
      roundId -= 1n;
    } else {
      phase -= 1;
      const prev = await previousPhaseRoundId(client, feed, phase);
      calls += 2;
      if (prev == null) break;
      roundId = prev;
    }
    let round;
    try {
      round = await readRound(client, feed, roundId);
      calls += 1;
    } catch {
      calls += 1;
      continue;
    }
    if (!validRound(round)) continue;
    rounds.push(round);
    if (round.updatedAt <= oldestUpdatedAt) break;
  }
  rounds.sort((a, b) => a.updatedAt - b.updatedAt || (a.roundId < b.roundId ? -1 : 1));
  return { rounds, calls };
}

export function closesFromRounds(rounds, { now, barSeconds = 14_400, count = 18 } = {}) {
  const lastStart = lastClosedBarStart(now, barSeconds);
  const closes = [];
  const bars = [];
  for (let i = count - 1; i >= 0; i--) {
    const start = lastStart - i * barSeconds;
    const boundary = start + barSeconds;
    let chosen = null;
    for (const round of rounds) {
      if (round.updatedAt <= boundary) chosen = round;
      else break;
    }
    if (!chosen) return { ok: false, closes: [], bars: [], sources: [] };
    closes.push(Number(chosen.answer) / 1e8);
    bars.push(start);
  }
  return {
    ok: closes.length === count,
    closes,
    bars,
    sources: closes.map(() => BACKFILL_SOURCE),
  };
}

export async function backfillCloses(client, feed, { now, barSeconds = 14_400, count = 18, maxCalls = DEFAULT_BACKFILL_CALLS } = {}) {
  const lastStart = lastClosedBarStart(now, barSeconds);
  const oldestBoundary = lastStart - (count - 1) * barSeconds + barSeconds;
  const history = await walkRoundHistory(client, feed, { maxCalls, oldestUpdatedAt: oldestBoundary - barSeconds });
  const built = closesFromRounds(history.rounds, { now, barSeconds, count });
  return { ...built, calls: history.calls, rounds: history.rounds.length };
}
