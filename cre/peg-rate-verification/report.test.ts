import { describe, expect, it } from "vitest";
import {
  RAY,
  buildReport,
  rollup,
  toMarkdown,
  type CheckEntry,
  checkFreshness,
  checkPeg,
  checkSequencer,
  checkUsdFeed,
  checkSupplyApy,
  pegDeviation,
  rayToSupplyApy,
  scaleAnswer,
} from "./report";

describe("scaleAnswer and pegDeviation", () => {
  it("scales an 8-decimal USDC/USD answer", () => {
    expect(scaleAnswer(99_979_446n, 8)).toBeCloseTo(0.99979446, 8);
  });

  it("returns a small negative deviation when USDC is slightly under a dollar", () => {
    const deviation = pegDeviation(0.99979446);
    expect(deviation).toBeCloseTo(-0.00020554, 8);
  });
});

describe("checkPeg", () => {
  const bounds = { min: 0.98, max: 1.02 };

  it("passes a price inside the 2% band", () => {
    const result = checkPeg(0.9998, bounds);
    expect(result.status).toBe("pass");
    expect(result.inBand).toBe(true);
    expect(result.deviationBps).toBeCloseTo(-2.0, 1);
  });

  it("fails a depegged price and a non-positive price", () => {
    expect(checkPeg(0.95, bounds).status).toBe("fail");
    expect(checkPeg(0, bounds).status).toBe("fail");
    expect(checkPeg(null, bounds).status).toBe("fail");
  });
});

describe("rayToSupplyApy and checkSupplyApy", () => {
  it("compounds a 5% APR ray into about 5.13% APY", () => {
    const apy = rayToSupplyApy(RAY / 20n);
    expect(apy).toBeCloseTo(Math.expm1(0.05), 8);
    const check = checkSupplyApy(apy, { min: 0, max: 0.25 });
    expect(check.status).toBe("pass");
    expect(check.apyPercent).toBeCloseTo(5.13, 2);
  });

  it("fails an APY above the sanity cap", () => {
    expect(checkSupplyApy(0.4, { min: 0, max: 0.25 }).status).toBe("fail");
    expect(checkSupplyApy(null, { min: 0, max: 0.25 }).status).toBe("fail");
  });
});

describe("checkFreshness and buildReport", () => {
  const now = 1_700_000_000n;

  it("passes a fresh update and fails a stale or far-future one", () => {
    expect(checkFreshness(now - 60n, now, 90_000).status).toBe("pass");
    expect(checkFreshness(now - 90_001n, now, 90_000).status).toBe("fail");
    expect(checkFreshness(now + 5n, now, 90_000).status).toBe("pass");
    expect(checkFreshness(now + 120n, now, 90_000).status).toBe("fail");
  });

  it("returns a pass report only when peg, rate, and freshness all pass", () => {
    const pass = buildReport({
      answer: 99_979_446n,
      decimals: 8,
      updatedAt: now - 100n,
      nowSeconds: now,
      liquidityRate: RAY / 20n,
      pegMin: 0.98,
      pegMax: 1.02,
      apyMin: 0,
      apyMax: 0.25,
      maxAgeSeconds: 90_000,
    });
    expect(pass.verdict).toBe("pass");
    expect(pass.ok).toBe(true);

    const stale = buildReport({
      answer: 99_979_446n,
      decimals: 8,
      updatedAt: now - 200_000n,
      nowSeconds: now,
      liquidityRate: RAY / 20n,
      pegMin: 0.98,
      pegMax: 1.02,
      apyMin: 0,
      apyMax: 0.25,
      maxAgeSeconds: 90_000,
    });
    expect(stale.verdict).toBe("fail");
    expect(stale.freshness.stale).toBe(true);
  });
});

describe("checkSequencer", () => {
  const now = 1_700_000_000n;
  const grace = 3600;

  it("passes when the sequencer is up and the grace period has elapsed", () => {
    const r = checkSequencer(0n, now - 7200n, now, grace);
    expect(r.status).toBe("pass");
    expect(r.reason).toBe("ok");
    expect(r.secondsSinceUp).toBe(7200);
  });

  it("fails inside the grace period, including exactly at the boundary", () => {
    expect(checkSequencer(0n, now - 600n, now, grace).reason).toBe("grace-period");
    expect(checkSequencer(0n, now - 3600n, now, grace).status).toBe("fail");
    expect(checkSequencer(0n, now - 3601n, now, grace).status).toBe("pass");
  });

  it("fails when the sequencer is down (answer 1)", () => {
    const r = checkSequencer(1n, now - 99_999n, now, grace);
    expect(r.status).toBe("fail");
    expect(r.reason).toBe("sequencer-down");
  });

  it("treats any answer other than 0 or 1 as an invalid round", () => {
    expect(checkSequencer(2n, now - 99_999n, now, grace).reason).toBe("invalid-round");
    expect(checkSequencer(-1n, now - 99_999n, now, grace).reason).toBe("invalid-round");
  });

  it("fails closed on an empty round, a far-future startedAt, or bad input", () => {
    expect(checkSequencer(0n, 0n, now, grace).reason).toBe("invalid-round");
    expect(checkSequencer(0n, now + 60n, now, grace).reason).toBe("grace-period");
    expect(checkSequencer(0n, now + 121n, now, grace).reason).toBe("invalid-round");
    expect(checkSequencer(undefined, now, now, grace).status).toBe("fail");
    expect(checkSequencer(0n, now - 7200n, now, -1).status).toBe("fail");
  });
});

