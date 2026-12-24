import { valueMicroUsd, formatMicroUsd } from './valuation';

export function priceForMint(prices, mint) {
  if (!prices || typeof mint !== 'string') return null;
  const price = prices[mint];
  if (price == null || price === '') return null;
  return price;
}

export function mergeHoldingPrice(row, prices) {
  if (!row || typeof row.raw !== 'bigint' || !Number.isInteger(row.decimals)) {
    return { usdMicro: null, usdLabel: '', price: null };
  }
  const price = priceForMint(prices, row.mint);
  if (price == null) return { usdMicro: null, usdLabel: '', price: null };
  const usdMicro = valueMicroUsd(row.raw, row.decimals, price);
  return {
    usdMicro,
    usdLabel: typeof usdMicro === 'bigint' ? (formatMicroUsd(usdMicro) || '') : '',
    price,
  };
}

export function mergeHoldingsWithPrices(rows, prices) {
  const list = Array.isArray(rows) ? rows : [];
  return list.map((row) => {
    const merged = mergeHoldingPrice(row, prices);
    return { ...row, ...merged };
  });
}
