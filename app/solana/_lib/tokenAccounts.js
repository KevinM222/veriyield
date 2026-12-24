import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from './tokens';

const PROGRAMS = new Set([TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, 'spl-token', 'spl-token-2022']);

function chainDecimals(value) {
  return Number.isInteger(value) && value >= 0 && value <= 18 ? value : null;
}

function programLabel(entry) {
  const owner = entry?.account?.owner;
  if (owner === TOKEN_2022_PROGRAM_ID) return 'token-2022';
  if (owner === TOKEN_PROGRAM_ID) return 'spl-token';
  const parsedProgram = entry?.account?.data?.parsed?.program;
  if (parsedProgram === 'spl-token-2022') return 'token-2022';
  if (parsedProgram === 'spl-token') return 'spl-token';
  return '';
}

export function parseTokenAccount(entry) {
  const data = entry?.account?.data;
  const parsed = data && typeof data === 'object' && !Array.isArray(data) ? data.parsed : null;
  const info = parsed?.info;
  const mint = info?.mint;
  const amountText = info?.tokenAmount?.amount;
  if (typeof mint !== 'string' || amountText == null) return null;
  const owner = entry?.account?.owner;
  const parsedProgram = parsed?.program;
  if (owner && !PROGRAMS.has(owner) && parsedProgram && !PROGRAMS.has(parsedProgram)) return null;
  let amount;
  try {
    amount = BigInt(amountText);
  } catch {
    return null;
  }
  if (amount < 0n) return null;
  return {
    mint,
    raw: amount,
    decimals: chainDecimals(info?.tokenAmount?.decimals),
    program: programLabel(entry),
    owner: typeof info?.owner === 'string' ? info.owner : '',
  };
}

export function collectParsedTokenAccounts(accountGroups) {
  const rows = [];
  const groups = Array.isArray(accountGroups) ? accountGroups : [];
  for (const accounts of groups) {
    if (!Array.isArray(accounts)) continue;
    for (const entry of accounts) {
      const parsed = parseTokenAccount(entry);
      if (parsed) rows.push(parsed);
    }
  }
  return rows;
}
