import { formatUnits } from "viem";
import { EMPTY_DEPOSIT_TOKENS, SOME_BALANCES_UNAVAILABLE } from "./statusCopy";

/** Deposit-list symbol wins over a balance payload that still says MATIC. */
export function portfolioNativeSymbol(listedSymbol, reportedSymbol) {
  if (listedSymbol) return listedSymbol;
  if (reportedSymbol) return reportedSymbol;
  return "ETH";
}

export function formatBalance(raw, decimals) {
  try {
    const numeric = Number(formatUnits(raw, decimals));
    if (!Number.isFinite(numeric)) return null;
    if (numeric === 0) return "0";
    const fixed = numeric.toFixed(4);
    if (fixed === "0.0000") return "<0.0001";
    return fixed;
  } catch {
    return null;
  }
}

export function balanceEntriesFromReads({
  tokens,
  nativeValue,
  nativeDecimals,
  nativeIsError,
  erc20Data,
  erc20IsError,
} = {}) {
  const bySymbol = {};
  let ercIndex = 0;
  for (const token of tokens || []) {
    if (!token.address) {
      const raw = nativeValue;
      const decimals = nativeDecimals ?? token.decimals;
      const display = !nativeIsError && raw != null ? formatBalance(raw, decimals) : null;
      bySymbol[token.symbol] = display == null
        ? { display: "Unavailable", raw: null, decimals: token.decimals, ok: false }
        : { display, raw, decimals, ok: true };
      continue;
    }
    const entry = erc20IsError ? undefined : erc20Data?.[ercIndex];
    ercIndex += 1;
    const raw = entry?.status === "success" ? entry.result : undefined;
    const display = raw != null ? formatBalance(raw, token.decimals) : null;
    bySymbol[token.symbol] = display == null
      ? { display: "Unavailable", raw: null, decimals: token.decimals, ok: false }
      : { display, raw, decimals: token.decimals, ok: true };
  }
  return bySymbol;
}

export function portfolioListedHoldings(tokens, bySymbol) {
  const held = [];
  let anyFailed = false;
  for (const token of tokens || []) {
    const entry = bySymbol[token.symbol];
    const failed = !entry || entry.ok !== true || typeof entry.raw !== "bigint";
    if (token.address == null) {
      if (failed) anyFailed = true;
      continue;
    }
    if (failed) {
      anyFailed = true;
      continue;
    }
    if (entry.raw > 0n) held.push({ symbol: token.symbol, display: entry.display });
  }
  return { held, anyFailed };
}

export function holdingsStatusMessage({ anyFailed = false, heldCount = 0, nativeRaw = null } = {}) {
  if (anyFailed) return SOME_BALANCES_UNAVAILABLE;
  const nativeHeld = typeof nativeRaw === "bigint" && nativeRaw > 0n;
  if (heldCount === 0 && !nativeHeld) return EMPTY_DEPOSIT_TOKENS;
  return "";
}
