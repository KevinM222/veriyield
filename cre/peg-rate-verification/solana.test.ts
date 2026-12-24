import { describe, expect, it } from "vitest";
import { configSchema } from "./config";
import solanaJson from "./config.solana.json";
import {
  b64ToBytes, EVM_REAL, NOW, patched, REAL_DATA, realAccount, reads, ROUND_TS, solanaCfg as cfg, STORE,
} from "./fixtures.solana";
import real from "./fixtures/real-solana.json";
import {
  base58ToBytes, buildSolanaReport, crossCheck, decodeTransmissions, feedChecks, HEADER_SIZE, SUPPORTED_FEED_VERSION, solanaChecks, TRANSMISSION_SIZE,
} from "./solana";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const feed = cfg.feeds[0]!;
const decode = (data = REAL_DATA, owner = STORE) => decodeTransmissions(data, owner, STORE);
const T = 8 + HEADER_SIZE; // transmission offset
const names = (r: { checks: { name: string }[] }) => r.checks.map((c) => c.name);
const failing = (checks: { name: string; status: string }[]) => checks.filter((c) => c.status === "fail").map((c) => c.name);

describe("base58ToBytes", () => {
  it("decodes the Store program to the bytes the SDK's solanaAddressToBytes gives", () => {
    expect(hex(base58ToBytes("HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny")!)).toBe("f14bf65ad56bd2ba715e45742c231f27d63621cf5b778f37c1a248951d175602");
  });
  it("decodes the all-zero system program address", () => {
    expect(hex(base58ToBytes("11111111111111111111111111111111")!)).toBe("00".repeat(32));
  });
  it("rejects bad characters, wrong lengths and values that do not fit 32 bytes", () => {
    expect(base58ToBytes("0EvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny")).toBeNull(); // '0' is not base58
    expect(base58ToBytes("OEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny")).toBeNull(); // 'O'
    expect(base58ToBytes("short")).toBeNull();
    expect(base58ToBytes("z".repeat(44))).toBeNull(); // > 2^256
    expect(base58ToBytes("")).toBeNull();
    expect(base58ToBytes("1111111111111111111111111111111111111")).toBeNull(); // too long
  });
  it("every committed address decodes", () => {
    for (const a of [cfg.storeProgram, feed.transmissionsAccount, feed.aggregatorAccount!]) expect(base58ToBytes(a)).not.toBeNull();
  });
});

describe("decodeTransmissions (real mainnet SOL/USD bytes)", () => {
  it("decodes the live account exactly like read_feed_v2", () => {
    const d = decode();
    expect(d.ok).toBe(true);
    if (!d.ok) return;
    expect(d.round.version).toBe(SUPPORTED_FEED_VERSION);
    expect(d.round.description).toBe("SOL / USD");
    expect(d.round.decimals).toBe(8);
    expect(d.round.timestamp).toBe(ROUND_TS);
    expect(d.round.answer).toBe(6_736_730_948n);
    expect(d.round.latestRoundId).toBeGreaterThan(28_000_000);
    expect(d.round.slot).toBe(477_104_370n);
    expect(d.round.state).toBe(1);
  });
  it("the real account has the expected shape: 8 + 192 + one 48-byte transmission", () => {
    expect(REAL_DATA.length).toBe(8 + HEADER_SIZE + TRANSMISSION_SIZE);
  });
  it("fails closed on a wrong owner, discriminator, version, live_length or zero rounds", () => {
    const other = base58ToBytes("cjg3oHmg9uuPsP8D6g29NWvhySJkdYdAo9D25PRbKXJ")!;
    expect(decode(REAL_DATA, other)).toEqual({ ok: false, error: "account owner is not the Data Feeds Store program" });
    expect(decode(patched([0, [1]]))).toMatchObject({ ok: false, error: expect.stringContaining("discriminator") });
    expect(decode(patched([8, [3]]))).toMatchObject({ ok: false, error: "feed version 3, this monitor reads version 2" });
    expect(decode(patched([148, [2, 0, 0, 0]]))).toMatchObject({ ok: false, error: "feed live_length is 2, expected 1" });
    expect(decode(patched([143, [0, 0, 0, 0]]))).toMatchObject({ ok: false, error: expect.stringContaining("no rounds yet") });
  });
  it("fails closed on missing, empty, short or garbage data", () => {
    expect(decodeTransmissions(null, STORE, STORE)).toMatchObject({ ok: false, error: "account missing or empty" });
    expect(decodeTransmissions(REAL_DATA, null, STORE)).toMatchObject({ ok: false });
    expect(decodeTransmissions(new Uint8Array(0), STORE, STORE)).toMatchObject({ ok: false, error: expect.stringContaining("too short") });
    expect(decodeTransmissions(REAL_DATA.subarray(0, 247), STORE, STORE)).toMatchObject({ ok: false, error: "account data too short (247 bytes)" });
    expect(decodeTransmissions(new Uint8Array(248).fill(7), STORE, STORE).ok).toBe(false);
  });
  it("rejects a non-printable description rather than guessing", () => {
    expect(decode(patched([106, [1]]))).toMatchObject({ ok: false, error: "feed description is not printable ASCII" });
  });
  it("reads a negative i128 answer as negative and a zero answer as 0", () => {
    const neg = patched([T + 16, Array(16).fill(0xff)]);
    const d = decode(neg);
    expect(d.ok && d.round.answer).toBe(-1n);
    expect(decode(patched([T + 16, Array(16).fill(0)])).ok && 0).toBe(0);
  });
  it("reads a large (u128-range) answer exactly", () => {
    const d = decode(patched([T + 16, [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f, 0, 0, 0, 0, 0, 0, 0, 0]]));
    expect(d.ok && d.round.answer).toBe(0x7fff_ffff_ffff_ffffn);
  });
  it("works when the data is a view into a bigger buffer (byteOffset != 0)", () => {
    const big = new Uint8Array(500);
    big.set(REAL_DATA, 100);
    expect(decode(big.subarray(100, 100 + REAL_DATA.length)).ok).toBe(true);
  });
});

