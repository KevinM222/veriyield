import { describe, expect, it } from "vitest";
import {
  RAY,
  buildReport,
  checkFreshness,
  checkPeg,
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
