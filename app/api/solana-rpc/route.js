// Server-only Solana JSON-RPC proxy. Upstream URLs come from SOLANA_RPC_URL and
// SOLANA_RPC_FALLBACK_URL. The HMAC key comes from SOLANA_RPC_PROXY_SECRET.
// None of these are NEXT_PUBLIC_, and none are taken from the request.

import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '../../solana/_lib/tokens';

const ALLOWED_METHODS = new Set(['getBalance', 'getTokenAccountsByOwner']);
const TOKEN_PROGRAM_IDS = new Set([TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]);
const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com';
const MAX_BODY_BYTES = 16 * 1024;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_BATCH = 5;
const WINDOW_MS = 60_000;
const MAX_REQUESTS = 60;
const MAX_IN_FLIGHT = 4;
const MAX_BUCKETS = 2000;
const UPSTREAM_TIMEOUT_MS = 10_000;
const SESSION_TTL_MS = 10 * 60 * 1000;
const COOKIE_NAME = 'veriyield_solana_rpc';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function sharedState() {
  const root = globalThis;
  if (!root.__veriyieldSolanaRpc) {
    root.__veriyieldSolanaRpc = { buckets: new Map(), secret: null };
  }
  return root.__veriyieldSolanaRpc;
}

// A configured secret is used as-is. A short one is rejected, not replaced.
// Production and preview require that secret. VERCEL=1 with no VERCEL_ENV fails
// closed too. Local dev may use a random key that lives only in this process.
function proxySecret() {
  const raw = process.env.SOLANA_RPC_PROXY_SECRET;
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (trimmed.length >= 32) return trimmed;
  if (trimmed.length > 0) return null;
  const env = process.env.VERCEL_ENV;
  // Vercel always sets VERCEL=1. If the environment name is missing, do not
  // invent a process-local key on a hosted deployment.
  if (process.env.VERCEL === '1' && !env) return null;
  if (env === 'production' || env === 'preview' || (env && env !== 'development')) return null;
  const state = sharedState();
  if (!state.secret) state.secret = randomBytes(32).toString('hex');
  return state.secret;
}

function unavailable() {
  return jsonResponse(503, {
    jsonrpc: '2.0',
    id: null,
    error: { code: -32603, message: 'RPC request failed' },
  });
}

function signPayload(payload) {
  return createHmac('sha256', proxySecret()).update(payload).digest('base64url');
}

function issueToken() {
  const payload = Buffer.from(JSON.stringify({
    exp: Date.now() + SESSION_TTL_MS,
    n: randomBytes(8).toString('hex'),
  }), 'utf8').toString('base64url');
  return `${payload}.${signPayload(payload)}`;
}

function verifyToken(token) {
  if (typeof token !== 'string') return false;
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
  if (body.exp <= now) return false;
  if (body.exp > now + SESSION_TTL_MS + 60_000) return false;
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

function cookieIsSecure(request) {
  const proto = (request.headers.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') return true;
  const hostname = (request.headers.get('host') || '').split(':')[0].toLowerCase();
  // Browsers drop Secure cookies on http://localhost. Production (https) still sets Secure.
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]') return false;
  return true;
}

function sessionCookie(request, token, path) {
  const parts = [
    `${COOKIE_NAME}=${token}`,
    'HttpOnly',
    // Lax is still withheld on cross-site POST. Strict cookies are dropped by some in-app webviews.
    'SameSite=Lax',
    `Path=${path}`,
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (cookieIsSecure(request)) parts.push('Secure');
  return parts.join('; ');
}

// One token, two paths. Path=/api/solana does not cover /api/solana-rpc,
// because the next character is "-" rather than "/".
function sessionCookies(request) {
  const token = issueToken();
  return [
    sessionCookie(request, token, '/api/solana-rpc'),
    sessionCookie(request, token, '/api/solana-activity'),
  ];
}

function jsonResponse(status, payload, extraHeaders) {
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  };
  return new Response(typeof payload === 'string' ? payload : JSON.stringify(payload), {
    status,
    headers,
  });
}

function genericError(id) {
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    error: { code: -32603, message: 'RPC request failed' },
  };
}