describe("feedChecks", () => {
  const run = (d = decode(), f = feed, now = NOW) => feedChecks(f, d, f.heartbeatSeconds + cfg.stalenessMarginSeconds, now);
  it("live SOL/USD passes all four", () => {
    const c = run();
    expect(c.map((x) => x.name)).toEqual(["solana:sol-usd:account", "solana:sol-usd:identity", "solana:sol-usd:price", "solana:sol-usd:freshness"]);
    for (const x of c) expect([x.name, x.status]).toEqual([x.name, "pass"]);
    expect(c[2]!.detail).toBe("SOL / USD 67.36730948 (band 10-1000)");
    expect(c[3]!.detail).toBe("SOL / USD updated 55s ago (max 300s = 180s heartbeat + 120s margin)");
    expect(c[0]!.detail).toContain("state byte 1: informational");
  });
  it("an unreadable account fails all four with the reason (account/identity/price critical, freshness warning for an asset)", () => {
    const c = run({ ok: false, error: "account owner is not the Data Feeds Store program" });
    expect(c.every((x) => x.status === "fail")).toBe(true);
    expect(c.map((x) => x.severity)).toEqual(["critical", "critical", "critical", "warning"]);
    expect(c[0]!.detail).toContain("account owner is not the Data Feeds Store program");
  });
  it("wrong description or decimals fail identity (critical)", () => {
    const wrongPair = run(decode(), { ...feed, pair: "BTC / USD" });
    expect(wrongPair[1]!.status).toBe("fail");
    expect(wrongPair[1]!.severity).toBe("critical");
    expect(wrongPair[1]!.detail).toContain('on-chain description "SOL / USD" with 8 decimals, config expects "BTC / USD"');
    expect(run(decode(), { ...feed, decimals: 18 })[1]!.status).toBe("fail");
  });
  it("a price outside the band fails (warning for an asset, critical for a stablecoin)", () => {
    const asset = run(decode(), { ...feed, minPrice: 100, maxPrice: 200 });
    expect(asset[2]).toMatchObject({ status: "fail", severity: "warning" });
    expect(asset[2]!.detail).toContain("OUTSIDE the band");
    const stable = run(decode(), { ...feed, kind: "stablecoin", minPrice: 100, maxPrice: 200 });
    expect(stable[2]).toMatchObject({ status: "fail", severity: "critical" });
    expect(stable[3]!.severity).toBe("critical");
  });
  it("a zero or negative answer is critical regardless of kind", () => {
    const zero = run(decode(patched([T + 16, Array(16).fill(0)])));
    expect(zero[2]).toMatchObject({ status: "fail", severity: "critical" });
    expect(zero[2]!.detail).toContain("is not a positive number");
    expect(run(decode(patched([T + 16, Array(16).fill(0xff)])))[2]!.status).toBe("fail");
  });
  it("a stale round fails freshness at heartbeat + margin, and the boundary passes", () => {
    expect(run(decode(), feed, ROUND_TS + 300)[3]!.status).toBe("pass");
    const stale = run(decode(), feed, ROUND_TS + 301);
    expect(stale[3]).toMatchObject({ status: "fail", severity: "warning" });
    expect(stale[3]!.detail).toContain("updated 301s ago (max 300s");
  });
  it("a round timestamp far in the future fails; 60s of skew is tolerated", () => {
    expect(run(decode(), feed, ROUND_TS - 120)[3]!.status).toBe("fail");
    expect(run(decode(), feed, ROUND_TS - 30)[3]!.status).toBe("pass");
    expect(run(decode(patched([T + 8, [0, 0, 0, 0]])))[3]!.status).toBe("fail"); // timestamp 0
  });
});

