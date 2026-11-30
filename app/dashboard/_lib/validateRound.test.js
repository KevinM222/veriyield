import { describe, expect, it } from "vitest";
import {
  STALENESS_MARGIN_SECONDS,
  formatUsd,
  scaleAnswer,
  usdNotional,
  validatePriceRound,
  validateSequencerRound,
} from "./validateRound";

const now = 1_700_000_000n;
const heartbeat = 3600n;

describe("validatePriceRound", () => {
  const valid = {
    roundId: 10n,
    answer: 3000_00000000n,
    updatedAt: now - 60n,
    answeredInRound: 10n,
    nowSeconds: now,
    heartbeatSeconds: heartbeat,
  };

  it("accepts a fresh positive answer", () => {
    expect(validatePriceRound(valid)).toEqual({ ok: true, reason: "live", ageSeconds: 60 });
  });

  it("rejects a non-positive answer", () => {
    expect(validatePriceRound({ ...valid, answer: 0n }).reason).toBe("unavailable");
    expect(validatePriceRound({ ...valid, answer: -1n }).reason).toBe("unavailable");
  });

  it("rejects a missing or far-future updatedAt, but allows small clock skew", () => {
    expect(validatePriceRound({ ...valid, updatedAt: 0n }).reason).toBe("unavailable");
    expect(validatePriceRound({ ...valid, updatedAt: now + 5n })).toEqual({ ok: true, reason: "live", ageSeconds: 0 });
    expect(validatePriceRound({ ...valid, updatedAt: now + 120n }).reason).toBe("unavailable");
  });

  it("marks a round stale after heartbeat + 1h margin", () => {
    const staleAt = now - (heartbeat + BigInt(STALENESS_MARGIN_SECONDS) + 1n);
    expect(validatePriceRound({ ...valid, updatedAt: staleAt }).reason).toBe("stale");
    const freshEdge = now - (heartbeat + BigInt(STALENESS_MARGIN_SECONDS));
    expect(validatePriceRound({ ...valid, updatedAt: freshEdge }).ok).toBe(true);
  });

  it("rejects answeredInRound behind roundId", () => {
    expect(validatePriceRound({ ...valid, answeredInRound: 9n }).reason).toBe("unavailable");
  });

  it("returns unavailable when required fields are missing", () => {
    expect(validatePriceRound({ ...valid, answer: undefined }).reason).toBe("unavailable");
    expect(validatePriceRound({ ...valid, heartbeatSeconds: undefined }).reason).toBe("unavailable");
  });
});

describe("validateSequencerRound", () => {
  const up = {
    answer: 0n,
    startedAt: now - 3601n,
    nowSeconds: now,
  };

  it("accepts sequencer up after the grace period", () => {
    expect(validateSequencerRound(up)).toEqual({ ok: true, reason: "live" });
  });

  it("rejects sequencer down", () => {
    expect(validateSequencerRound({ ...up, answer: 1n }).ok).toBe(false);
  });

  it("rejects zero or future startedAt", () => {
    expect(validateSequencerRound({ ...up, startedAt: 0n }).ok).toBe(false);
    expect(validateSequencerRound({ ...up, startedAt: now + 1n }).ok).toBe(false);
  });

  it("rejects while the 1h grace period is still running", () => {
    expect(validateSequencerRound({ ...up, startedAt: now - 3600n }).ok).toBe(false);
    expect(validateSequencerRound({ ...up, startedAt: now - 10n }).ok).toBe(false);
  });
});

describe("scaleAnswer and usdNotional", () => {
  it("scales an 8-decimal ETH/USD answer", () => {
    expect(scaleAnswer(302145000000n, 8)).toBeCloseTo(3021.45, 6);
  });

  it("values 1.5 USDC (6 decimals) at a $0.9996 feed", () => {
    const usd = usdNotional(1_500000n, 6, 99960000n, 8);
    expect(usd).toBeCloseTo(1.4994, 6);
  });

  it("returns null for unusable inputs", () => {
    expect(scaleAnswer(1n, -1)).toBeNull();
    expect(usdNotional(-1n, 18, 1n, 8)).toBeNull();
  });
});

describe("formatUsd", () => {
  it("formats ordinary and tiny values without inventing a number", () => {
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(12.3)).toBe("$12.30");
    expect(formatUsd(0.001)).toBe("<$0.01");
    expect(formatUsd(null)).toBeNull();
  });
});
