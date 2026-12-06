import { estimateYield } from './kaminoPlan';
import { formatMicroUsd, uiToRaw, valueMicroUsd } from './valuation';

function ratio(apyDecimal) {
  const text = String(apyDecimal ?? '').trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) return null;
  const [whole, frac = ''] = text.split('.');
  return { num: BigInt(whole + frac), den: 10n ** BigInt(frac.length || 0) };
}

function divRound(numerator, denominator) {
  if (denominator <= 0n || numerator < 0n) return null;
  return (numerator + denominator / 2n) / denominator;
}

function hundredths(apyDecimal) {
  const parts = ratio(apyDecimal);
  if (!parts) return null;
  return divRound(parts.num * 10000n, parts.den);
}

function formatHundredths(value) {
  const abs = value < 0n ? -value : value;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${whole.toString()}.${frac}%`;
}

function matchedProduct(position, products) {
  if (!position?.id) return null;
  const kind = position.kind === 'Earn' ? 'earn' : 'lend';
  return (products || []).find((product) => `${product?.id}:${kind}` === position.id) || null;
}

function matchedToken(product, tokens) {
  if (!product) return null;
  return (tokens || []).find((token) => token?.symbol === product.symbol && token?.decimals === product.decimals) || null;
}

export function buildYieldSummary({
  positions = [],
  products = [],
  tokens = [],
  prices = {},
} = {}) {
  const list = Array.isArray(positions) ? positions : [];
  if (list.length === 0) {
    return {
      empty: true,
      rows: [],
      unread: 0,
      unweighted: 0,
      weightedApy: null,
      yearlyLabel: null,
      monthlyLabel: null,
    };
  }

  const rows = [];
  let unread = 0;
  let unweighted = 0;
  const weights = [];
  let yearly = 0n;
  let monthly = 0n;
  let usdKnown = false;

  for (const position of list) {
    const product = matchedProduct(position, products);
    const token = matchedToken(product, tokens);
    const raw = token ? uiToRaw(position?.depositedExact, token.decimals) : null;
    const yields = raw != null ? estimateYield(raw, token.decimals, product?.supplyApyDecimal) : null;
    if (!product || raw == null || !yields) {
      unread += 1;
      continue;
    }
    const apy = hundredths(product.supplyApyDecimal);
    const micro = valueMicroUsd(raw, token.decimals, prices?.[token.mint]);
    const priced = micro != null && micro > 0n && apy != null;
    if (priced) {
      const yearlyMicro = divRound(micro * ratio(product.supplyApyDecimal).num, ratio(product.supplyApyDecimal).den);
      const monthlyMicro = divRound(micro * ratio(product.supplyApyDecimal).num, ratio(product.supplyApyDecimal).den * 12n);
      if (yearlyMicro == null || monthlyMicro == null) {
        unweighted += 1;
      } else {
        weights.push({ micro, hundredths: apy });
        yearly += yearlyMicro;
        monthly += monthlyMicro;
        usdKnown = true;
      }
    } else {
      unweighted += 1;
    }
    rows.push({
      id: position.id,
      symbol: token.symbol,
      source: 'Kamino',
      apy: typeof product.supplyApy === 'string' && product.supplyApy ? product.supplyApy : (apy == null ? null : formatHundredths(apy)),
      yearly: yields.yearly,
      monthly: yields.monthly,
    });
  }

  const total = weights.reduce((sum, item) => sum + item.micro, 0n);
  let weightedApy = null;
  if (total > 0n) {
    const acc = weights.reduce((sum, item) => sum + item.micro * item.hundredths, 0n);
    const rounded = (acc + total / 2n) / total;
    weightedApy = acc > 0n && rounded === 0n ? '<0.01%' : formatHundredths(rounded);
  }

  return {
    empty: rows.length === 0,
    rows,
    unread,
    unweighted,
    weightedApy,
    yearlyLabel: usdKnown ? formatMicroUsd(yearly) : null,
    monthlyLabel: usdKnown ? formatMicroUsd(monthly) : null,
  };
}