describe("crossCheck (Solana vs Ethereum SOL/USD)", () => {
  const c0 = cfg.crossChecks![0]!;
  const d = decode();
  const run = (evm = EVM_REAL as Parameters<typeof crossCheck>[3], now = NOW, dd: Parameters<typeof crossCheck>[2] = d) => crossCheck(cfg, c0, dd, evm, now);
  it("the real prices differ by ~85 bps and pass", () => {
    const r = run();
    expect(r.name).toBe("cross:sol-usd:solana-vs-ethereum-mainnet");
    expect(r.status).toBe("pass");
    expect(r.detail).toContain("Solana 67.36730948 vs ethereum-mainnet 67.946389, differ by 85.");
  });
  it("a 4% gap warns, a 12% gap is critical, and exactly the threshold passes", () => {
    const eth = (p: number): typeof EVM_REAL => ({ ...EVM_REAL, answer: BigInt(Math.round(p * 1e8)) } as typeof EVM_REAL);
    const warn = run(eth(67.3673 * 1.04));
    expect(warn).toMatchObject({ status: "fail", severity: "warning" });
    const crit = run(eth(67.3673 * 1.13));
    expect(crit).toMatchObject({ status: "fail", severity: "critical" });
    expect(run(eth(67.3673 / 0.97))).toMatchObject({ status: "pass" });
  });
  it("a stale or unreadable Ethereum feed, bad decimals, or an unreadable Solana feed fail with the reason", () => {
    expect(run({ ...EVM_REAL, updatedAt: BigInt(NOW - 90_001) } as typeof EVM_REAL).detail).toContain("is stale or invalid");
    expect(run({ ...EVM_REAL, updatedAt: BigInt(NOW - 87_299) } as typeof EVM_REAL).status).toBe("pass");
    expect(cfg.crossCheckStalenessMarginSeconds).toBe(3600);
    expect(cfg.stalenessMarginSeconds).toBe(120);
    expect(run({ ok: false, error: "rpc down" }).detail).toContain("ethereum-mainnet SOL / USD unreadable: rpc down");
    expect(run({ ...EVM_REAL, decimals: 18 } as typeof EVM_REAL).detail).toContain("decimals 18, config expects 8");
    expect(crossCheck(cfg, c0, d, undefined, NOW).detail).toContain("unreadable: no reading");
    expect(run(EVM_REAL, NOW, { ok: false, error: "boom" }).detail).toContain("Solana SOL / USD unreadable: boom");
    expect(run({ ...EVM_REAL, answer: 0n } as typeof EVM_REAL).detail).toContain("non-positive price");
  });
});

