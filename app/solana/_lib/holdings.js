import { parseTokenAccount } from './tokenAccounts';

// Sum jsonParsed token accounts by mint. Only listed mints with a positive balance are returned.
export function sumListedBalances(accountGroups, tokens) {
  const totals = new Map();
  const groups = Array.isArray(accountGroups) ? accountGroups : [];
  for (const accounts of groups) {
    if (!Array.isArray(accounts)) continue;
    for (const entry of accounts) {
      const parsed = parseTokenAccount(entry);
      if (!parsed || parsed.raw <= 0n) continue;
      totals.set(parsed.mint, (totals.get(parsed.mint) || 0n) + parsed.raw);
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
