const CLIENT_TTL_MS = 8_000;
const CLIENT_MAX_ENTRIES = 64;

function sharedClientState() {
  const root = globalThis;
  if (!root.__veriyieldSolanaClientReads) {
    root.__veriyieldSolanaClientReads = {
      cache: new Map(),
      inflight: new Map(),
    };
  }
  return root.__veriyieldSolanaClientReads;
}

export function clientReadKey(parts) {
  try {
    return JSON.stringify(parts);
  } catch {
    return '';
  }
}

function evict(cache) {
  const now = Date.now();
  for (const [key, entry] of cache) {
    if (!entry || entry.expires <= now) cache.delete(key);
  }
  while (cache.size > CLIENT_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function readClientCache(key) {
  if (!key) return undefined;
  const state = sharedClientState();
  const entry = state.cache.get(key);
  if (!entry) return undefined;
  if (entry.expires <= Date.now()) {
    state.cache.delete(key);
    return undefined;
  }
  state.cache.delete(key);
  state.cache.set(key, entry);
  return entry.value;
}

export function writeClientCache(key, value, ttlMs = CLIENT_TTL_MS) {
  if (!key) return;
  const state = sharedClientState();
  evict(state.cache);
  state.cache.delete(key);
  state.cache.set(key, { expires: Date.now() + ttlMs, value });
  evict(state.cache);
}

export function coalesceClientRead(key, loader) {
  const cached = readClientCache(key);
  if (cached !== undefined) return Promise.resolve(cached);
  const state = sharedClientState();
  const pending = state.inflight.get(key);
  if (pending) return pending;
  const flight = Promise.resolve()
    .then(loader)
    .then((value) => {
      if (value !== undefined) writeClientCache(key, value);
      return value;
    })
    .finally(() => {
      if (state.inflight.get(key) === flight) state.inflight.delete(key);
    });
  state.inflight.set(key, flight);
  return flight;
}

export function resetClientReads() {
  const state = sharedClientState();
  state.cache.clear();
  state.inflight.clear();
}

export function invalidateSolanaReads(address) {
  clearClientReadsForAddress(address);
}

export function clearClientReadsForAddress(address) {
  if (!address) {
    resetClientReads();
    return;
  }
  const state = sharedClientState();
  for (const key of [...state.cache.keys()]) {
    if (key.includes(address)) state.cache.delete(key);
  }
}
