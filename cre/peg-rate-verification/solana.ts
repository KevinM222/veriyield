/**
 * Solana Data Feeds monitor (read-only). Pure logic: no I/O, no CRE SDK (tests run under vitest).
 *
 * Where a Chainlink Solana price lives: every feed has TWO accounts in Chainlink's directory
 * (https://reference-data-directory.vercel.app/feeds-solana-mainnet.json): `contractAddress` (the OCR2
 * aggregator, owned by the OCR2 program cjg3oH…) and `transmissionsAccount` (owned by the Data Feeds
 * Store program HEvSKo…). The latest round is in the Transmissions account, which is what we read.
 *
 * Decoding. Chainlink says not to depend on the layout and to use its consumer library, but CRE's
 * QuickJS runtime cannot run the Rust crate or the Anchor-based JS SDK. So this module is a strict,
 * fail-closed port of the official reader `chainlink_solana::v2::read_feed_v2` (crates.io
 * chainlink_solana 2.0.8, src/lib.rs; layout from chainlink-solana contracts/programs/store/src/state.rs):
 *   - account owner must equal the Store program, first 8 bytes the "Transmissions" discriminator,
 *   - Borsh header (version u8, state u8, 3 pubkeys, 32-byte description, decimals u8, flagging_threshold u32,
 *     latest_round_id u32, granularity u8, live_length u32, live_cursor u32, historical_cursor u32),
 *   - version must be 2 (the Store's FEED_VERSION), live_length must be 1, latest_round_id must be > 0,
 *   - one 48-byte Transmission at offset 8 + 192: slot u64, timestamp u32, pad u32, answer i128, 2 x u64 pad.
 * Anything else is a failed check, never a guessed price. A layout change therefore alerts instead of
 * silently producing a wrong number.
 */