describe("checkUsdFeed", () => {
  const now = 1_700_000_000n;

  it("passes a positive, fresh ETH/USD price", () => {
    const r = checkUsdFeed(3_000_00000000n, 8, now - 100n, now, 4800);
    expect(r.status).toBe("pass");
    expect(r.price).toBe(3000);
  });

  it("fails a stale, zero, or negative price", () => {
    expect(checkUsdFeed(3_000_00000000n, 8, now - 4801n, now, 4800).status).toBe("fail");
    expect(checkUsdFeed(0n, 8, now - 10n, now, 4800).status).toBe("fail");
    expect(checkUsdFeed(-1n, 8, now - 10n, now, 4800).status).toBe("fail");
  });
});

describe("buildReport structured output", () => {
  const now = 1_700_000_000n;
  const base = {
    answer: 99_979_446n,
    decimals: 8,
    updatedAt: now - 100n,
    nowSeconds: now,
    liquidityRate: RAY / 20n,
    pegMin: 0.98,
    pegMax: 1.02,
    apyMin: 0,
    apyMax: 0.25,
    maxAgeSeconds: 90_000,
  };
  const eth = { answer: 3_000_00000000n, decimals: 8, updatedAt: now - 60n, maxAgeSeconds: 4800 };
  const seq = { answer: 0n, startedAt: now - 10_000n, graceSeconds: 3600 };

  it("keeps the original three checks when no extra checks are supplied", () => {
    const r = buildReport(base);
    expect(r.checks.map((c) => c.name)).toEqual(["usdc-peg", "usdc-feed-freshness", "aave-usdc-supply-apy"]);
    expect(r.summary).toBe("PASS: 3/3 checks passed");
    expect(r.ethUsd).toBeUndefined();
    expect(r.sequencer).toBeUndefined();
  });

  it("reports five passing checks with ETH/USD and the sequencer", () => {
    const r = buildReport({ ...base, ethUsd: eth, sequencer: seq });
    expect(r.checks).toHaveLength(5);
    expect(r.checks.every((c) => c.status === "pass")).toBe(true);
    expect(r.summary).toBe("PASS: 5/5 checks passed");
    expect(r.ok).toBe(true);
  });

  it("fails the whole report and names the failing check when the sequencer is down", () => {
    const r = buildReport({ ...base, ethUsd: eth, sequencer: { ...seq, answer: 1n } });
    expect(r.verdict).toBe("fail");
    expect(r.ok).toBe(false);
    expect(r.summary).toBe("FAIL: 4/5 checks passed (failed: base-sequencer-uptime)");
    expect(r.checks.find((c) => c.name === "base-sequencer-uptime")?.detail).toContain("DOWN");
  });

  it("fails when ETH/USD is stale even though everything else passes", () => {
    const r = buildReport({ ...base, ethUsd: { ...eth, updatedAt: now - 10_000n }, sequencer: seq });
    expect(r.verdict).toBe("fail");
    expect(r.summary).toContain("eth-usd-feed");
  });

  it("is JSON-serializable (no bigint values)", () => {
    const r = buildReport({ ...base, ethUsd: eth, sequencer: seq });
    expect(() => JSON.stringify(r)).not.toThrow();
  });
});

describe("rollup alert ordering and cap", () => {
  const mk = (name: string, severity: "critical" | "warning"): CheckEntry => ({ name, status: "fail", severity, detail: `${name} broke` });

  it("lists critical failures first and caps details at five", () => {
    const r = rollup([mk("w1", "warning"), mk("c1", "critical"), mk("w2", "warning"), mk("w3", "warning"), mk("w4", "warning"), mk("w5", "warning"), mk("w6", "warning")]);
    expect(r.alert).toBe("[CRITICAL] 7 of 7 checks failed: c1: c1 broke; w1: w1 broke; w2: w2 broke; w3: w3 broke; w4: w4 broke; +2 more (w5, w6)");
  });
});

describe("toMarkdown", () => {
  it("escapes pipes and newlines in details", () => {
    const checks: CheckEntry[] = [{ name: "a|b", status: "pass", severity: "warning", detail: "x|y\nz" }];
    const md = toMarkdown("T", checks, rollup(checks));
    expect(md.split("\n")[4]).toBe("| a\\|b | PASS | warning | x\\|y z |");
  });
});