function rejected(status) {
  return jsonResponse(status, {
    jsonrpc: '2.0',
    id: null,
    error: { code: -32600, message: 'RPC request rejected' },
  });
}

function serverRpcUrl(name) {
  if (!name || name.startsWith('NEXT_PUBLIC_')) return null;
  const raw = process.env[name];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  const localhost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol === 'https:') return parsed.toString();
  if (parsed.protocol === 'http:' && localhost) return parsed.toString();
  return null;
}

function rpcUrls() {
  const primary = serverRpcUrl('SOLANA_RPC_URL');
  const fallback = serverRpcUrl('SOLANA_RPC_FALLBACK_URL');
  const urls = [];
  if (primary) urls.push(primary);
  if (fallback && fallback !== primary) urls.push(fallback);
  if (urls.length === 0) urls.push(PUBLIC_RPC);
  return urls;
}

function hostsOf(urls) {
  return urls.map((url) => {
    try {
      return new URL(url).host.toLowerCase();
    } catch {
      return '';
    }
  }).filter(Boolean);
}

function leaksUpstream(text, hosts) {
  const lower = text.toLowerCase();
  return hosts.some((host) => host && lower.includes(host));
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

function takeSlot(ip) {
  const buckets = sharedState().buckets;
  const now = Date.now();
  const existing = buckets.get(ip);
  let bucket = existing;
  if (!bucket || now - bucket.windowStart >= WINDOW_MS) {
    bucket = {
      windowStart: now,
      count: 0,
      inFlight: existing?.inFlight ?? 0,
    };
  }
  const limited = bucket.count >= MAX_REQUESTS || bucket.inFlight >= MAX_IN_FLIGHT;
  if (!limited) {
    bucket.count += 1;
    bucket.inFlight += 1;
  }
  // Map order is least- to most-recently used. Every access moves this key to the end.
  buckets.delete(ip);
  buckets.set(ip, bucket);
  while (buckets.size > MAX_BUCKETS) evictLeastRecentlyUsed(buckets);
  if (!buckets.has(ip) || limited) return null;
  return bucket;
}

function releaseSlot(bucket) {
  if (!bucket) return;
  bucket.inFlight = Math.max(0, bucket.inFlight - 1);
}

export function isSameOrigin(request, { requireOrigin = false } = {}) {
  const host = request.headers.get('host');
  if (!host) return false;
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') return false;
  const origin = request.headers.get('origin');
  if (origin) {
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      return false;
    }
    return parsed.host === host;
  }
  // Chrome omits Origin on same-origin GET. That fallback is GET-only.
  // POST must present a matching Origin so a missing Origin cannot pass on Sec-Fetch-Site alone.
  if (requireOrigin) return false;
  return site === 'same-origin';
}

function isJsonContentType(value) {
  if (!value) return false;
  return value.split(';')[0].trim().toLowerCase() === 'application/json';
}

function tokenAccountsFilterOk(params) {
  if (!Array.isArray(params) || params.length < 2) return false;
  const filter = params[1];
  if (!filter || typeof filter !== 'object' || Array.isArray(filter)) return false;
  const keys = Object.keys(filter);
  if (keys.length !== 1) return false;
  if (keys[0] === 'programId') return TOKEN_PROGRAM_IDS.has(filter.programId);
  if (keys[0] === 'mint') return typeof filter.mint === 'string' && BASE58_ADDRESS.test(filter.mint);
  return false;
}

