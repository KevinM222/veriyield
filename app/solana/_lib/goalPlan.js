import { formatDisplayAmount } from './format';
import { parseUiToRaw } from './kaminoPlan';

export const MAX_GOAL_MONTHS = 36;
export const MAX_COMPARE = 3;

function decimalsOk(decimals) {
  return Number.isInteger(decimals) && decimals >= 0 && decimals <= 18;
}

function divRound(numerator, denominator) {
  if (denominator <= 0n || numerator < 0n) return null;
  return (numerator + denominator / 2n) / denominator;
}

function ceilDiv(numerator, denominator) {
  if (denominator <= 0n || numerator < 0n) return null;
  return (numerator + denominator - 1n) / denominator;
}

function apyRatio(apyDecimal) {
  const text = String(apyDecimal ?? '').trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) return null;
  const [whole, frac = ''] = text.split('.');
  return { num: BigInt(whole + frac), den: 10n ** BigInt(frac.length || 0) };
}

export function compareNote(kind) {
  if (kind === 'Earn') {
    return 'Variable rate. Earn vault, strategy managed. Rates are delayed.';
  }
  return 'Variable rate. Lending rate moves with utilization. Rates are delayed.';
}

export function toggleCompare(current, key) {
  const list = (Array.isArray(current) ? current : []).filter((item) => typeof item === 'string' && item);
  if (list.includes(key)) return list.filter((item) => item !== key);
  if (!key || list.length >= MAX_COMPARE) return list;
  return [...list, key];
}

export function buildGoalPlan({
  principalInput,
  decimals,
  apyDecimal,
  targetInput,
  horizonInput,
} = {}) {
  const principal = parseUiToRaw(principalInput, decimals);
  if (!principal.ok) {
    return { status: principal.reason, rows: [], months: null, timeLabel: null };
  }
  const target = parseUiToRaw(targetInput, decimals);
  if (!target.ok) {
    return {
      status: target.reason === 'zero' ? 'target-zero' : target.reason === 'empty' ? 'empty-target' : 'invalid-target',
      rows: [],
      months: null,
      timeLabel: null,
    };
  }
  const horizonText = String(horizonInput ?? '').trim();
  if (!horizonText) {
    return { status: 'empty-horizon', rows: [], months: null, timeLabel: null };
  }
  if (!/^[1-9]\d*$/.test(horizonText) || !decimalsOk(decimals)) {
    return { status: 'invalid-horizon', rows: [], months: null, timeLabel: null };
  }
  const horizon = Number(horizonText);
  if (horizon > MAX_GOAL_MONTHS) {
    return { status: 'invalid-horizon', rows: [], months: null, timeLabel: null };
  }

  const ratio = apyRatio(apyDecimal);
  const monthly = ratio ? divRound(principal.raw * ratio.num, ratio.den * 12n) : 0n;
  const gain = monthly ?? 0n;
  let months = null;
  let timeLabel = 'No estimate at a 0% rate';
  if (target.raw <= principal.raw) {
    months = 0;
    timeLabel = 'Already at or above the target';
  } else if (gain > 0n) {
    const needed = ceilDiv(target.raw - principal.raw, gain);
    if (needed == null) {
      months = null;
      timeLabel = null;
    } else if (needed > 10_000n) {
      months = null;
      timeLabel = 'Longer than 10,000 months at this rate';
    } else {
      months = Number(needed);
      timeLabel = `${months} months`;
    }
  }

  const rows = [];
  for (let month = 1; month <= horizon; month += 1) {
    const gained = gain * BigInt(month);
    rows.push({
      month,
      gained: formatDisplayAmount(gained, decimals),
      balance: formatDisplayAmount(principal.raw + gained, decimals),
    });
  }
  return { status: 'ok', months, timeLabel, rows };
}
