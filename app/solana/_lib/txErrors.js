// Plain-language decoding of simulation failures. Codes come from the klend IDL.

const KLEND_ERRORS = {
  6000: 'The market authority on this instruction is invalid.',
  6001: 'The market owner on this instruction is invalid.',
  6002: 'An account is not owned by the Kamino program.',
  6003: 'The amount is invalid.',
  6004: 'A config value is invalid.',
  6005: 'This wallet is not allowed to perform that action.',
  6006: 'An account on the instruction is invalid.',
  6007: 'A math operation overflowed.',
  6008: 'The reserve does not have enough liquidity for this amount.',
  6009: 'The reserve state is stale and needs a refresh.',
  6010: 'The withdraw amount is too small.',
  6011: 'The withdraw amount is larger than this position.',
  6012: 'The borrow amount is too small after fees.',
  6013: 'The borrow amount is too large for the deposited collateral.',
  6014: 'The repay amount is too small.',
  6017: 'The obligation state is stale and needs a refresh.',
  6018: 'This obligation already uses the maximum number of reserves.',
  6019: 'This wallet does not own the obligation.',
  6020: 'This obligation has no deposits.',
  6021: 'This obligation has no borrows.',
  6029: 'The oracle config for this reserve is invalid.',
  6038: 'The Scope price account could not be read.',
  6039: 'The oracle price is too old.',
  6040: 'The oracle price diverges too far from the TWAP.',
  6042: 'The market is in emergency mode.',
  6044: 'The oracle price is not valid.',
  6047: 'The oracle price is zero.',
  6048: 'The oracle price confidence interval is too wide.',
  6052: 'No oracle price was found for this reserve.',
  6056: 'The Scope price account does not match this reserve.',
  6064: 'The withdrawal cap for this reserve is reached.',
  6073: 'This reserve is deprecated.',
  6082: 'This reserve is obsolete.',
  6088: 'Borrowing is disabled for this reserve.',
  6089: 'This borrow would exceed the reserve borrow limit.',
  6090: 'This deposit would exceed the reserve deposit limit.',
  6092: 'The remaining obligation value would be too small.',
  6108: 'This mint uses a Token-2022 extension that Kamino does not support.',
  6116: 'The maximum withdrawable value of this collateral is zero.',
  6139: 'This reserve has reached its debt maturity.',
  6151: 'The token account is frozen or otherwise unusable.',
  6175: 'This reserve is in emergency mode.',
};

const TOKEN_ERRORS = {
  1: 'The wallet does not have enough of this token.',
};

export function decodeSimulationError(err, logs) {
  if (err == null) return null;
  const custom = customCode(err);
  if (custom != null) {
    if (KLEND_ERRORS[custom]) return KLEND_ERRORS[custom];
    if (TOKEN_ERRORS[custom] && mentionsTokenProgram(logs)) return TOKEN_ERRORS[custom];
    return `The program rejected this action (code ${custom}).`;
  }
  const text = stringifyError(err);
  if (/InvalidAccountForFee/i.test(text)) {
    return 'This wallet cannot pay the transaction fee. It may have no SOL.';
  }
  if (/insufficient/i.test(text) && /lamport|fund/i.test(text)) {
    return 'The wallet does not have enough SOL for fees or rent.';
  }
  if (/insufficient/i.test(text)) return 'The wallet does not have enough of this token.';
  if (/blockhash/i.test(text)) return 'The recent blockhash is no longer valid.';
  if (/computational budget|exceeded CUs|ProgramFailedToComplete|COMPUTE_UNIT/i.test(text)) {
    return 'The simulation ran out of compute units.';
  }
  if (/slippage|SlippageExceeded|too little output|min(?:imum)?(?: amount)? out/i.test(text)) {
    return 'The price moved past the allowed slippage.';
  }
  if (/BlockhashNotFound|BLOCK_HEIGHT_EXCEEDED|expired/i.test(text)) {
    return 'The recent blockhash is no longer valid.';
  }
  if (/MaxLoadedAccountsDataSizeExceeded/i.test(text)) {
    return 'The transaction loaded more account data than the limit allows.';
  }
  if (/AccountNotFound|missing/i.test(text)) return 'A required account was not found.';
  const fromLogs = decodeLogs(logs);
  if (fromLogs) return fromLogs;
  return 'The simulation failed.';
}

export function decodeTransactionError(err, logs) {
  if (err == null) return null;
  const simulated = decodeSimulationError(err, logs);
  if (simulated && simulated !== 'The simulation failed.') return simulated;
  const text = typeof err === 'string' ? err : stringifyError(err);
  if (/user reject|rejected the request|4001/i.test(text)) {
    return 'The wallet rejected the request.';
  }
  if (/signing disabled/i.test(text)) {
    return 'Signing and sending are turned off.';
  }
  return simulated || 'The transaction failed.';
}

export function summarizeLogs(logs, limit = 8) {
  if (!Array.isArray(logs)) return [];
  const lines = [];
  for (const line of logs) {
    if (typeof line !== 'string') continue;
    const clean = line.replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    lines.push(clean.slice(0, 160));
  }
  return lines.slice(-limit);
}

function customCode(err) {
  if (!err || typeof err !== 'object') return null;
  const instruction = err.InstructionError;
  if (!Array.isArray(instruction) || instruction.length < 2) return null;
  const detail = instruction[1];
  if (detail && typeof detail === 'object' && Number.isInteger(detail.Custom)) return detail.Custom;
  return null;
}

function stringifyError(err) {
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return '';
  }
}

function mentionsTokenProgram(logs) {
  if (!Array.isArray(logs)) return false;
  return logs.some((line) => typeof line === 'string' && /Tokenkeg|TokenzQd|insufficient funds/i.test(line));
}

function decodeLogs(logs) {
  if (!Array.isArray(logs)) return null;
  for (let i = logs.length - 1; i >= 0; i -= 1) {
    const line = logs[i];
    if (typeof line !== 'string') continue;
    if (/insufficient funds/i.test(line)) return 'The wallet does not have enough of this token.';
    if (/insufficient lamports/i.test(line)) return 'The wallet does not have enough SOL for fees or rent.';
    const custom = line.match(/custom program error: 0x([0-9a-f]+)/i);
    if (custom) {
      const code = Number.parseInt(custom[1], 16);
      if (KLEND_ERRORS[code]) return KLEND_ERRORS[code];
    }
  }
  return null;
}