function normalizeCall(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.jsonrpc !== '2.0') return null;
  if (typeof value.method !== 'string' || !ALLOWED_METHODS.has(value.method)) return null;
  if (!Object.prototype.hasOwnProperty.call(value, 'id')) return null;
  const { id } = value;
  if (id !== null && typeof id !== 'string' && typeof id !== 'number') return null;
  if (typeof id === 'number' && !Number.isSafeInteger(id)) return null;
  if (typeof id === 'string' && id.length > 128) return null;
  const params = value.params === undefined ? [] : value.params;
  if (!Array.isArray(params) || params.length > 4) return null;
  if (value.method === 'getTokenAccountsByOwner' && !tokenAccountsFilterOk(params)) return null;
  return { jsonrpc: '2.0', id, method: value.method, params };
}

function normalizeBody(parsed) {
  if (Array.isArray(parsed)) {
    if (parsed.length === 0 || parsed.length > MAX_BATCH) return null;
    const calls = [];
    for (const item of parsed) {
      const call = normalizeCall(item);
      if (!call) return null;
      calls.push(call);
    }
    return { batch: true, calls };
  }
  const call = normalizeCall(parsed);
  if (!call) return null;
  return { batch: false, calls: [call] };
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
        await reader.cancel();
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

function sanitizeUpstream(text, hosts) {
  if (!text || leaksUpstream(text, hosts)) return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (Array.isArray(parsed)) {
    if (parsed.length === 0 || parsed.length > MAX_BATCH) return null;
    let rewrite = false;
    const cleaned = parsed.map((item) => {
      if (item && typeof item === 'object' && !item.error && Object.prototype.hasOwnProperty.call(item, 'result')) {
        return item;
      }
      rewrite = true;
      return genericError(item && typeof item === 'object' ? item.id : null);
    });
    return rewrite ? JSON.stringify(cleaned) : text;
  }
  if (
    !parsed
    || typeof parsed !== 'object'
    || parsed.error
    || !Object.prototype.hasOwnProperty.call(parsed, 'result')
  ) {
    return JSON.stringify(genericError(parsed && typeof parsed === 'object' ? parsed.id : null));
  }
  return text;
}

async function forward(body, urls) {
  const hosts = hostsOf(urls);
  for (const url of urls) {
    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body,
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
    } catch {
      continue;
    }
    if (response.status === 429 || response.status >= 500) {
      await response.body?.cancel().catch(() => {});
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const text = await readLimited(response.body, MAX_RESPONSE_BYTES);
    if (text == null) return null;
    return sanitizeUpstream(text, hosts);
  }
  return null;
}

export async function GET(request) {
  if (!proxySecret()) return unavailable();
  const slot = takeSlot(clientKey(request));
  if (!slot) return rejected(429);
  try {
    if (!isSameOrigin(request)) return rejected(403);
    const headers = new Headers(jsonResponse(200, { ok: true }).headers);
    for (const cookie of sessionCookies(request)) headers.append('set-cookie', cookie);
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
  } finally {
    releaseSlot(slot);
  }
}

export async function POST(request) {
  if (!proxySecret()) return unavailable();
  if (!isJsonContentType(request.headers.get('content-type'))) return rejected(415);
  const declared = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return rejected(413);

  const slot = takeSlot(clientKey(request));
  if (!slot) return rejected(429);

  try {
    if (!isSameOrigin(request, { requireOrigin: true })) return rejected(403);
    if (!verifyToken(readCookie(request))) return rejected(403);
    const text = await readLimited(request.body, MAX_BODY_BYTES);
    if (text == null) return rejected(413);
    if (!text.trim()) return rejected(400);

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return rejected(400);
    }
    const normalized = normalizeBody(parsed);
    if (!normalized) return rejected(400);

    const upstreamBody = normalized.batch
      ? JSON.stringify(normalized.calls)
      : JSON.stringify(normalized.calls[0]);
    const safe = await forward(upstreamBody, rpcUrls());
    if (safe == null) return jsonResponse(200, genericError(normalized.calls[0]?.id ?? null));
    return jsonResponse(200, safe);
  } finally {
    releaseSlot(slot);
  }
}

export function PUT() {
  return rejected(405);
}

export function DELETE() {
  return rejected(405);
}
