import { createHmac, timingSafeEqual } from 'crypto';
import { isSameOrigin } from '../solana-rpc/route';
import { proxySecret, simRpcUrls } from '../solana-upstream';
import { parsePreviewRequest } from '../../solana/_lib/kaminoSimulateInput';
import { simulateKaminoAction } from './_lib/simulate.js';
import { logKaminoFailure } from '../kamino-log';

const COOKIE_NAME = 'veriyield_solana_rpc';
const SESSION_TTL_MS = 10 * 60 * 1000;
const WINDOW_MS = 60_000;
const IP_LIMIT = 8;
const SESSION_LIMIT = 6;
const MAX_BODY_BYTES = 4 * 1024;

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

function sharedState() {
  const root = globalThis;
  if (!root.__veriyieldKaminoSimulateRoute) {
    root.__veriyieldKaminoSimulateRoute = {
      ipBuckets: new Map(),
      sessionBuckets: new Map(),
    };
  }
  return root.__veriyieldKaminoSimulateRoute;
}

function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'private, no-store',
    },
  });
}

function signPayload(payload) {
  return createHmac('sha256', proxySecret()).update(payload).digest('base64url');
}

function verifyToken(token) {
  if (typeof token !== 'string' || !proxySecret()) return false;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return false;
  const payload = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  let expected;
  try {
    expected = signPayload(payload);
  } catch {
    return false;
  }
  const actualBytes = Buffer.from(signature);
  const expectedBytes = Buffer.from(expected);
  if (actualBytes.length !== expectedBytes.length) return false;
  if (!timingSafeEqual(actualBytes, expectedBytes)) return false;
  let body;
  try {
    body = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return false;
  }
  if (!body || typeof body.exp !== 'number' || !Number.isFinite(body.exp)) return false;
  const now = Date.now();
  if (body.exp <= now || body.exp > now + SESSION_TTL_MS + 60_000) return false;
  return true;
}

function readCookie(request) {
  const header = request.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq) === COOKIE_NAME) return trimmed.slice(eq + 1);
  }
  return null;
}

function clientKey(request) {
  const vercelIp = request.headers.get('x-vercel-forwarded-for');
  if (vercelIp) return vercelIp.split(',')[0].trim().slice(0, 128) || 'unknown';
  const realIp = request.headers.get('x-real-ip');
  if (realIp) return realIp.split(',')[0].trim().slice(0, 128) || 'unknown';
  return 'unknown';
}

function trimMap(map) {
  while (map.size > 500) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

function takeIp(ip) {
  const state = sharedState();
  const now = Date.now();
  let bucket = state.ipBuckets.get(ip);
  if (!bucket || now - bucket.start >= WINDOW_MS) bucket = { start: now, count: 0, inFlight: 0 };
  if (bucket.count >= IP_LIMIT || bucket.inFlight >= 1) {
    state.ipBuckets.set(ip, bucket);
    return null;
  }
  bucket.count += 1;
  bucket.inFlight += 1;
  state.ipBuckets.set(ip, bucket);
  trimMap(state.ipBuckets);
  return bucket;
}

function releaseIp(bucket) {
  if (bucket) bucket.inFlight = Math.max(0, bucket.inFlight - 1);
}

function takeSession(cookie) {
  const state = sharedState();
  const now = Date.now();
  let bucket = state.sessionBuckets.get(cookie);
  if (!bucket || now - bucket.start >= WINDOW_MS) bucket = { start: now, count: 0 };
  if (bucket.count >= SESSION_LIMIT) {
    state.sessionBuckets.set(cookie, bucket);
    return false;
  }
  bucket.count += 1;
  state.sessionBuckets.set(cookie, bucket);
  trimMap(state.sessionBuckets);
  return true;
}

async function readLimited(stream, maxBytes) {
  if (!stream) return '';
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const buffer = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(buffer);
}

function isJsonContentType(value) {
  if (!value) return false;
  return value.split(';')[0].trim().toLowerCase() === 'application/json';
}

export async function POST(request) {
  if (!proxySecret()) return json(503, { ok: false, error: 'unavailable' });
  if (!isJsonContentType(request.headers.get('content-type'))) return json(415, { ok: false, error: 'unavailable' });
  const declared = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return json(413, { ok: false, error: 'unavailable' });
  if (!isSameOrigin(request, { requireOrigin: true })) return json(403, { ok: false, error: 'unavailable' });
  const cookie = readCookie(request);
  if (!verifyToken(cookie)) return json(403, { ok: false, error: 'unavailable' });

  const ipSlot = takeIp(clientKey(request));
  if (!ipSlot) return json(429, { ok: false, error: 'unavailable' });
  if (!takeSession(cookie)) {
    releaseIp(ipSlot);
    return json(429, { ok: false, error: 'unavailable' });
  }

  try {
    const text = await readLimited(request.body, MAX_BODY_BYTES);
    if (text == null) return json(413, { ok: false, error: 'unavailable' });
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return json(400, { ok: false, error: 'invalid request' });
    }
    const input = parsePreviewRequest(parsed);
    if (!input.ok) return json(400, { ok: false, error: input.error });
    const result = await simulateKaminoAction(input, simRpcUrls());
    if (!result.ok) {
      logKaminoFailure('kamino-simulate', 'simulate', new Error(result.error || 'unavailable'));
      const busy = result.status === 429 || result.error === 'busy, try again';
      return json(busy ? 429 : (result.status || 503), { ok: false, error: busy ? 'busy, try again' : (result.error || 'unavailable') });
    }
    return json(200, { ok: true, preview: result.preview });
  } catch (error) {
    logKaminoFailure('kamino-simulate', 'route', error);
    if (error && (error.context?.statusCode === 429 || /429|too many requests/i.test(String(error.message || '')))) {
      return json(429, { ok: false, error: 'busy, try again' });
    }
    return json(503, { ok: false, error: 'unavailable' });
  } finally {
    releaseIp(ipSlot);
  }
}

export function GET() {
  return json(405, { ok: false, error: 'unavailable' });
}
