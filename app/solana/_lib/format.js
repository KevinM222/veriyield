export function shortenAddress(address) {
  const text = String(address || '');
  if (text.length <= 8) return text;
  return `${text.slice(0, 4)}…${text.slice(-4)}`;
}

function asRawBigInt(raw) {
  if (typeof raw === 'bigint') return raw;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || !Number.isInteger(raw)) return null;
    return BigInt(raw);
  }
  const text = String(raw ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  return BigInt(text);
}

// Match the dashboard balance display: 0, <0.0001, or 4 decimal places.
export function formatAmount(raw, decimals) {
  const value = asRawBigInt(raw);
  if (value == null || value < 0n) return null;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  if (value === 0n) return '0';

  const scale = 10n ** BigInt(decimals);
  const whole = value / scale;
  const fraction = value % scale;
  const fracStr = fraction.toString().padStart(decimals, '0');

  let digits;
  let wholeOut = whole;
  if (decimals <= 4) {
    digits = fracStr.padEnd(4, '0');
  } else {
    const head = fracStr.slice(0, 4);
    const rest = fracStr.slice(4);
    let rounded = BigInt(head);
    if (rest.length > 0 && rest[0] >= '5') rounded += 1n;
    if (rounded >= 10000n) {
      rounded = 0n;
      wholeOut += 1n;
    }
    digits = rounded.toString().padStart(4, '0');
  }

  if (wholeOut === 0n && digits === '0000') return '<0.0001';
  return `${wholeOut.toString()}.${digits}`;
}

export function formatUpdatedAt(timestamp) {
  const value = Number(timestamp);
  if (!Number.isFinite(value) || value <= 0) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function formatDisplayAmount(raw, decimals) {
  const text = formatAmount(raw, decimals);
  if (!text || text.startsWith('<')) return text;
  const [whole, frac] = text.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac == null ? grouped : `${grouped}.${frac}`;
}
