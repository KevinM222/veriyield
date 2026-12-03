export const WATCHLIST_STORAGE_KEY = 'veriyield.solana.watchlist';
export const MAX_WATCH = 10;
export const MAX_STORED_CHARS = 4096;
export const CHANGE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MATERIAL_HUNDREDTHS = 25n;
const PRODUCT_ID = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const APY_TEXT = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;

export function emptyWatch() {
  return { ids: [], seen: {}, dismissed: '' };
}

export function isProductId(value) {
  return typeof value === 'string' && PRODUCT_ID.test(value);
}

function isApy(value) {
  return typeof value === 'string' && APY_TEXT.test(value);
}

function pointsHundredths(apy) {
  const [whole, frac = ''] = apy.split('.');
  const digits = `${whole}${frac}`.replace(/^0+(?=\d)/, '') || '0';
  const denominator = 10n ** BigInt(frac.length);
  const numerator = BigInt(digits) * 10000n;
  return (numerator + denominator / 2n) / denominator;
}

function formatHundredths(value) {
  const abs = value < 0n ? -value : value;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${whole.toString()}.${frac}`;
}

function seenAt(value) {
  const at = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(at) || at < 1_577_836_800_000 || at > 4_102_444_800_000) return null;
  return Math.trunc(at);
}

export function parseWatchStore(text) {
  if (typeof text !== 'string' || !text || text.length > MAX_STORED_CHARS) return emptyWatch();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return emptyWatch();
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return emptyWatch();
  const ids = [];
  for (const id of Array.isArray(data.ids) ? data.ids : []) {
    if (ids.length >= MAX_WATCH) break;
    if (!isProductId(id) || ids.includes(id)) continue;
    ids.push(id);
  }
  const seen = {};
  const rawSeen = data.seen && typeof data.seen === 'object' && !Array.isArray(data.seen) ? data.seen : {};
  for (const id of ids) {
    const row = rawSeen[id];
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const apy = typeof row.apy === 'string' ? row.apy.trim() : '';
    const at = seenAt(row.at);
    if (!isApy(apy) || at == null) continue;
    seen[id] = { apy, at };
  }
  const dismissed = typeof data.dismissed === 'string' && data.dismissed.length <= 800 ? data.dismissed : '';
  return { ids, seen, dismissed };
}

export function loadWatch(storage) {
  try {
    return parseWatchStore(storage.getItem(WATCHLIST_STORAGE_KEY));
  } catch {
    return emptyWatch();
  }
}

export function saveWatch(storage, state) {
  try {
    const clean = parseWatchStore(JSON.stringify({
      ids: state?.ids || [],
      seen: state?.seen || {},
      dismissed: typeof state?.dismissed === 'string' ? state.dismissed : '',
    }));
    const text = JSON.stringify(clean);
    if (text.length > MAX_STORED_CHARS) return false;
    storage.setItem(WATCHLIST_STORAGE_KEY, text);
    return true;
  } catch {
    return false;
  }
}

export function toggleWatch(state, id, apy, now) {
  const current = parseWatchStore(JSON.stringify({
    ids: state?.ids || [],
    seen: state?.seen || {},
    dismissed: state?.dismissed || '',
  }));
  if (!isProductId(id)) return current;
  if (current.ids.includes(id)) {
    const seen = { ...current.seen };
    delete seen[id];
    return { ids: current.ids.filter((item) => item !== id), seen, dismissed: current.dismissed };
  }
  if (current.ids.length >= MAX_WATCH) return current;
  const seen = { ...current.seen };
  const at = seenAt(now);
  if (isApy(typeof apy === 'string' ? apy.trim() : '') && at != null) {
    seen[id] = { apy: apy.trim(), at };
  }
  return { ids: [...current.ids, id], seen, dismissed: current.dismissed };
}

export function rateChange({ previousApy, previousAt, currentApy, now } = {}) {
  if (!isApy(previousApy) || !isApy(currentApy)) return null;
  const at = seenAt(previousAt);
  const clock = seenAt(now);
  if (at == null || clock == null) return null;
  const age = clock - at;
  if (age < 0 || age > CHANGE_MAX_AGE_MS) return null;
  const delta = pointsHundredths(currentApy) - pointsHundredths(previousApy);
  const direction = delta === 0n ? 'flat' : delta > 0n ? 'up' : 'down';
  return { direction, points: formatHundredths(delta), hundredths: delta, at };
}

export function isMaterialChange(change) {
  if (!change || change.direction === 'flat') return false;
  const abs = change.hundredths < 0n ? -change.hundredths : change.hundredths;
  return abs >= MATERIAL_HUNDREDTHS;
}

export function relativeTime(then, now) {
  const at = seenAt(then);
  const clock = seenAt(now);
  if (at == null || clock == null) return '';
  const delta = clock - at;
  if (delta < 0 || delta > CHANGE_MAX_AGE_MS) return '';
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (delta < minute) return 'just now';
  if (delta < hour) {
    const count = Math.floor(delta / minute);
    return count === 1 ? '1 minute ago' : `${count} minutes ago`;
  }
  if (delta < day) {
    const count = Math.floor(delta / hour);
    return count === 1 ? '1 hour ago' : `${count} hours ago`;
  }
  const count = Math.floor(delta / day);
  return count === 1 ? '1 day ago' : `${count} days ago`;
}

export function formatRateChange(change, now) {
  if (!change || change.direction === 'flat') return '';
  const when = relativeTime(change.at, now);
  if (!when) return '';
  return `APY ${change.direction} ${change.points} pts since ${when}. Delayed and variable.`;
}

export function changeFingerprint(moves) {
  return (Array.isArray(moves) ? moves : [])
    .map((move) => `${move.id}:${move.hundredths.toString()}`)
    .sort()
    .join('|')
    .slice(0, 800);
}

function catalogOf(products) {
  const map = new Map();
  for (const product of Array.isArray(products) ? products : []) {
    if (product && isProductId(product.id)) map.set(product.id, product);
  }
  return map;
}

export function planWatchVisit(state, products, now) {
  const store = parseWatchStore(JSON.stringify({
    ids: state?.ids || [],
    seen: state?.seen || {},
    dismissed: state?.dismissed || '',
  }));
  const catalog = catalogOf(products);
  const ids = catalog.size > 0 ? store.ids.filter((id) => catalog.has(id)) : store.ids;
  const changes = [];
  const seen = {};
  for (const id of ids) {
    const product = catalog.get(id);
    const prev = store.seen[id];
    if (!product) {
      if (prev) seen[id] = prev;
      continue;
    }
    const currentApy = typeof product.supplyApyDecimal === 'string' ? product.supplyApyDecimal.trim() : '';
    const change = prev
      ? rateChange({ previousApy: prev.apy, previousAt: prev.at, currentApy, now })
      : null;
    if (change && change.direction !== 'flat') {
      changes.push({
        id,
        name: typeof product.name === 'string' && product.name ? product.name : 'Product',
        direction: change.direction,
        points: change.points,
        hundredths: change.hundredths,
        at: change.at,
      });
    }
    if (change && isMaterialChange(change) && prev) {
      seen[id] = prev;
    } else if (isApy(currentApy) && seenAt(now) != null) {
      seen[id] = { apy: currentApy, at: seenAt(now) };
    } else if (prev) {
      seen[id] = prev;
    }
  }
  const moves = changes.filter((change) => isMaterialChange(change));
  const fingerprint = changeFingerprint(moves);
  return {
    changes,
    moves,
    fingerprint,
    showSummary: moves.length > 0 && fingerprint !== store.dismissed,
    next: { ids, seen, dismissed: store.dismissed },
  };
}

export function acknowledgeWatch(state, products, now) {
  const plan = planWatchVisit(state, products, now);
  if (!plan.showSummary) return plan.next;
  const catalog = catalogOf(products);
  const seen = { ...plan.next.seen };
  const at = seenAt(now);
  for (const move of plan.moves) {
    const product = catalog.get(move.id);
    const apy = typeof product?.supplyApyDecimal === 'string' ? product.supplyApyDecimal.trim() : '';
    if (isApy(apy) && at != null) seen[move.id] = { apy, at };
  }
  return { ids: plan.next.ids, seen, dismissed: plan.fingerprint };
}

export function formatChangeSummary(moves) {
  const rows = Array.isArray(moves) ? moves : [];
  if (!rows.length) return '';
  const parts = rows.slice(0, 3).map((move) => `${move.name} is ${move.direction} ${move.points} pts`);
  const extra = rows.length > 3 ? `, and ${rows.length - 3} more` : '';
  return `What changed: ${parts.join(', ')}${extra}. Rates are delayed and variable.`;
}