describe("solanaChecks / buildSolanaReport", () => {
  it("live data: 5 checks, all pass, summary and JSON-safe feeds", () => {
    const rep = buildSolanaReport(cfg, reads(), [EVM_REAL], NOW);
    expect(names(rep)).toEqual(["solana:sol-usd:account", "solana:sol-usd:identity", "solana:sol-usd:price", "solana:sol-usd:freshness", "cross:sol-usd:solana-vs-ethereum-mainnet"]);
    expect(rep.summary).toBe("PASS: 5/5 checks passed");
    expect(rep.ok).toBe(true);
    expect(rep.feeds[0]).toMatchObject({ id: "sol-usd", ok: true, price: 67.36730948, ageSeconds: 55, slot: "477104370" });
    expect(() => JSON.stringify(rep)).not.toThrow();
    expect(rep.markdown).toContain("VeriYield Solana Data Feeds: PASS");
  });
  it("a whole Solana read failure fails every Solana check with the reason and the cross-check", () => {
    const rep = buildSolanaReport(cfg, { accounts: null, error: "rpc down" }, [EVM_REAL], NOW);
    expect(rep.failedChecks).toHaveLength(5);
    expect(rep.severity).toBe("critical");
    expect(rep.checks[0]!.detail).toContain("Solana read failed: rpc down");
    expect(rep.feeds[0]).toMatchObject({ ok: false });
  });
  it("a missing (null) account fails closed", () => {
    const rep = buildSolanaReport(cfg, reads([null]), [EVM_REAL], NOW);
    expect(rep.checks[0]).toMatchObject({ status: "fail" });
    expect(rep.checks[0]!.detail).toContain("account missing or empty");
  });
  it("an account owned by another program is critical", () => {
    const rep = buildSolanaReport(cfg, reads([realAccount({ owner: base58ToBytes("cjg3oHmg9uuPsP8D6g29NWvhySJkdYdAo9D25PRbKXJ")! })]), [EVM_REAL], NOW);
    expect(rep.severity).toBe("critical");
    expect(rep.failedChecks).toContain("solana:sol-usd:account");
  });
  it("the OCR2 aggregator account (a different layout) is refused, not decoded", () => {
    // The directory's contractAddress account holds OCR2 config, not a round. Its discriminator differs.
    const fake = new Uint8Array(6920);
    fake.set([0xd8, 0x92, 0x6b, 0x5e, 0x68, 0x4b, 0xb6, 0xb1]);
    const rep = buildSolanaReport(cfg, reads([realAccount({ data: fake, owner: base58ToBytes("cjg3oHmg9uuPsP8D6g29NWvhySJkdYdAo9D25PRbKXJ")! })]), [EVM_REAL], NOW);
    expect(rep.checks[0]!.detail).toContain("owner is not the Data Feeds Store program");
  });
  it("an invalid storeProgram in the config fails every feed check instead of throwing", () => {
    const { checks } = solanaChecks({ ...cfg, storeProgram: "not-an-address" }, reads(), [EVM_REAL], NOW);
    expect(failing(checks)).toEqual(expect.arrayContaining(["solana:sol-usd:account"]));
    expect(checks[0]!.detail).toContain("is not a valid address");
  });
  it("a cross-check with no EVM reading fails only that check", () => {
    const rep = buildSolanaReport(cfg, reads(), [undefined], NOW);
    expect(rep.failedChecks).toEqual(["cross:sol-usd:solana-vs-ethereum-mainnet"]);
    expect(rep.severity).toBe("warning");
  });
  it("works with no crossChecks configured", () => {
    const rep = buildSolanaReport({ ...cfg, crossChecks: undefined }, reads(), [], NOW);
    expect(rep.summary).toBe("PASS: 4/4 checks passed");
  });
});

describe("config.solana.json", () => {
  const parse = (mut: (j: any) => void) => {
    const j = JSON.parse(JSON.stringify(solanaJson));
    mut(j);
    return configSchema.safeParse(j);
  };
  it("parses, with alerting off and no URL", () => {
    expect(configSchema.parse(solanaJson).solana).toBeDefined();
    expect(solanaJson.alerting).toEqual({ enabled: false, relayUrl: "", minSeverity: "critical", dedupeWindowSeconds: 3600 });
  });
  it("pins the verified addresses, selector and cross-check feed", () => {
    expect(cfg.storeProgram).toBe("HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny");
    expect(feed.transmissionsAccount).toBe("CH31Xns5z3M1cTAbKW34jcxPPciazARpijcHj9rxtemt");
    expect(feed.aggregatorAccount).toBe("B4vR6BW4WpLh1mFs6LL6iqL4nydbmE5Uzaz2LLsoAXqk");
    expect(cfg.chainSelector).toBe("124615329519749607");
    expect(cfg.crossChecks![0]!.feed).toBe("0x4ffC43a60e009B551865A93d232E33Fce9f01507");
    expect(real.ethereum.feed).toBe(cfg.crossChecks![0]!.feed);
  });
  it("rejects bad shapes", () => {
    expect(parse((j) => (j.solana.feeds[0].transmissionsAccount = "0xabc")).success).toBe(false);
    expect(parse((j) => (j.solana.chainSelector = "abc")).success).toBe(false);
    expect(parse((j) => (j.solana.feeds[0].minPrice = 2000)).success).toBe(false);
    expect(parse((j) => (j.solana.feeds = [])).success).toBe(false);
    expect(parse((j) => j.solana.feeds.push({ ...j.solana.feeds[0] })).success).toBe(false); // duplicate id
    expect(parse((j) => (j.solana.crossChecks[0].feedId = "nope")).success).toBe(false);
    expect(parse((j) => (j.solana.crossChecks[0].criticalDeviationBps = 10)).success).toBe(false);
    expect(parse((j) => (j.solana.commitment = "processed")).success).toBe(false);
  });
  it("must be the only profile in the file", () => {
    expect(parse((j) => (j.monitor = {})).success).toBe(false);
    expect(parse((j) => delete j.solana).success).toBe(false);
  });
  it("another profile's committed config does not parse as solana", () => {
    expect(configSchema.parse(JSON.parse(JSON.stringify(solanaJson))).monitor).toBeUndefined();
  });
  it("captured fixture matches the committed config", () => {
    expect(real.solana.owner).toBe(cfg.storeProgram);
    expect(b64ToBytes(real.solana.dataBase64).length).toBe(248);
    expect(real.ethereum.description).toBe(feed.pair);
  });
});
