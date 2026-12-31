/**
 * Rebuild closed 4h ETH/USD bars from Chainlink round history.
 * Each bar close is the last valid round at or before the bar boundary.
 * A round read that still fails after retries marks the history incomplete.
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
const READ_RETRIES = 3;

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

async function readWithRetry(fn, retries = READ_RETRIES) {
  let last = null;
  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
    }
  }
  const err = new Error(last instanceof Error ? last.message.split('\n')[0] : String(last ?? 'round read failed'));
  err.code = 'BARS_INCOMPLETE';
  throw err;
}

async function readRound(client, feed, roundId) {
  const raw = await readWithRetry(() => client.readContract({
    address: feed,
    abi: PROXY_ABI,
    functionName: 'getRoundData',
    args: [roundId],
  }));
  return asRound(raw);
}

async function previousPhaseRoundId(client, feed, phase) {
  if (phase <= 0) return null;
  const aggregator = await readWithRetry(() => client.readContract({
    address: feed,
    abi: PROXY_ABI,
    functionName: 'phaseAggregators',
    args: [phase],
  }));
  if (!aggregator || /^0x0{40}$/i.test(aggregator)) return null;
  const latest = await readWithRetry(() => client.readContract({
    address: aggregator,
    abi: PROXY_ABI,
    functionName: 'latestRoundData',
  }));
  const aggRound = BigInt(latest[0]) & AGG_MASK;
  if (aggRound === 0n) return null;
  return (BigInt(phase) << PHASE_SHIFT) | aggRound;
}

/** Walk proxy rounds backward. Bounded by maxCalls. A failed read fails the walk. */
export async function walkRoundHistory(client, feed, { maxCalls = DEFAULT_BACKFILL_CALLS, oldestUpdatedAt = 0 } = {}) {
  const latestRaw = await readWithRetry(() => client.readContract({ address: feed, abi: PROXY_ABI, functionName: 'latestRoundData' }));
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
    const round = await readRound(client, feed, roundId);
    calls += 1;
    if (!validRound(round)) continue;
    rounds.push(round);
    if (round.updatedAt <= oldestUpdatedAt) break;
  }
  rounds.sort((a, b) => a.updatedAt - b.updatedAt || (a.roundId < b.roundId ? -1 : 1));
  return { ok: true, rounds, calls };
}

export function closesFromRounds(rounds, { now, barSeconds = 14_400, count = 18, fromBar = null } = {}) {
  const lastStart = lastClosedBarStart(now, barSeconds);
  const firstStart = fromBar == null ? lastStart - (count - 1) * barSeconds : fromBar;
  const closes = [];
  const bars = [];
  for (let start = firstStart; start <= lastStart; start += barSeconds) {
    const boundary = start + barSeconds;
    let chosen = null;
    for (const round of rounds) {
      if (round.updatedAt <= boundary) chosen = round;
      else break;
    }
    if (!chosen) return { ok: false, closes: [], bars: [], sources: [], code: 'BARS_INCOMPLETE' };
    closes.push(Number(chosen.answer) / 1e8);
    bars.push(start);
  }
  return {
    ok: closes.length > 0,
    closes,
    bars,
    sources: closes.map(() => BACKFILL_SOURCE),
  };
}

export function barsHaveGaps(closeBars, barSeconds) {
  if (!Array.isArray(closeBars) || closeBars.length === 0) return true;
  for (let i = 1; i < closeBars.length; i++) {
    if (Number(closeBars[i]) !== Number(closeBars[i - 1]) + barSeconds) return true;
  }
  return false;
}

export async function backfillCloses(client, feed, { now, barSeconds = 14_400, count = 18, maxCalls = DEFAULT_BACKFILL_CALLS } = {}) {
  const lastStart = lastClosedBarStart(now, barSeconds);
  const oldestBoundary = lastStart - (count - 1) * barSeconds;
  try {
    const history = await walkRoundHistory(client, feed, { maxCalls, oldestUpdatedAt: oldestBoundary });
    const built = closesFromRounds(history.rounds, { now, barSeconds, count });
    return { ...built, calls: history.calls, rounds: history.rounds.length };
  } catch (e) {
    return { ok: false, code: 'BARS_INCOMPLETE', closes: [], bars: [], sources: [], detail: e instanceof Error ? e.message : String(e), calls: 0 };
  }
}

/** Fetch only rounds newer than the last stored bar boundary. */
export async function extendCloses(client, feed, state, { now, barSeconds = 14_400, maxCalls = DEFAULT_BACKFILL_CALLS } = {}) {
  const lastStart = lastClosedBarStart(now, barSeconds);
  const stored = state.closeBars ?? [];
  const lastStored = Number(stored[stored.length - 1]);
  if (!Number.isFinite(lastStored) || lastStored >= lastStart) {
    return { ok: true, closes: [], bars: [], sources: [], calls: 0 };
  }
  try {
    const history = await walkRoundHistory(client, feed, { maxCalls, oldestUpdatedAt: lastStored + barSeconds });
    const built = closesFromRounds(history.rounds, { now, barSeconds, fromBar: lastStored + barSeconds });
    return { ...built, calls: history.calls };
  } catch (e) {
    return { ok: false, code: 'BARS_INCOMPLETE', closes: [], bars: [], sources: [], detail: e instanceof Error ? e.message : String(e), calls: 0 };
  }
}
