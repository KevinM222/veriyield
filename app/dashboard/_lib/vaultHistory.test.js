import { describe, expect, it } from "vitest";
import {
  HISTORY_LOADING,
  NOT_ENOUGH_HISTORY,
  SAMPLE_CAPTION,
  buildPriceSeries,
  formatRealizedReturn,
  formatShareReturn,
  historyBlockNumbers,
  performanceView,
} from "./vaultHistory";

const DAY = 86_400n;

describe("vault price history", () => {
  it("does not invent a return from one price or a window under 12 hours", () => {
    expect(formatShareReturn(1_000_000n, 1_000_000n)).toBe("0.00%");
    expect(formatShareReturn(1_000_000n, 1_100_000n)).toBe("10.00%");
    expect(formatShareReturn(1_000_000n, 900_000n)).toBe("-10.00%");
    expect(formatShareReturn(0n, 1_000_000n)).toBeNull();
    const one = buildPriceSeries([{ pps: 1_000_000n, timestamp: 1_700_000_000n }]);
    expect(one.status).toBe("short");
    expect(formatRealizedReturn(one)).toBe(NOT_ENOUGH_HISTORY);
    const brief = buildPriceSeries([
      { pps: 1_000_000n, timestamp: 1_700_000_000n },
      { pps: 1_000_000n, timestamp: 1_700_000_100n },
    ]);
    expect(brief.status).toBe("short");
    expect(historyBlockNumbers(10n)).toEqual([10n, 0n]);
  });

  it("reports a flat realized return over the measured window and charts each point", () => {
    const series = buildPriceSeries([
      { pps: 1_000_000n, timestamp: 1_700_000_000n + 30n * DAY },
      { pps: 1_000_000n, timestamp: 1_700_000_000n + 7n * DAY },
      { pps: 1_000_000n, timestamp: 1_700_000_000n },
      { pps: 1_000_000n, timestamp: 1_700_000_000n },
    ]);
    expect(series.status).toBe("live");
    expect(series.points).toHaveLength(3);
    expect(formatRealizedReturn(series)).toBe(
      "Realized vault return 0.00% over 30 days (price per share). Not the Aave supply rate.",
    );
    const view = performanceView({ enabled: true, status: "live", series });
    expect(view.mode).toBe("live");
    expect(view.title).toBe("Vault price per share");
    expect(view.caption).not.toMatch(/8\.4|sample/);
    expect(view.points.map((point) => point.value)).toEqual([1, 1, 1]);
  });

  it("keeps the sample off Base Sepolia and while history is missing", () => {
    const off = performanceView({ enabled: false });
    expect(off.mode).toBe("sample");
    expect(off.caption).toBe(SAMPLE_CAPTION);
    expect(off.caption).not.toMatch(/8\.4/);
    const loading = performanceView({ enabled: true, status: "loading" });
    expect(loading.mode).toBe("loading");
    expect(loading.title).toBe("Vault price per share");
    expect(loading.caption).toBe("Reading price-per-share history…");
    expect(loading.caption).not.toContain("Hypothetical");
    expect(loading.caption).not.toContain("not a vault return");
    expect(loading.points).toEqual([]);
    expect(loading.returnText).toBe(HISTORY_LOADING);
    const short = performanceView({ enabled: true, status: "short", series: { status: "short" } });
    expect(short.mode).toBe("sample");
    expect(short.caption).toContain(NOT_ENOUGH_HISTORY);
    expect(short.returnText).toBe(NOT_ENOUGH_HISTORY);
  });
});
