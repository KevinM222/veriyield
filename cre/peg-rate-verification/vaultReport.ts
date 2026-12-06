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

const sameAddr = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();

export type WiringInputs = {
  vault: string;
  /** vault.strategy() */
  vaultStrategy: unknown;
  expectedStrategy: string;
  /** strategy.vault() */
  strategyVault: unknown;
  /** strategy.aToken() */
  strategyAToken: unknown;
  expectedAToken: string;
};

/** The vault, its strategy and the strategy's aToken must point at each other as configured. */
export function checkStrategyWiring(w: WiringInputs) {
  const problems: string[] = [];
  if (!sameAddr(w.vaultStrategy, w.expectedStrategy)) problems.push(`vault.strategy() is ${String(w.vaultStrategy ?? "unreadable")}, expected ${w.expectedStrategy}`);
  if (!sameAddr(w.strategyVault, w.vault)) problems.push(`strategy.vault() is ${String(w.strategyVault ?? "unreadable")}, expected ${w.vault}`);
  if (!sameAddr(w.strategyAToken, w.expectedAToken)) problems.push(`strategy.aToken() is ${String(w.strategyAToken ?? "unreadable")}, expected ${w.expectedAToken}`);
  return { status: problems.length === 0 ? ("pass" as const) : ("fail" as const), problems };
}

export type BackingInputs = {
  /** vault.totalAssets() (booked) */
  totalAssets: unknown;
  /** asset.balanceOf(vault): idle cash actually held */
  vaultCash: unknown;
  /** strategy.totalAssets(): fair value of the Aave position plus loose cash */
  strategyAssets: unknown;
  /** aUSDC.balanceOf(strategy): raw Aave balance, grows with accrual */
  aTokenBalance: unknown;
  /** vault.totalDebt(): what the vault booked as lent to the strategy at the last report */
  totalDebt: unknown;
  shortfallToleranceBps: number;
  maxUnreportedGainBps: number;
};

export type BackingResult = {
  readable: boolean;
  backing: string | null;
  booked: string | null;
  /** (backing - booked) / booked in bps; negative = shortfall. */
  gapBps: number | null;
  /** aUSDC balance minus booked debt, in asset units (Aave interest not yet reported). */
  accrued: string | null;
  shortfall: { status: "pass" | "fail" };
  unreported: { status: "pass" | "fail" };
};

// 0.0001 bps resolution, exact bigint math (no float rounding on 18-decimal amounts).
const bpsOf = (num: bigint, den: bigint) => Number((num * 100_000_000n) / den) / 10_000;

/**
 * Backing cross-check. Real backing = vault cash + strategy fair value. It must cover the booked
 * totalAssets (else depositors are short), and should not run far ahead of it (else the share price
 * is stale because process_report has not booked Aave's accrual).
 */
export function checkBacking(b: BackingInputs): BackingResult {
  const booked = asBigInt(b.totalAssets);
  const cash = asBigInt(b.vaultCash);
  const strat = asBigInt(b.strategyAssets);
  const aBal = asBigInt(b.aTokenBalance);
  const debt = asBigInt(b.totalDebt);
  if (booked == null || cash == null || strat == null || booked < 0n || cash < 0n || strat < 0n) {
    return {
      readable: false,
      backing: null,
      booked: null,
      gapBps: null,
      accrued: null,
      shortfall: { status: "fail" },
      unreported: { status: "fail" },
    };
  }
  const backing = cash + strat;
  const accrued = aBal != null && debt != null ? (aBal - debt).toString() : null;
  if (booked === 0n) {
    // Empty vault: nothing is owed; any backing is unreported gain but harmless unless huge.
    return { readable: true, backing: backing.toString(), booked: "0", gapBps: null, accrued, shortfall: { status: "pass" }, unreported: { status: "pass" } };
  }
  const gapBps = bpsOf(backing - booked, booked);
  return {
    readable: true,
    backing: backing.toString(),
    booked: booked.toString(),
    gapBps,
    accrued,
    shortfall: { status: gapBps >= -b.shortfallToleranceBps ? "pass" : "fail" },
    unreported: { status: gapBps <= b.maxUnreportedGainBps ? "pass" : "fail" },
  };
}

export type VaultInputs = {
  /** Sepolia USDC/USD feed. */
  /** `error` is set when the feed read itself failed; the feed checks then fail with that detail. */
  feed: {
    answer: unknown;
    decimals: unknown;
    updatedAt: unknown;
    /** Age at which the vault's deposit hook stops accepting the round (heartbeat + margin; 90,000 s for the Sepolia vault). */
    maxAgeSeconds: number;
    /**
     * Early warning (all three optional; without `heartbeatSeconds` the check is the old pass/fail against `maxAgeSeconds`):
     * a round older than heartbeat + `lateGraceSeconds` is a warning (the feed is late, deposits still open), and a round
     * within `criticalHeadroomSeconds` of `maxAgeSeconds` (or past it) is critical (deposits are about to stop or have stopped).
     */
    heartbeatSeconds?: number;
    lateGraceSeconds?: number;
    criticalHeadroomSeconds?: number;
    error?: string;
  };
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
  /** Extra, already-built checks (governance coverage) appended before the roll-up. */
  extraChecks?: CheckEntry[];
  /** Optional strategy wiring + backing cross-checks (adds three checks). */
  backing?: WiringInputs &
    BackingInputs & {
      /** Errors from the reads feeding these checks, keyed by read name. */
      errors?: Record<string, string>;
    };
};

