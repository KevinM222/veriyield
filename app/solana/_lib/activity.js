import { formatDisplayAmount, shortenAddress } from './format';
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from './tokens';

export const SYSTEM_PROGRAM_ID = '11111111111111111111111111111111';
const MEMO_PROGRAM_ID = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const TOKEN_PROGRAMS = new Set([TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]);
const BASE58_SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,128}$/;

// Empty until a confirmed Kamino program-id list exists. Callers may pass a
// test set. Instruction names are never mapped to deposit or withdraw.
export const KAMINO_PROGRAM_IDS = Object.freeze([]);

export function isActivitySignature(value) {
  return typeof value === 'string' && BASE58_SIGNATURE.test(value);
}

export function sanitizeMemo(value) {
  const raw = String(value ?? '');
  if (/https?:|\/\//i.test(raw) || /[a-z][a-z0-9+.-]*:/i.test(raw)) return null;
  let text = raw.replace(/<[^>]*>/g, '');
  text = text.replace(/[<>&]/g, '');
  text = text.replace(/[\u0000-\u001F\u007F]/g, '');
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return Array.from(text).slice(0, 80).join('');
}

function asRaw(value) {
  if (typeof value === 'bigint' && value >= 0n) return value;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
  return null;
}

function lookupMint(mint, tokens) {
  if (typeof mint !== 'string') return null;
  for (const token of Array.isArray(tokens) ? tokens : []) {
    if (token?.mint === mint) return token;
  }
  return null;
}

function amountText(raw, decimals) {
  if (raw == null) return null;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) return `${raw.toString()} unscaled`;
  return formatDisplayAmount(raw, decimals) || `${raw.toString()} unscaled`;
}

function mintTotals(rows, wallet) {
  const totals = new Map();
  if (!Array.isArray(rows)) return totals;
  for (const row of rows) {
    if (!row || row.owner !== wallet || typeof row.mint !== 'string' || !row.mint) continue;
    const amount = asRaw(row.uiTokenAmount?.amount);
    if (amount == null) continue;
    const current = totals.get(row.mint) || { amount: 0n, decimals: null };
    const decimals = Number.isInteger(row.uiTokenAmount?.decimals) ? row.uiTokenAmount.decimals : current.decimals;
    totals.set(row.mint, { amount: current.amount + amount, decimals });
  }
  return totals;
}

function scaledAbs(abs, decimals) {
  const scale = Number.isInteger(decimals) && decimals >= 0 && decimals <= 18 ? decimals : 0;
  return abs * (10n ** BigInt(18 - scale));
}

function walletMintMove(transaction, wallet, direction, preferredMint) {
  const pre = mintTotals(transaction?.meta?.preTokenBalances, wallet);
  const post = mintTotals(transaction?.meta?.postTokenBalances, wallet);
  const moves = [];
  for (const mint of new Set([...pre.keys(), ...post.keys()])) {
    const before = pre.get(mint);
    const after = post.get(mint);
    const delta = (after?.amount ?? 0n) - (before?.amount ?? 0n);
    if (delta === 0n) continue;
    if (direction === 'out' && delta > 0n) continue;
    if (direction === 'in' && delta < 0n) continue;
    const abs = delta < 0n ? -delta : delta;
    const decimals = after?.decimals ?? before?.decimals ?? null;
    moves.push({ mint, delta, abs, decimals, rank: scaledAbs(abs, decimals) });
  }
  if (preferredMint) {
    const named = moves.find((move) => move.mint === preferredMint);
    if (named) return named;
  }
  let best = null;
  for (const move of moves) {
    if (!best || move.rank > best.rank || (move.rank === best.rank && move.mint < best.mint)) best = move;
  }
  return best;
}

function tokenRowFromMove(move, tokens) {
  const known = lookupMint(move.mint, tokens);
  const decimals = Number.isInteger(move.decimals) ? move.decimals : known?.decimals;
  return {
    label: 'Token transfer',
    direction: move.delta > 0n ? 'in' : 'out',
    amount: amountText(move.abs, decimals),
    symbol: known?.symbol || shortenAddress(move.mint),
    name: known?.name || 'Unverified token',
    unverified: !known,
  };
}

function tokenRowNeedsBalance(row) {
  if (!row || row.label !== 'Token transfer') return false;
  if (!row.direction || !row.symbol) return true;
  return typeof row.amount === 'string' && row.amount.endsWith(' unscaled');
}

function directionFor(info, wallet) {
  if (!info || typeof info !== 'object') return null;
  const outgoing = ['source', 'authority', 'multisigAuthority', 'sourceOwner'].some((key) => info[key] === wallet);
  const incoming = ['destination', 'destinationOwner'].some((key) => info[key] === wallet);
  if (outgoing) return 'out';
  if (incoming) return 'in';
  return null;
}

function instructionsOf(transaction) {
  const found = [];
  const top = transaction?.transaction?.message?.instructions;
  if (Array.isArray(top)) found.push(...top);
  const inner = transaction?.meta?.innerInstructions;
  if (Array.isArray(inner)) {
    for (const group of inner) {
      if (Array.isArray(group?.instructions)) found.push(...group.instructions);
    }
  }
  return found;
}