import type { SolanaConfig, SolanaFeedConfig } from "./config";
import { checkFreshness, rollup, scaleAnswer, toMarkdown, type CheckEntry, type Severity } from "./report";

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Decode a base58 Solana address to exactly 32 bytes; null if it is not one. */
export function base58ToBytes(s: string): Uint8Array | null {
  if (typeof s !== "string" || s.length < 32 || s.length > 44) return null;
  let n = 0n;
  for (const ch of s) {
    const i = B58.indexOf(ch);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  if (n !== 0n) return null; // does not fit in 32 bytes
  let zeros = 0;
  while (zeros < s.length && s[zeros] === "1") zeros++;
  let lead = 0;
  while (lead < 32 && out[lead] === 0) lead++;
  return lead === zeros ? out : null; // leading '1's must equal leading zero bytes
}

export const TRANSMISSIONS_DISCRIMINATOR = Uint8Array.from([96, 179, 69, 66, 128, 129, 73, 117]);
export const HEADER_SIZE = 192;
export const TRANSMISSION_SIZE = 48;
/** The Store program's FEED_VERSION (store/src/lib.rs). Other versions are refused, not guessed. */
export const SUPPORTED_FEED_VERSION = 2;

export type FeedRound = {
  version: number;
  /** Raw state byte. Informational only: see `stateNote`. */
  state: number;
  description: string;
  decimals: number;
  latestRoundId: number;
  slot: bigint;
  timestamp: number;
  answer: bigint;
};
export type FeedDecode = { ok: true; round: FeedRound } | { ok: false; error: string };

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Strict port of read_feed_v2. `owner` is the account's owner from the RPC reply. */
export function decodeTransmissions(data: Uint8Array | null | undefined, owner: Uint8Array | null | undefined, expectedOwner: Uint8Array): FeedDecode {
  try {
    if (!data || !owner) return { ok: false, error: "account missing or empty" };
    if (!sameBytes(owner, expectedOwner)) return { ok: false, error: "account owner is not the Data Feeds Store program" };
    if (data.length < 8 + HEADER_SIZE + TRANSMISSION_SIZE) return { ok: false, error: `account data too short (${data.length} bytes)` };
    if (!sameBytes(data.subarray(0, 8), TRANSMISSIONS_DISCRIMINATOR)) return { ok: false, error: "unexpected account discriminator (not a Transmissions account)" };
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let o = 8;
    const version = dv.getUint8(o);
    o += 1;
    const state = dv.getUint8(o);
    o += 1;
    o += 96; // owner, proposed_owner, writer
    let description = "";
    for (let i = 0; i < 32; i++) {
      const c = dv.getUint8(o + i);
      if (c === 0) break;
      if (c < 0x20 || c > 0x7e) return { ok: false, error: "feed description is not printable ASCII" };
      description += String.fromCharCode(c);
    }
    o += 32;
    const decimals = dv.getUint8(o);
    o += 1;
    o += 4; // flagging_threshold
    const latestRoundId = dv.getUint32(o, true);
    o += 4;
    o += 1; // granularity
    const liveLength = dv.getUint32(o, true);
    if (version !== SUPPORTED_FEED_VERSION) return { ok: false, error: `feed version ${version}, this monitor reads version ${SUPPORTED_FEED_VERSION}` };
    if (liveLength !== 1) return { ok: false, error: `feed live_length is ${liveLength}, expected 1` };
    if (latestRoundId === 0) return { ok: false, error: "feed has no rounds yet (latest_round_id is 0)" };
    const t = 8 + HEADER_SIZE;
    const slot = dv.getBigUint64(t, true);
    const timestamp = dv.getUint32(t + 8, true);
    const lo = dv.getBigUint64(t + 16, true);
    const hi = dv.getBigInt64(t + 24, true);
    const answer = (hi << 64n) | lo;
    return { ok: true, round: { version, state, description, decimals, latestRoundId, slot, timestamp, answer } };
  } catch (e) {
    return { ok: false, error: `decode failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** One account as returned by getMultipleAccountsWithOpts (null = does not exist). */
export type SolanaAccountReading = { owner: Uint8Array; data: Uint8Array; lamports?: bigint } | null;
export type SolanaReads = { accounts: SolanaAccountReading[] | null; error?: string };
export type EvmCrossReading = { ok: true; answer: bigint; updatedAt: bigint; decimals: number } | { ok: false; error: string };

const sev = (f: SolanaFeedConfig, whenAsset: Severity = "warning"): Severity => (f.kind === "stablecoin" ? "critical" : whenAsset);

/** Per-feed checks. `decoded` is one decode result per cfg.feeds entry, in order. */
export function feedChecks(f: SolanaFeedConfig, d: FeedDecode, maxAge: number, nowSeconds: number): CheckEntry[] {
  const name = (s: string) => `solana:${f.id}:${s}`;
  if (!d.ok) {
    const detail = `${f.pair} feed ${f.transmissionsAccount} could not be read: ${d.error}`;
    const failed = (s: string, severity: Severity): CheckEntry => ({ name: name(s), status: "fail", severity, detail });
    return [failed("account", "critical"), failed("identity", "critical"), failed("price", "critical"), failed("freshness", sev(f))];
  }
  const r = d.round;
  const out: CheckEntry[] = [];
  out.push({
    name: name("account"),
    status: "pass",
    severity: "critical",
    detail: `${f.pair} Transmissions account is owned by the Store program, version ${r.version}, round ${r.latestRoundId}, slot ${r.slot} (state byte ${r.state}: informational, every live Solana feed reports 1)`,
  });
  const idOk = r.description === f.pair && r.decimals === f.decimals;
  out.push({
    name: name("identity"),
    status: idOk ? "pass" : "fail",
    severity: "critical",
    detail: idOk
      ? `description "${r.description}" and ${r.decimals} decimals match the config`
      : `on-chain description "${r.description}" with ${r.decimals} decimals, config expects "${f.pair}" with ${f.decimals}: wrong account or the feed was replaced`,
  });
  const price = scaleAnswer(r.answer, r.decimals);
  const positive = price != null && price > 0;
  const inBand = positive && price! >= f.minPrice && price! <= f.maxPrice;
  out.push({
    name: name("price"),
    status: inBand ? "pass" : "fail",
    severity: positive ? sev(f) : "critical",
    detail: !positive
      ? `${f.pair} answer ${r.answer} is not a positive number`
      : `${f.pair} ${price} (band ${f.minPrice}-${f.maxPrice}${inBand ? "" : ": OUTSIDE the band"})`,
  });
  const fr = checkFreshness(r.timestamp, nowSeconds, maxAge);
  out.push({
    name: name("freshness"),
    status: fr.status,
    severity: sev(f),
    detail:
      fr.ageSeconds == null
        ? `${f.pair} round timestamp ${r.timestamp} is missing or in the future`
        : `${f.pair} updated ${fr.ageSeconds}s ago (max ${maxAge}s = ${f.heartbeatSeconds}s heartbeat + ${maxAge - f.heartbeatSeconds}s margin)`,
  });
  return out;
}

/** Solana feed vs the same pair on an EVM chain. Needs both prices; either side failing fails the check. */
export function crossCheck(cfg: SolanaConfig, c: NonNullable<SolanaConfig["crossChecks"]>[number], d: FeedDecode | undefined, evm: EvmCrossReading | undefined, nowSeconds: number): CheckEntry {
  const feed = cfg.feeds.find((x) => x.id === c.feedId)!;
  const name = `cross:${feed.id}:solana-vs-${c.chainName}`;
  const fail = (detail: string): CheckEntry => ({ name, status: "fail", severity: "warning", detail });
  if (!d || !d.ok) return fail(`Solana ${feed.pair} unreadable: ${d && !d.ok ? d.error : "no reading"}`);
  if (!evm || !evm.ok) return fail(`${c.chainName} ${feed.pair} unreadable: ${evm && !evm.ok ? evm.error : "no reading"}`);
  if (evm.decimals !== c.decimals) return fail(`${c.chainName} feed decimals ${evm.decimals}, config expects ${c.decimals}`);
  const evmMargin = cfg.crossCheckStalenessMarginSeconds ?? cfg.stalenessMarginSeconds;
  const evmMaxAge = c.heartbeatSeconds + evmMargin;
  const evmAge = checkFreshness(evm.updatedAt, nowSeconds, evmMaxAge);
  if (evmAge.status !== "pass") return fail(`${c.chainName} ${feed.pair} is stale or invalid (${evmAge.ageSeconds ?? "n/a"}s old, max ${evmMaxAge}s)`);
  const sol = scaleAnswer(d.round.answer, d.round.decimals);
  const eth = scaleAnswer(evm.answer, evm.decimals);
  if (sol == null || eth == null || sol <= 0 || eth <= 0) return fail(`non-positive price (solana ${sol}, ${c.chainName} ${eth})`);
  const bps = (Math.abs(sol - eth) / eth) * 10_000;
  const critical = c.criticalDeviationBps !== undefined && bps > c.criticalDeviationBps;
  const bad = bps > c.warnDeviationBps;
  return {
    name,
    status: bad ? "fail" : "pass",
    severity: critical ? "critical" : "warning",
    detail: `${feed.pair}: Solana ${sol} vs ${c.chainName} ${eth}, differ by ${bps.toFixed(2)} bps (warn above ${c.warnDeviationBps}${c.criticalDeviationBps !== undefined ? `, critical above ${c.criticalDeviationBps}` : ""}); the ${c.chainName} feed updates every ${c.heartbeatSeconds}s or on a deviation, so a gap up to its deviation threshold is normal`,
  };
}

export function solanaChecks(cfg: SolanaConfig, reads: SolanaReads, evm: (EvmCrossReading | undefined)[], nowSeconds: number): { checks: CheckEntry[]; decoded: FeedDecode[] } {
  const owner = base58ToBytes(cfg.storeProgram);
  const decoded: FeedDecode[] = cfg.feeds.map((f, i) => {
    if (!owner) return { ok: false, error: `storeProgram ${cfg.storeProgram} is not a valid address` };
    if (!reads.accounts) return { ok: false, error: `Solana read failed: ${reads.error ?? "unknown error"}` };
    const a = reads.accounts[i];
    return decodeTransmissions(a?.data, a?.owner, owner);
  });
  const checks: CheckEntry[] = [];
  cfg.feeds.forEach((f, i) => checks.push(...feedChecks(f, decoded[i]!, f.heartbeatSeconds + cfg.stalenessMarginSeconds, nowSeconds)));
  (cfg.crossChecks ?? []).forEach((c, i) => checks.push(crossCheck(cfg, c, decoded[cfg.feeds.findIndex((f) => f.id === c.feedId)], evm[i], nowSeconds)));
  return { checks, decoded };
}

export function buildSolanaReport(cfg: SolanaConfig, reads: SolanaReads, evm: (EvmCrossReading | undefined)[], nowSeconds: number) {
  const { checks, decoded } = solanaChecks(cfg, reads, evm, nowSeconds);
  const r = rollup(checks);
  const feeds = cfg.feeds.map((f, i) => {
    const d = decoded[i]!;
    if (!d.ok) return { id: f.id, pair: f.pair, ok: false as const, error: d.error };
    const price = scaleAnswer(d.round.answer, d.round.decimals);
    const age = checkFreshness(d.round.timestamp, nowSeconds, f.heartbeatSeconds + cfg.stalenessMarginSeconds).ageSeconds;
    return { id: f.id, pair: f.pair, ok: true as const, price, ageSeconds: age, round: d.round.latestRoundId, slot: d.round.slot.toString() };
  });
  return { ...r, checks, feeds, markdown: toMarkdown("VeriYield Solana Data Feeds", checks, r) };
}