export type VaultReport = Rollup & {
  checks: CheckEntry[];
  feed: { price: number | null; ageSeconds: number | null };
  vault: { asset: AddressCheck; totals: TotalsCheck; isShutdown: boolean | null };
  backing?: BackingResult & { wiringProblems: string[] };
  /** Compact markdown table of every check. */
  markdown: string;
};

const fmt = (n: number | null | undefined, digits: number) => (n == null ? "n/a" : n.toFixed(digits));

const human = (sec: number) => {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h${String(m).padStart(2, "0")}m` : `${m}m${String(s % 60).padStart(2, "0")}s`;
};

/** Graded feed-age check: pass, early warning once the heartbeat is overdue, critical near/after the vault's cutoff. */
export function feedFreshnessCheck(feed: VaultInputs["feed"], freshness: ReturnType<typeof checkFreshness>): CheckEntry {
  const name = "sepolia-usdc-feed-freshness";
  if (feed.error) return { name, status: freshness.status, severity: "warning", detail: `Sepolia USDC/USD read failed: ${feed.error}` };
  const age = freshness.ageSeconds;
  const base = `Sepolia USDC/USD feed updated ${age ?? "n/a"}s ago (max ${feed.maxAgeSeconds}s)`;
  if (feed.heartbeatSeconds === undefined || age == null) return { name, status: freshness.status, severity: "warning", detail: base };
  const grace = feed.lateGraceSeconds ?? 0;
  const headroom = feed.criticalHeadroomSeconds ?? 0;
  const cutoff = feed.maxAgeSeconds;
  const left = cutoff - age;
  const detail = `${base}; heartbeat ${feed.heartbeatSeconds}s, vault stops accepting deposits at ${cutoff}s (${left >= 0 ? `${left}s = ${human(left)} left` : `passed ${-left}s ago`})`;
  if (age >= cutoff - headroom) {
    return { name, status: "fail", severity: "critical", detail: `${detail}. The vault's deposit hook ${left >= 0 ? "will stop" : "has stopped"} accepting deposits unless the feed updates` };
  }
  if (age > feed.heartbeatSeconds + grace) {
    return { name, status: "fail", severity: "warning", detail: `${detail}. The feed is ${age - feed.heartbeatSeconds}s past its heartbeat (late by more than the ${grace}s grace)` };
  }
  return { name, status: "pass", severity: "warning", detail };
}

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
    feedFreshnessCheck(input.feed, freshness),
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

  let backingOut: VaultReport["backing"];
  if (input.backing) {
    const b = input.backing;
    const errs = b.errors ?? {};
    // Each check names only the read errors that feed it, so one bad read is not repeated three times.
    const errNote = (keys: string[]) => {
      const hit = keys.filter((k) => errs[k]);
      return hit.length ? ` (read errors: ${hit.map((k) => `${k}: ${errs[k]}`).join("; ")})` : "";
    };
    const wiring = checkStrategyWiring(b);
    const res = checkBacking(b);
    backingOut = { ...res, wiringProblems: wiring.problems };
    checks.push({
      name: "vault-strategy-wiring",
      status: wiring.status,
      severity: "critical",
      detail: wiring.status === "pass" ? "vault -> strategy -> aUSDC wiring matches the manifest" : `${wiring.problems.join("; ")}${errNote(["strategy", "strategyVault", "strategyAToken"])}`,
    });
    const nums = res.readable
      ? `backing ${res.backing} (vault cash + strategy assets) vs booked totalAssets ${res.booked}, gap ${res.gapBps == null ? "n/a" : `${res.gapBps.toFixed(3)} bps`}`
      : `backing could not be read${errNote(["totalAssets", "vaultCash", "strategyAssets"])}`;
    checks.push({
      name: "vault-backing",
      status: res.shortfall.status,
      severity: "critical",
      detail: `${nums} (shortfall tolerance ${b.shortfallToleranceBps} bps)`,
    });
    checks.push({
      name: "vault-unreported-yield",
      status: res.unreported.status,
      severity: "warning",
      detail: res.readable
        ? `unreported gain ${res.gapBps == null ? "n/a (empty vault)" : `${res.gapBps.toFixed(3)} bps`} (max ${b.maxUnreportedGainBps} bps); aUSDC accrued over booked debt: ${res.accrued ?? "n/a"} units`
        : `backing could not be read${errNote(["totalAssets", "vaultCash", "strategyAssets"])}`,
    });
  }

  if (input.extraChecks) checks.push(...input.extraChecks);

  const r = rollup(checks);
  return {
    ...r,
    checks,
    backing: backingOut,
    markdown: toMarkdown("VeriYield Base Sepolia vault", checks, r),
    feed: { price, ageSeconds: freshness.ageSeconds },
    vault: { asset, totals, isShutdown: shutdown.isShutdown },
  };
}