function memoFrom(instruction) {
  const program = instruction?.program;
  const programId = instruction?.programId;
  const memoProgram = program === 'spl-memo' || programId === MEMO_PROGRAM_ID;
  if (!memoProgram) return undefined;
  const parsed = instruction?.parsed;
  if (typeof parsed === 'string') return parsed;
  if (parsed && typeof parsed === 'object' && typeof parsed.info === 'string') return parsed.info;
  if (typeof instruction?.data === 'string') return instruction.data;
  return '';
}

function classifyInstruction(instruction, wallet, tokens, kaminoPrograms) {
  const parsed = instruction?.parsed;
  const info = parsed && typeof parsed === 'object' ? parsed.info : null;
  const type = parsed && typeof parsed === 'object' ? parsed.type : '';
  const programId = instruction?.programId;
  const direction = directionFor(info, wallet);

  if (programId === SYSTEM_PROGRAM_ID && type === 'transfer' && direction) {
    const raw = asRaw(info?.lamports);
    return {
      label: 'SOL transfer',
      direction,
      amount: amountText(raw, 9),
      symbol: 'SOL',
      name: 'SOL',
      unverified: false,
    };
  }

  const tokenProgram = TOKEN_PROGRAMS.has(programId) || instruction?.program === 'spl-token' || instruction?.program === 'spl-token-2022';
  if (tokenProgram && (type === 'transfer' || type === 'transferChecked')) {
    const mint = typeof info?.mint === 'string' ? info.mint : '';
    const known = lookupMint(mint, tokens);
    const raw = asRaw(info?.tokenAmount?.amount ?? info?.amount);
    const parsedDecimals = info?.tokenAmount?.decimals ?? info?.decimals;
    const decimals = Number.isInteger(parsedDecimals) ? parsedDecimals : known?.decimals;
    return {
      label: 'Token transfer',
      direction,
      mint,
      amount: amountText(raw, decimals),
      symbol: known?.symbol || (mint ? shortenAddress(mint) : null),
      name: known?.name || 'Unverified token',
      unverified: !known,
    };
  }

  if (programId && kaminoPrograms.has(programId)) {
    return {
      label: 'Kamino',
      direction: null,
      amount: null,
      symbol: null,
      name: null,
      unverified: false,
    };
  }

  return null;
}

export function parseActivityTransaction({
  wallet,
  signature,
  blockTime = null,
  listErr = null,
  transaction = null,
  tokens = [],
  kaminoPrograms = KAMINO_PROGRAM_IDS,
} = {}) {
  if (!isActivitySignature(signature)) return null;
  const programs = kaminoPrograms instanceof Set ? kaminoPrograms : new Set(kaminoPrograms || []);
  const time = Number.isFinite(Number(blockTime)) ? Number(blockTime) * 1000 : null;
  const base = {
    time,
    signature: shortenAddress(signature),
    txSignature: signature,
    direction: null,
    amount: null,
    symbol: null,
    name: null,
    unverified: false,
    memo: null,
  };
  if (listErr || transaction?.meta?.err) return { ...base, label: 'Failed' };
  if (transaction == null) return null;

  let memo = null;
  let chosen = null;
  let hintedMint = '';
  for (const instruction of instructionsOf(transaction)) {
    const memoText = memoFrom(instruction);
    if (memoText !== undefined && memo == null) memo = sanitizeMemo(memoText);
    const classified = classifyInstruction(instruction, wallet, tokens, programs);
    if (!classified) continue;
    if (classified.label === 'Token transfer' && !classified.direction) {
      if (!hintedMint && classified.mint) hintedMint = classified.mint;
      continue;
    }
    if (!chosen) chosen = classified;
    else if (chosen.label === 'Kamino' && classified.label !== 'Kamino') chosen = classified;
  }
  if (tokenRowNeedsBalance(chosen)) {
    const move = walletMintMove(transaction, wallet, chosen.direction, chosen.mint);
    if (move) {
      const filled = tokenRowFromMove(move, tokens);
      chosen = {
        ...chosen,
        direction: chosen.direction || filled.direction,
        amount: filled.amount,
        symbol: filled.symbol,
        name: filled.name,
        unverified: filled.unverified,
      };
    }
  }
  if (!chosen) {
    const move = walletMintMove(transaction, wallet, null, hintedMint);
    if (move) chosen = tokenRowFromMove(move, tokens);
  }
  if (chosen && Object.hasOwn(chosen, 'mint')) delete chosen.mint;
  if (!chosen) {
    return { ...base, label: 'Unknown', memo };
  }
  return { ...base, ...chosen, memo };
}

export function clampActivityPayload(payload, maxBytes = 32 * 1024) {
  const body = {
    ok: true,
    partial: Boolean(payload?.partial),
    rows: Array.isArray(payload?.rows) ? payload.rows.slice() : [],
  };
  while (Buffer.byteLength(JSON.stringify(body)) > maxBytes && body.rows.length > 0) {
    body.rows.pop();
    body.partial = true;
  }
  if (Buffer.byteLength(JSON.stringify(body)) > maxBytes) return null;
  return body;
}
