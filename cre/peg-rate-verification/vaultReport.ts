/**
 * Pure verification logic for the Base Sepolia testnet vault check.
 * No I/O, no CRE SDK. Reuses the feed peg/freshness checks from report.ts.
 */
import {
  asBigInt,
  checkFreshness,
  checkPeg,
  rollup,
  scaleAnswer,
  toMarkdown,
  type CheckEntry,
  type Rollup,
} from "./report";

export type AddressCheck = { status: "pass" | "fail"; actual: string | null; expected: string };

/** The vault's asset() must be exactly the expected mock USDC (case-insensitive hex compare). */
export function checkVaultAsset(actual: unknown, expected: string): AddressCheck {
  const a = typeof actual === "string" && /^0x[0-9a-fA-F]{40}$/.test(actual) ? actual : null;
  const ok = a != null && a.toLowerCase() === expected.toLowerCase();
  return { status: ok ? "pass" : "fail", actual: a, expected };
}

export type TotalsCheck = {
  status: "pass" | "fail";
  readable: boolean;
  reason: "ok" | "empty-vault" | "unreadable" | "assets-without-shares" | "share-price-out-of-band";
  totalAssets: string | null;
  totalSupply: string | null;
  /** assets per share as a decimal number (1.0 = 1 asset unit per share unit). */
  sharePrice: number | null;
};

/**
 * totalAssets()/totalSupply() must be readable. Share price = totalAssets / totalSupply.
 * An empty vault (no assets, no shares) passes with share price defined as 1.0.
 * Assets with no shares, or a price outside [min, max], fails.
 */
export function checkVaultTotals(totalAssets: unknown, totalSupply: unknown, bounds: { min: number; max: number }): TotalsCheck {
  const assets = asBigInt(totalAssets);
  const supply = asBigInt(totalSupply);
  if (assets == null || supply == null || assets < 0n || supply < 0n) {
    return { status: "fail", readable: false, reason: "unreadable", totalAssets: null, totalSupply: null, sharePrice: null };
  }
  const base = { readable: true, totalAssets: assets.toString(), totalSupply: supply.toString() };
  if (supply === 0n) {
    if (assets === 0n) return { ...base, status: "pass", reason: "empty-vault", sharePrice: 1 };
    return { ...base, status: "fail", reason: "assets-without-shares", sharePrice: null };
  }
  // Scale by 1e18 in bigint so tiny and huge vaults both stay accurate.
  const scaled = (assets * 10n ** 18n) / supply;
  const sharePrice = Number(scaled) / 1e18;
  const inBand = Number.isFinite(sharePrice) && sharePrice >= bounds.min && sharePrice <= bounds.max;
  return { ...base, status: inBand ? "pass" : "fail", reason: inBand ? "ok" : "share-price-out-of-band", sharePrice };
}

/** The vault must not be shut down. A failed/unreadable read counts as a failure. */
export function checkVaultNotShutdown(isShutdown: unknown) {
  const ok = isShutdown === false;
  return { status: ok ? ("pass" as const) : ("fail" as const), isShutdown: typeof isShutdown === "boolean" ? isShutdown : null };
}

export type VaultInputs = {
  /** Sepolia USDC/USD feed. */
  /** `error` is set when the feed read itself failed; the feed checks then fail with that detail. */
  feed: { answer: unknown; decimals: unknown; updatedAt: unknown; maxAgeSeconds: number; error?: string };
  nowSeconds: unknown;
  pegMin: number;
  pegMax: number;
  vault: {
    asset: unknown;
    expectedAsset: string;
    totalAssets: unknown;
    totalSupply: unknown;
    isShutdown: unknown;
    /** Per-read errors (asset/totalAssets/totalSupply/isShutdown), shown in the check details. */
    errors?: Partial<Record<"asset" | "totalAssets" | "totalSupply" | "isShutdown", string>>;
    sharePriceMin: number;
    sharePriceMax: number;
  };
};

