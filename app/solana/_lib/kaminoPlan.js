import { formatDisplayAmount } from './format';
import { sumListedBalances } from './holdings';
import { formatMicroUsd, valueMicroUsd } from './valuation';

export const STALE_AFTER_MS = 120_000;

function decimalsOk(decimals) {
  return Number.isInteger(decimals) && decimals >= 0 && decimals <= 18;
}

function divRound(numerator, denominator) {
  if (denominator <= 0n) return null;
  if (numerator < 0n) return null;
  return (numerator + denominator / 2n) / denominator;
}

export function rawToInput(raw, decimals) {
  if (typeof raw !== 'bigint' || raw < 0n || !decimalsOk(decimals)) return '';
  const scale = 10n ** BigInt(decimals);
  const whole = raw / scale;
  const frac = (raw % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${whole.toString()}.${frac}` : whole.toString();
}

export function parseUiToRaw(input, decimals) {
  const text = String(input ?? '').trim();
  if (!text) return { ok: false, reason: 'empty' };
  if (!decimalsOk(decimals)) return { ok: false, reason: 'invalid' };
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) return { ok: false, reason: 'invalid' };
  const [whole, frac = ''] = text.split('.');
  if (frac.length > decimals) return { ok: false, reason: 'invalid' };
  const raw = BigInt(whole + frac.padEnd(decimals, '0'));
  if (raw === 0n) return { ok: false, reason: 'zero', raw };
  return { ok: true, raw };
}

function apyRatio(apyDecimal) {
  if (apyDecimal == null || apyDecimal === '') return null;
  const text = String(apyDecimal).trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) return null;
  const [whole, frac = ''] = text.split('.');
  return { num: BigInt(whole + frac), den: 10n ** BigInt(frac.length) };
}

function showRaw(raw, decimals) {
  if (raw == null) return null;
  return formatDisplayAmount(raw, decimals);
}

export function estimateYield(raw, decimals, apyDecimal) {
  if (typeof raw !== 'bigint' || raw < 0n || !decimalsOk(decimals)) return null;
  const ratio = apyRatio(apyDecimal);
  if (!ratio) return null;
  const yearly = divRound(raw * ratio.num, ratio.den);
  const monthly = divRound(raw * ratio.num, ratio.den * 12n);
  const daily = divRound(raw * ratio.num, ratio.den * 365n);
  if (yearly == null || monthly == null || daily == null) return null;
  return {
    daily: showRaw(daily, decimals),
    monthly: showRaw(monthly, decimals),
    yearly: showRaw(yearly, decimals),
  };
}

function exactToRaw(exact, decimals) {
  if (exact == null || exact === '') return 0n;
  if (!decimalsOk(decimals)) return null;
  const text = String(exact).trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) return null;
  const [whole, frac = ''] = text.split('.');
  return BigInt(whole + frac.slice(0, decimals).padEnd(decimals, '0'));
}

export function buildDepositPlan({
  input,
  decimals,
  balanceRaw = null,
  apyDecimal = null,
  currentExact = null,
} = {}) {
  const parsed = parseUiToRaw(input, decimals);
  const currentRaw = exactToRaw(currentExact, decimals);
  const current = currentRaw == null ? null : showRaw(currentRaw, decimals);
  if (!parsed.ok) {
    return {
      status: parsed.reason,
      raw: parsed.raw ?? null,
      yields: null,
      current,
      projected: null,
    };
  }
  if (typeof balanceRaw !== 'bigint') {
    return {
      status: 'balance-unavailable',
      raw: parsed.raw,
      yields: estimateYield(parsed.raw, decimals, apyDecimal),
      current,
      projected: null,
    };
  }
  if (parsed.raw > balanceRaw) {
    return {
      status: 'insufficient',
      raw: parsed.raw,
      yields: estimateYield(parsed.raw, decimals, apyDecimal),
      current,
      projected: null,
    };
  }
  const projectedRaw = currentRaw == null ? null : currentRaw + parsed.raw;
  return {
    status: 'ok',
    raw: parsed.raw,
    yields: estimateYield(parsed.raw, decimals, apyDecimal),
    current,
    projected: projectedRaw == null ? null : showRaw(projectedRaw, decimals),
  };
}

export function buildWithdrawPlan({
  input,
  decimals,
  positionExact = null,
  priceText = null,
} = {}) {
  const hasPosition = positionExact != null && String(positionExact).trim() !== '';
  const positionRaw = hasPosition ? exactToRaw(positionExact, decimals) : null;
  const current = positionRaw == null ? null : showRaw(positionRaw, decimals);
  const parsed = parseUiToRaw(input, decimals);
  const valueLabel = (raw) => {
    if (typeof raw !== 'bigint' || priceText == null || priceText === '') return null;
    return formatMicroUsd(valueMicroUsd(raw, decimals, priceText));
  };
  if (!hasPosition || positionRaw == null) {
    return {
      status: 'no-position',
      raw: parsed.ok ? parsed.raw : null,
      current,
      projected: null,
      valueLabel: null,
      positionRaw,
    };
  }
  if (!parsed.ok) {
    return {
      status: parsed.reason,
      raw: parsed.raw ?? null,
      current,
      projected: null,
      valueLabel: null,
      positionRaw,
    };
  }
  if (parsed.raw > positionRaw) {
    return {
      status: 'insufficient',
      raw: parsed.raw,
      current,
      projected: null,
      valueLabel: valueLabel(parsed.raw),
      positionRaw,
    };
  }
  return {
    status: 'ok',
    raw: parsed.raw,
    current,
    projected: showRaw(positionRaw - parsed.raw, decimals),
    valueLabel: valueLabel(parsed.raw),
    positionRaw,
  };
}

function apySortValue(product) {
  const ratio = apyRatio(product?.supplyApyDecimal);
  if (!ratio || ratio.den === 0n) return null;
  return Number(ratio.num) / Number(ratio.den);
}

export function viewProducts(products, { kind = 'all', symbol = 'all', sort = 'apy' } = {}) {
  const rows = (Array.isArray(products) ? products : []).filter((product) => {
    if (kind !== 'all' && product?.kind !== kind) return false;
    if (symbol !== 'all' && product?.symbol !== symbol) return false;
    return Boolean(product?.id);
  });
  const copy = [...rows];
  copy.sort((left, right) => {
    if (sort === 'tvl') {
      const delta = (right.tvlNumber || 0) - (left.tvlNumber || 0);
      if (delta !== 0) return delta;
    } else if (sort === 'token') {
      const bySymbol = String(left.symbol).localeCompare(String(right.symbol));
      if (bySymbol !== 0) return bySymbol;
      if (left.kind !== right.kind) return left.kind === 'Lend' ? -1 : 1;
    } else {
      const leftApy = apySortValue(left);
      const rightApy = apySortValue(right);
      if (leftApy == null && rightApy != null) return 1;
      if (leftApy != null && rightApy == null) return -1;
      if (leftApy != null && rightApy != null && leftApy !== rightApy) return rightApy - leftApy;
    }
    return String(left.name).localeCompare(String(right.name));
  });
  return copy;
}

export function tokenBalanceRaw(snapshot, token) {
  if (!snapshot || !token?.mint) return null;
  const group = token.program === 'token-2022' ? snapshot.token2022 : snapshot.spl;
  if (!group?.ok || !Array.isArray(group.accounts)) return null;
  const row = sumListedBalances([group.accounts], [token])[0];
  return row?.raw ?? 0n;
}

export function isStale(updatedAt, now, maxAgeMs = STALE_AFTER_MS) {
  const updated = Number(updatedAt);
  const clock = Number(now);
  if (!Number.isFinite(updated) || updated <= 0 || !Number.isFinite(clock)) return false;
  return clock - updated > maxAgeMs;
}
