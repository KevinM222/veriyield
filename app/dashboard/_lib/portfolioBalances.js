import { EMPTY_DEPOSIT_TOKENS, SOME_BALANCES_UNAVAILABLE } from "./statusCopy";

/** Deposit-list symbol wins over a balance payload that still says MATIC. */
export function portfolioNativeSymbol(listedSymbol, reportedSymbol) {
  if (listedSymbol) return listedSymbol;
  if (reportedSymbol) return reportedSymbol;
  return "ETH";
}

const BALANCE_DECIMALS = 4;

/** Four decimal places, floored, so the shown amount stays within the balance. */
export function formatBalance(raw, decimals) {
  try {
    if (typeof raw !== "bigint" || raw < 0n) return null;
    const places = Number(decimals);
    if (!Number.isInteger(places) || places < 0 || places > 36) return null;
    if (raw === 0n) return "0";
    const scale = 10n ** BigInt(places);
    const whole = raw / scale;
    const fraction = raw % scale;
    const shownScale = 10n ** BigInt(BALANCE_DECIMALS);
    const shownFraction = places >= BALANCE_DECIMALS
      ? fraction / (10n ** BigInt(places - BALANCE_DECIMALS))
      : fraction * (shownScale / scale);
    if (whole === 0n && shownFraction === 0n) return "<0.0001";
    return `${whole.toString()}.${shownFraction.toString().padStart(BALANCE_DECIMALS, "0")}`;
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

function accountKey(value) {
  return typeof value === "string" ? value.toLowerCase() : "";
}

/**
 * Chain id and account from a wagmi balance or readContracts query key.
 * A multicall keeps the account in the first contract's args.
 */
export function readQueryAccount(queryKey) {
  const params = queryKey?.[1];
  if (!params || typeof params !== "object") return { chainId: undefined, address: undefined };
  const contract = Array.isArray(params.contracts)
    ? params.contracts.find((item) => item && (item.address || item.args))
    : null;
  const rawAddress = params.address ?? contract?.args?.[0];
  return {
    chainId: params.chainId ?? contract?.chainId,
    address: typeof rawAddress === "string" ? rawAddress : undefined,
  };
}

/** A ready snapshot from another account or chain must not paint as this wallet. */
export function portfolioSnapshotReady({
  connected = false,
  portfolioSupported = false,
  snapshot,
  chainId,
  address,
} = {}) {
  if (!connected || !portfolioSupported || !snapshot || snapshot.status !== "ready") return false;
  if (snapshot.chainId !== chainId) return false;
  const shown = accountKey(snapshot.address);
  const current = accountKey(address);
  return Boolean(shown) && shown === current;
}

/**
 * True when the snapshot is ready and every listed balance, native included, was read successfully and is zero.
 * A zero balance is worth $0.00 even when no price feed can value it (Base Sepolia has no ETH/USD feed).
 * Any failed or missing read returns false, so the total stays Unavailable.
 */
export function allListedBalancesZero(tokens, bySymbol, balancesReady) {
  if (!balancesReady || !Array.isArray(tokens) || tokens.length === 0 || !bySymbol) return false;
  return tokens.every((token) => {
    const entry = bySymbol[token.symbol];
    return Boolean(entry) && entry.ok === true && typeof entry.raw === "bigint" && entry.raw === 0n;
  });
}
