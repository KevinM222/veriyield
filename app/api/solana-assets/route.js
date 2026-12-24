import { createHmac, timingSafeEqual } from 'crypto';
import { isSameOrigin } from '../solana-rpc/route';
import { isBase58Address } from '../solana-rpc/_lib/validate';
import { proxySecret } from '../solana-upstream';
import { loadDasAssets } from './_lib/das';

const COOKIE_NAME = 'veriyield_solana_rpc';
const SESSION_TTL_MS = 10 * 60 * 1000;
const WINDOW_MS = 60_000;
const MAX_REQUESTS = 30;
const MAX_IN_FLIGHT = 2;
const MAX_BUCKETS = 500;

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function sharedState() {
  const root = globalThis;
  if (!root.__veriyieldSolanaAssets) {
    root.__veriyieldSolanaAssets = { buckets: new Map() };
  }
  return root.__veriyieldSolanaAssets;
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

function firstHeaderIp(value) {
  if (!value) return '';
  const ip = value.split(',')[0].trim();
  return ip ? ip.slice(0, 128) : '';
}

function clientKey(request) {
  const vercelIp = firstHeaderIp(request.headers.get('x-vercel-forwarded-for'));
  if (vercelIp) return vercelIp;
  const realIp = firstHeaderIp(request.headers.get('x-real-ip'));
  if (realIp) return realIp;
  return 'unknown';
}

function takeSlot(ip) {
  const buckets = sharedState().buckets;
  const now = Date.now();
  const existing = buckets.get(ip);
  let bucket = existing;
  if (!bucket || now - bucket.windowStart >= WINDOW_MS) {
    bucket = { windowStart: now, count: 0, inFlight: existing?.inFlight ?? 0 };
  }
  const limited = bucket.count >= MAX_REQUESTS || bucket.inFlight >= MAX_IN_FLIGHT;
  if (!limited) {
    bucket.count += 1;
    bucket.inFlight += 1;
  }
  buckets.delete(ip);
  buckets.set(ip, bucket);
  while (buckets.size > MAX_BUCKETS) {
    const oldest = buckets.keys().next().value;
    if (oldest !== undefined) buckets.delete(oldest);
  }
  if (!buckets.has(ip) || limited) return null;
  return bucket;
}

function releaseSlot(bucket) {
  if (!bucket) return;
  bucket.inFlight = Math.max(0, bucket.inFlight - 1);
}

export async function GET(request) {
  if (!proxySecret()) return json(503, { ok: false, error: 'unavailable' });
  if (!isSameOrigin(request)) return json(403, { ok: false, error: 'unavailable' });
  const cookie = readCookie(request);
  if (!verifyToken(cookie)) return json(403, { ok: false, error: 'unavailable' });

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return json(400, { ok: false, error: 'invalid address' });
  }
  const keys = [...url.searchParams.keys()];
  if (keys.length !== 1 || keys[0] !== 'address') return json(400, { ok: false, error: 'invalid address' });
  const address = url.searchParams.get('address');
  if (!isBase58Address(address || '')) return json(400, { ok: false, error: 'invalid address' });

  const slot = takeSlot(clientKey(request));
  if (!slot) return json(429, { ok: false, error: 'unavailable' });
  try {
    const body = await loadDasAssets(address);
    return json(200, body);
  } catch {
    return json(200, { ok: true, source: 'token-accounts', assets: [] });
  } finally {
    releaseSlot(slot);
  }
}
