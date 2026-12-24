import { readCacheKey, solanaReadCache } from './readCache';

function resultEnvelope(id, result) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function errorEnvelope(id) {
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    error: { code: -32603, message: 'RPC request failed' },
  };
}

function parseSanitized(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function resultFromItem(item) {
  if (!item || typeof item !== 'object' || item.error) return undefined;
  if (!Object.prototype.hasOwnProperty.call(item, 'result')) return undefined;
  return item.result;
}

export async function resolveCachedReads(calls, forward) {
  const cache = solanaReadCache();
  const results = new Array(calls.length);
  const missing = [];

  for (let index = 0; index < calls.length; index += 1) {
    const call = calls[index];
    const key = readCacheKey(call.method, call.params);
    const cached = cache.get(key);
    if (cached !== undefined) {
      results[index] = resultEnvelope(call.id, cached);
    } else {
      missing.push({ index, call, key });
    }
  }

  if (missing.length === 0) {
    return calls.length === 1 ? results[0] : results;
  }

  const unique = [];
  const seen = new Map();
  for (const item of missing) {
    if (seen.has(item.key)) continue;
    seen.set(item.key, unique.length);
    unique.push(item);
  }

  const loaded = await Promise.all(unique.map((item) => cache.coalesce(item.key, async () => {
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: item.call.method,
      params: item.call.params,
    });
    const safe = await forward(body);
    const parsed = parseSanitized(safe);
    const result = resultFromItem(parsed);
    return result;
  })));

  const byKey = new Map();
  unique.forEach((item, offset) => {
    byKey.set(item.key, loaded[offset]);
  });

  for (const item of missing) {
    const value = byKey.get(item.key);
    results[item.index] = value === undefined
      ? errorEnvelope(item.call.id)
      : resultEnvelope(item.call.id, value);
  }

  return calls.length === 1 ? results[0] : results;
}

export async function resolveCachedBatch(calls, forward) {
  const cache = solanaReadCache();
  const pendingKeys = calls.map((call) => readCacheKey(call.method, call.params));
  const allCached = pendingKeys.every((key) => cache.get(key) !== undefined);
  if (allCached || calls.length === 1) {
    return resolveCachedReads(calls, forward);
  }

  const batchKey = `batch:${pendingKeys.join('|')}`;
  const packed = await cache.coalesce(batchKey, async () => {
    const uncached = [];
    for (const call of calls) {
      const key = readCacheKey(call.method, call.params);
      if (cache.get(key) === undefined) uncached.push(call);
    }
    if (uncached.length === 0) return true;
    const body = uncached.length === 1
      ? JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: uncached[0].method,
        params: uncached[0].params,
      })
      : JSON.stringify(uncached.map((call, index) => ({
        jsonrpc: '2.0',
        id: index + 1,
        method: call.method,
        params: call.params,
      })));
    const safe = await forward(body);
    const parsed = parseSanitized(safe);
    if (uncached.length === 1) {
      const result = resultFromItem(parsed);
      if (result !== undefined) cache.set(readCacheKey(uncached[0].method, uncached[0].params), result);
      return result !== undefined;
    }
    if (!Array.isArray(parsed)) return false;
    for (const item of parsed) {
      const match = uncached[(item?.id ?? 0) - 1];
      const result = resultFromItem(item);
      if (match && result !== undefined) {
        cache.set(readCacheKey(match.method, match.params), result);
      }
    }
    return true;
  });

  if (!packed) return resolveCachedReads(calls, forward);
  return resolveCachedReads(calls, forward);
}
