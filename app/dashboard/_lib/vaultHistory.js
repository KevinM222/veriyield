/** Two observations at least this far apart are a realized window. Matches the checkpoint spacing. */
export const MIN_HISTORY_SECONDS = 12 * 60 * 60;

/** Base Sepolia is about 0.2s per block. The label uses the block timestamp, not this estimate. */
export const BLOCKS_PER_SECOND = 5n;

export const HISTORY_OFFSETS_SECONDS = [
  0,
  12 * 60 * 60,
  24 * 60 * 60,
  7 * 24 * 60 * 60,
  30 * 24 * 60 * 60,
];

export const NOT_ENOUGH_HISTORY = "Realized vault return: not enough price-per-share history.";
export const HISTORY_UNREADABLE = "Realized vault return: price-per-share history could not be read.";
export const HISTORY_LOADING = "Realized vault return …";

export const SAMPLE_CAPTION = "Hypothetical sample data. Not past or future results, not account performance, and not a vault return.";
export const LIVE_SERIES_CAPTION = "Read from the vault over this window. Not account performance, and not the Aave supply rate.";

export function historyBlockNumbers(head, offsets = HISTORY_OFFSETS_SECONDS) {
  if (typeof head !== "bigint" || head < 0n) return [];
  const numbers = [];
  for (const seconds of offsets) {
    const back = BigInt(seconds) * BLOCKS_PER_SECOND;
    const number = head > back ? head - back : 0n;
    if (!numbers.includes(number)) numbers.push(number);
  }
  return numbers;
}

export function formatShareReturn(thenPps, nowPps) {
  if (typeof thenPps !== "bigint" || typeof nowPps !== "bigint" || thenPps <= 0n || nowPps < 0n) return null;
  const delta = nowPps - thenPps;
  const negative = delta < 0n;
  const abs = negative ? -delta : delta;
  const hundredths = (abs * 10_000n) / thenPps;
  if (hundredths === 0n) return "0.00%";
  const whole = hundredths / 100n;
  const frac = (hundredths % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}${whole.toString()}.${frac}%`;
}

export function formatHistoryAge(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n < 60) return "less than a minute";
  if (n < 3600) {
    const minutes = Math.floor(n / 60);
    return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  }
  if (n < 86400) {
    const hours = Math.floor(n / 3600);
    return `${hours} hour${hours === 1 ? "" : "s"}`;
  }
  const days = Math.floor(n / 86400);
  return `${days} day${days === 1 ? "" : "s"}`;
}

function pointTime(timestamp) {
  const date = new Date(Number(timestamp) * 1000);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 16).replace("T", " ");
}

/**
 * Keep points whose timestamps are real and unique. A flat price is kept.
 * Fewer than two points, or a window under 12 hours, is not a series.
 */
export function buildPriceSeries(samples) {
  const points = [];
  const seen = new Set();
  for (const sample of samples || []) {
    if (!sample || typeof sample.pps !== "bigint" || typeof sample.timestamp !== "bigint") continue;
    if (sample.pps < 0n || sample.timestamp < 0n) continue;
    const key = sample.timestamp.toString();
    if (seen.has(key)) continue;
    seen.add(key);
    const label = pointTime(sample.timestamp);
    const value = Number(sample.pps) / 1_000_000;
    if (!label || !Number.isFinite(value)) continue;
    points.push({ timestamp: sample.timestamp, pps: sample.pps, label, value });
  }
  points.sort((left, right) => (left.timestamp < right.timestamp ? -1 : left.timestamp > right.timestamp ? 1 : 0));
  if (points.length < 2) return { status: "short", points, elapsed: 0n };
  const elapsed = points[points.length - 1].timestamp - points[0].timestamp;
  if (elapsed < BigInt(MIN_HISTORY_SECONDS)) return { status: "short", points, elapsed };
  return { status: "live", points, elapsed };
}

export function formatRealizedReturn(series) {
  if (!series || series.status !== "live") {
    return series?.status === "unavailable" ? HISTORY_UNREADABLE : NOT_ENOUGH_HISTORY;
  }
  const oldest = series.points[0];
  const newest = series.points[series.points.length - 1];
  const percent = formatShareReturn(oldest.pps, newest.pps);
  const age = formatHistoryAge(series.elapsed);
  if (!percent || !age) return NOT_ENOUGH_HISTORY;
  return `Realized vault return ${percent} over ${age} (price per share). Not the Aave supply rate.`;
}

export function performanceView({ enabled, status, series }) {
  if (!enabled) {
    return { mode: "sample", title: "Illustrative sample (30d) — not account performance", caption: SAMPLE_CAPTION, points: [] };
  }
  if (status === "loading") {
    return {
      mode: "sample",
      title: "Illustrative sample (30d) — not account performance",
      caption: `${SAMPLE_CAPTION} Reading price-per-share history…`,
      points: [],
    };
  }
  if (series?.status === "live") {
    return {
      mode: "live",
      title: "Vault price per share",
      caption: LIVE_SERIES_CAPTION,
      points: series.points,
      returnText: formatRealizedReturn(series),
    };
  }
  const why = status === "unavailable" ? HISTORY_UNREADABLE : NOT_ENOUGH_HISTORY;
  return {
    mode: "sample",
    title: "Illustrative sample (30d) — not account performance",
    caption: `${SAMPLE_CAPTION} ${why}`,
    points: [],
    returnText: why,
  };
}
