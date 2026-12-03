function isZeroRaw(raw) {
  if (raw == null || raw === '') return false;
  try {
    return BigInt(raw) === 0n;
  } catch {
    return false;
  }
}

// Copy for a connected wallet. The empty line is the one Kevin saw as "no actual info".
export function portfolioStatusLine({ solRaw, listedCount, balancesReady }) {
  const count = Number(listedCount) || 0;
  if (balancesReady && isZeroRaw(solRaw) && count === 0) {
    return 'Wallet connected. Read-only. No SOL or listed tokens yet.';
  }
  if (balancesReady && count === 0) {
    return 'Wallet connected. Read-only. No listed tokens yet.';
  }
  if (balancesReady && isZeroRaw(solRaw)) {
    return 'Wallet connected. Read-only. No SOL yet.';
  }
  return 'Wallet connected. Read-only.';
}

export function showFundingHints({ solRaw, listedCount, balancesReady }) {
  const count = Number(listedCount) || 0;
  return Boolean(balancesReady) && isZeroRaw(solRaw) && count === 0;
}
