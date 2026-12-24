import { isSameOrigin } from '../solana-rpc/route';
import {
  isAllowedPricePath,
  parsePriceBook,
  priceReadPath,
  resolvePriceOrigin,
} from '../../solana/_lib/priceSource';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TTL_MS = 60_000;
const WINDOW_MS = 60_000;
const MAX_REQUESTS = 30;
const MAX_IN_FLIGHT = 2;
const MAX_BUCKETS = 2000;
const MAX_BODY = 256_000;

function sharedState() {
  const root = globalThis;
  if (!root.__veriyieldPrices) {
    root.__veriyieldPrices = { buckets: new Map(), cache: null, flight: null };
  }
  return root.__veriyieldPrices;
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'private, no-store',
    },
  });
}

function firstHeaderIp(value) {
  if (!value) return '';
  const ip = value.split(',')[0].trim();
  return ip ? ip.slice(0, 128) : '';
}

// Vercel sets x-vercel-forwarded-for. Ignore client-supplied x-forwarded-for.
function clientKey(request) {
  const vercelIp = firstHeaderIp(request.headers.get('x-vercel-forwarded-for'));
  if (vercelIp) return vercelIp;
  const realIp = firstHeaderIp(request.headers.get('x-real-ip'));
  if (realIp) return realIp;
  return 'unknown';
}

function evictLeastRecentlyUsed(buckets) {
  const oldest = buckets.keys().next().value;
  if (oldest !== undefined) buckets.delete(oldest);
}

function takeSlot(request) {
  const state = sharedState();
  const key = clientKey(request);
  const now = Date.now();
  const existing = state.buckets.get(key);
  let bucket = existing;
  if (!bucket || now - bucket.start >= WINDOW_MS) {
    bucket = { start: now, count: 0, inFlight: existing?.inFlight ?? 0 };
  }
  const limited = bucket.count >= MAX_REQUESTS || bucket.inFlight >= MAX_IN_FLIGHT;
  if (!limited) {
    bucket.count += 1;
    bucket.inFlight += 1;
  }
  state.buckets.delete(key);
  state.buckets.set(key, bucket);
  while (state.buckets.size > MAX_BUCKETS) evictLeastRecentlyUsed(state.buckets);
  if (!state.buckets.has(key) || limited) return null;
  return bucket;
}

function releaseSlot(bucket) {
  if (!bucket) return;
  bucket.inFlight = Math.max(0, bucket.inFlight - 1);
}

async function readPrices(origin) {
  const path = priceReadPath();
  if (!isAllowedPricePath(path)) throw new Error('path');
  const url = new URL(path, origin);
  if (url.origin !== origin) throw new Error('origin');
  const headers = { accept: 'application/json' };
  const apiKey = process.env.SOLANA_PRICE_API_KEY;
  if (typeof apiKey === 'string' && apiKey.trim()) headers['x-api-key'] = apiKey.trim();
  const response = await fetch(url, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers,
  });
  if (!response.ok) throw new Error('status');
  const text = await response.text();
  if (text.length > MAX_BODY) throw new Error('size');
  return parsePriceBook(JSON.parse(text));
}

export async function GET(request) {
  if (!isSameOrigin(request)) return json(403, { ok: false, error: 'unavailable' });
  const origin = resolvePriceOrigin(process.env.SOLANA_PRICE_API_BASE);
  if (!origin) return json(503, { ok: false, error: 'unavailable' });
  const url = new URL(request.url);
  if ([...url.searchParams.keys()].length > 0) return json(400, { ok: false, error: 'unavailable' });
  const slot = takeSlot(request);
  if (!slot) return json(429, { ok: false, error: 'unavailable' });
  const state = sharedState();
  try {
    if (state.cache && state.cache.expires > Date.now()) {
      return json(200, state.cache.body);
    }
    if (!state.flight) {
      state.flight = readPrices(origin).finally(() => {
        state.flight = null;
      });
    }
    const prices = await state.flight;
    const body = {
      ok: true,
      delayed: true,
      updatedAt: Date.now(),
      prices,
    };
    state.cache = { expires: Date.now() + TTL_MS, body };
    return json(200, body);
  } catch {
    return json(503, { ok: false, error: 'unavailable' });
  } finally {
    releaseSlot(slot);
  }
}
