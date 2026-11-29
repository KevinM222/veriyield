// Sum jsonParsed token accounts by mint. Only listed mints with a positive balance are returned.
export function sumListedBalances(accountGroups, tokens) {
  const totals = new Map();
  const groups = Array.isArray(accountGroups) ? accountGroups : [];
  for (const accounts of groups) {
    if (!Array.isArray(accounts)) continue;
    for (const entry of accounts) {
      const info = entry?.account?.data?.parsed?.info;
      const mint = info?.mint;
      const amountText = info?.tokenAmount?.amount;
      if (typeof mint !== 'string' || amountText == null) continue;
      let amount;
      try {
        amount = BigInt(amountText);
      } catch {
        continue;
      }
      if (amount <= 0n) continue;
      totals.set(mint, (totals.get(mint) || 0n) + amount);
    }
  }

  const rows = [];
  for (const token of tokens) {
    const raw = totals.get(token.mint);
    if (raw == null || raw <= 0n) continue;
    rows.push({ token, raw });
  }
  return rows;
}
