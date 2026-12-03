export const SOL_MINT = 'So11111111111111111111111111111111111111112';

const CENT = 1_000_000n;

function decimalsOk(decimals) {
  return Number.isInteger(decimals) && decimals >= 0 && decimals <= 18;
}

function divRound(numerator, denominator) {
  if (denominator <= 0n || numerator < 0n) return null;
  return (numerator + denominator / 2n) / denominator;
}

export function asTokenRaw(value) {
  if (typeof value === 'bigint' && value >= 0n) return value;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
  return null;
}

export function decimalToScaled(value, scale = 8) {
  if (!Number.isInteger(scale) || scale < 0 || scale > 18) return null;
  const text = typeof value === 'number' ? value.toFixed(scale) : String(value ?? '').trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) return null;
  const [whole, frac = ''] = text.split('.');
  return BigInt(whole + frac.slice(0, scale).padEnd(scale, '0'));
}

export function uiToRaw(value, decimals) {
  if (!decimalsOk(decimals)) return null;
  const text = String(value ?? '').trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) return null;
  const [whole, frac = ''] = text.split('.');
  return BigInt(whole + frac.slice(0, decimals).padEnd(decimals, '0'));
}

export function valueMicroUsd(raw, decimals, priceText) {
  if (typeof raw !== 'bigint' || raw < 0n || !decimalsOk(decimals)) return null;
  if (raw === 0n) return 0n;
  const price = decimalToScaled(priceText, 8);
  if (price == null) return null;
  return divRound(raw * price, 10n ** BigInt(decimals));
}

function grouped(value) {
  return value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function formatMicroUsd(micro) {
  if (typeof micro !== 'bigint' || micro < 0n) return null;
  if (micro === 0n) return '$0';
  if (micro < CENT / 2n) return '<$0.01';
  const cents = (micro + CENT / 2n) / CENT;
  const dollars = cents / 100n;
  const rem = (cents % 100n).toString().padStart(2, '0');
  if (dollars >= 1_000_000_000n) {
    const scaled = (dollars * 100n) / 1_000_000_000n;
    return `$${grouped(scaled / 100n)}.${(scaled % 100n).toString().padStart(2, '0')}B`;
  }
  if (dollars >= 1_000_000n) {
    const scaled = (dollars * 100n) / 1_000_000n;
    return `$${grouped(scaled / 100n)}.${(scaled % 100n).toString().padStart(2, '0')}M`;
  }
  if (dollars >= 1000n) return `$${grouped(dollars)}`;
  return `$${dollars}.${rem}`;
}

function apyRatio(apyDecimal) {
  const text = String(apyDecimal ?? '').trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) return null;
  const [whole, frac = ''] = text.split('.');
  return { num: BigInt(whole + frac), den: 10n ** BigInt(frac.length || 0) };
}

function annualMicro(valueMicro, apyDecimal) {
  const ratio = apyRatio(apyDecimal);
  if (valueMicro == null || !ratio) return null;
  return divRound(valueMicro * ratio.num, ratio.den);
}

function productFor(position, products) {
  const kind = position?.kind === 'Earn' ? 'earn' : 'lend';
  return (products || []).find((product) => `${product.id}:${kind}` === position?.id) || null;
}

export function buildPortfolioValue({
  solRaw = null,
  holdings = [],
  positions = [],
  products = [],
  prices = {},
  tokens = [],
} = {}) {
  const lines = [];
  let missing = false;
  const add = (line) => {
    if (line.micro == null) missing = true;
    else if (line.micro > 0n) lines.push(line);
  };

  if (typeof solRaw === 'bigint' && solRaw > 0n) {
    add({
      key: 'sol',
      symbol: 'SOL',
      kind: 'Wallet',
      micro: valueMicroUsd(solRaw, 9, prices[SOL_MINT]),
    });
  }

  for (const row of holdings || []) {
    const token = row?.token;
    if (!token || typeof row.raw !== 'bigint' || row.raw <= 0n) continue;
    add({
      key: token.mint,
      symbol: token.symbol,
      kind: 'Wallet',
      micro: valueMicroUsd(row.raw, token.decimals, prices[token.mint]),
    });
  }

  let annual = 0n;
  let annualKnown = false;
  for (const position of positions || []) {
    const product = productFor(position, products);
    const token = (tokens || []).find((item) => item.symbol === product?.symbol);
    const raw = token ? uiToRaw(position.depositedExact, token.decimals) : null;
    const micro = token && raw != null ? valueMicroUsd(raw, token.decimals, prices[token.mint]) : null;
    add({
      key: position.id || position.symbol,
      symbol: token?.symbol || position.symbol || 'Position',
      kind: 'Kamino',
      micro,
    });
    const yieldMicro = annualMicro(micro, product?.supplyApyDecimal);
    if (yieldMicro == null) {
      if (micro != null && micro > 0n) missing = true;
    } else {
      annual += yieldMicro;
      annualKnown = true;
    }
  }

  const total = lines.reduce((sum, line) => sum + line.micro, 0n);
  const allocation = lines.map((line) => ({
    key: line.key,
    symbol: line.symbol,
    kind: line.kind,
    label: formatMicroUsd(line.micro),
    bps: total > 0n ? Number((line.micro * 10000n) / total) : 0,
  }));
  const used = allocation.reduce((sum, line) => sum + line.bps, 0);
  if (allocation.length > 0 && total > 0n && used < 10000) {
    const largest = allocation.reduce((best, line) => (line.bps > best.bps ? line : best), allocation[0]);
    largest.bps += 10000 - used;
  }

  return {
    lines: lines.map((line) => ({ ...line, label: formatMicroUsd(line.micro) })),
    totalLabel: missing && lines.length === 0 ? null : formatMicroUsd(total),
    partial: missing,
    allocation: allocation.map((line) => ({
      ...line,
      percent: `${(line.bps / 100).toFixed(2)}%`,
    })),
    annualLabel: annualKnown ? formatMicroUsd(annual) : null,
  };
}
