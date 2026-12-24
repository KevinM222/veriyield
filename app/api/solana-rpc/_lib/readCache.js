// Short-TTL in-memory cache with a bounded size and in-flight coalescing.
// Keys are method plus params. Values are sanitized JSON-RPC results.

export const READ_CACHE_TTL_MS = 8_000;
export const READ_CACHE_MAX_ENTRIES = 256;

export function stableParams(params) {
  try {
    return JSON.stringify(params ?? []);
  } catch {
    return '';
  }
}

export function readCacheKey(method, params) {
  return `${String(method || '')}:${stableParams(params)}`;
}

export function createReadCache({
  ttlMs = READ_CACHE_TTL_MS,
  maxEntries = READ_CACHE_MAX_ENTRIES,
  now = () => Date.now(),
} = {}) {
  const store = new Map();
  const inflight = new Map();
  const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : READ_CACHE_TTL_MS;
  const cap = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : READ_CACHE_MAX_ENTRIES;

  function evictExpired(clock) {
    for (const [key, entry] of store) {
      if (!entry || entry.expires <= clock) store.delete(key);
    }
  }

  function evictOverflow() {
    while (store.size > cap) {
      const oldest = store.keys().next().value;
      if (oldest === undefined) break;
      store.delete(oldest);
    }
  }

  function get(key) {
    const clock = now();
    evictExpired(clock);
    const entry = store.get(key);
    if (!entry) return undefined;
    store.delete(key);
    store.set(key, entry);
    return entry.value;
  }

  function set(key, value) {
    if (typeof key !== 'string' || !key) return;
    const clock = now();
    evictExpired(clock);
    store.delete(key);
    store.set(key, { expires: clock + ttl, value });
    evictOverflow();
  }

  function coalesce(key, loader) {
    const cached = get(key);
    if (cached !== undefined) return Promise.resolve(cached);
    const pending = inflight.get(key);
    if (pending) return pending;
    const flight = Promise.resolve()
      .then(loader)
      .then((value) => {
        if (value !== undefined) set(key, value);
        return value;
      })
      .finally(() => {
        if (inflight.get(key) === flight) inflight.delete(key);
      });
    inflight.set(key, flight);
    return flight;
  }

  function reset() {
    store.clear();
    inflight.clear();
  }

  return {
    get,
    set,
    coalesce,
    reset,
    size: () => {
      evictExpired(now());
      return store.size;
    },
    inflightSize: () => inflight.size,
  };
}

function sharedCache() {
  const root = globalThis;
  if (!root.__veriyieldSolanaReadCache) {
    root.__veriyieldSolanaReadCache = createReadCache();
  }
  return root.__veriyieldSolanaReadCache;
}

export function solanaReadCache() {
  return sharedCache();
}

export function resetSolanaReadCache() {
  sharedCache().reset();
}