export type VaultReport = Rollup & {
  checks: CheckEntry[];
  feed: { price: number | null; ageSeconds: number | null };
  vault: { asset: AddressCheck; totals: TotalsCheck; isShutdown: boolean | null };
  /** Compact markdown table of every check. */
  markdown: string;
};

const fmt = (n: number | null | undefined, digits: number) => (n == null ? "n/a" : n.toFixed(digits));

export function buildVaultReport(input: VaultInputs): VaultReport {
  const price = scaleAnswer(input.feed.answer, input.feed.decimals);
  const peg = checkPeg(price, { min: input.pegMin, max: input.pegMax });
  const freshness = checkFreshness(input.feed.updatedAt, input.nowSeconds, input.feed.maxAgeSeconds);
  const asset = checkVaultAsset(input.vault.asset, input.vault.expectedAsset);
  const totals = checkVaultTotals(input.vault.totalAssets, input.vault.totalSupply, {
    min: input.vault.sharePriceMin,
    max: input.vault.sharePriceMax,
  });
  const shutdown = checkVaultNotShutdown(input.vault.isShutdown);

  const feedPositive = price != null && price > 0;
  const feedErr = input.feed.error ? `Sepolia USDC/USD read failed: ${input.feed.error}` : null;
  const errs = input.vault.errors ?? {};
  const totalsDetail =
    totals.reason === "unreadable"
      ? `vault totalAssets()/totalSupply() could not be read${errs.totalAssets || errs.totalSupply ? `: ${errs.totalAssets ?? errs.totalSupply}` : ""}`
      : totals.reason === "assets-without-shares"
        ? `vault holds ${totals.totalAssets} asset units but has 0 shares`
        : `vault totalAssets ${totals.totalAssets}, totalSupply ${totals.totalSupply}, share price ${fmt(totals.sharePrice, 6)}${totals.reason === "empty-vault" ? " (empty vault)" : ""} (band ${input.vault.sharePriceMin}-${input.vault.sharePriceMax})`;

  const checks: CheckEntry[] = [
    {
      name: "sepolia-usdc-feed-positive",
      status: feedPositive ? "pass" : "fail",
      severity: "critical",
      detail: feedErr ?? `Sepolia USDC/USD feed price ${fmt(price, 6)} (must be > 0)`,
    },
    {
      name: "sepolia-usdc-feed-freshness",
      status: freshness.status,
      severity: "warning",
      detail: feedErr ?? `Sepolia USDC/USD feed updated ${freshness.ageSeconds ?? "n/a"}s ago (max ${input.feed.maxAgeSeconds}s)`,
    },
    {
      name: "sepolia-usdc-peg",
      status: peg.status,
      severity: "critical",
      detail: feedErr ?? `Sepolia USDC/USD ${fmt(peg.price, 6)} (deviation ${fmt(peg.deviationBps, 2)} bps, band ${input.pegMin}-${input.pegMax})`,
    },
    {
      name: "vault-asset",
      status: asset.status,
      severity: "critical",
      detail:
        asset.status === "pass"
          ? `vault asset() is the expected mock USDC ${asset.expected}`
          : errs.asset
            ? `vault asset() read failed: ${errs.asset}`
            : `vault asset() is ${asset.actual ?? "unreadable"}, expected ${asset.expected}`,
    },
    { name: "vault-totals-share-price", status: totals.status, severity: "critical", detail: totalsDetail },
    {
      name: "vault-not-shutdown",
      status: shutdown.status,
      severity: "critical",
      detail:
        shutdown.isShutdown == null
          ? `vault isShutdown() could not be read${errs.isShutdown ? `: ${errs.isShutdown}` : ""}`
          : `vault isShutdown() is ${shutdown.isShutdown}`,
    },
  ];

  const r = rollup(checks);
  return {
    ...r,
    checks,
    markdown: toMarkdown("VeriYield Base Sepolia vault", checks, r),
    feed: { price, ageSeconds: freshness.ageSeconds },
    vault: { asset, totals, isShutdown: shutdown.isShutdown },
  };
}
