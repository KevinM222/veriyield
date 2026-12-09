import { createHmac, timingSafeEqual } from 'crypto';
import { isSameOrigin } from '../solana-rpc/route';
import { SOLANA_TOKENS } from '../../solana/_lib/tokens';
import {
  KAMINO_PROGRAM_IDS,
  clampActivityPayload,
  isActivitySignature,
  parseActivityTransaction,
} from '../../solana/_lib/activity';

const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const COOKIE_NAME = 'veriyield_solana_rpc';
const SESSION_TTL_MS = 10 * 60 * 1000;
const WINDOW_MS = 60_000;
const IP_LIMIT = 10;
const SESSION_LIMIT = 6;
const CACHE_MS = 45_000;
const UPSTREAM_CAP = 256 * 1024;
const CALL_TIMEOUT_MS = 5_000;
const HANDLER_BUDGET_MS = 8_000;
const SIGNATURE_LIMIT = 10;

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function sharedState() {
  const root = globalThis;
  if (!root.__veriyieldSolanaActivity) {
    root.__veriyieldSolanaActivity = {
      ipBuckets: new Map(),
      sessionBuckets: new Map(),
      cache: new Map(),
    };
  }
  return root.__veriyieldSolanaActivity;
}

function proxySecret() {
  const raw = process.env.SOLANA_RPC_PROXY_SECRET;
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  return trimmed.length >= 32 ? trimmed : null;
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

function serverRpcUrl(name) {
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
  return urls;
}

function clientKey(request) {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim() || 'local';
  return 'local';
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

function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'private, no-store',
    },
  });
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

async function rpcCall(url, method, params, deadline) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return { ok: false, reason: 'timeout' };
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(Math.min(CALL_TIMEOUT_MS, remaining)),
    });
    if (response.status === 429 || response.status >= 500) {
      await response.body?.cancel().catch(() => {});
      return { ok: false, reason: 'fallback' };
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return { ok: false, reason: 'status' };
    }
    const text = await readLimited(response.body, UPSTREAM_CAP);
    if (text == null) return { ok: false, reason: 'size' };
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, reason: 'parse' };
    }
    if (!parsed || typeof parsed !== 'object' || parsed.error || !Object.prototype.hasOwnProperty.call(parsed, 'result')) {
      return { ok: false, reason: 'rpc' };
    }
    return { ok: true, result: parsed.result };
  } catch {
    return { ok: false, reason: 'timeout' };
  }
}

async function rpcWithFallback(urls, method, params, deadline) {
  let last = { ok: false, reason: 'upstream' };
  for (const url of urls) {
    last = await rpcCall(url, method, params, deadline);
    if (last.ok) return last;
    if (last.reason !== 'fallback' && last.reason !== 'timeout') return last;
  }
  return last;
}

async function loadActivity(address, urls) {
  const deadline = Date.now() + HANDLER_BUDGET_MS;
  const listed = await rpcWithFallback(urls, 'getSignaturesForAddress', [
    address,
    { commitment: 'confirmed', limit: SIGNATURE_LIMIT },
  ], deadline);
  if (!listed.ok || !Array.isArray(listed.result)) return null;
  const signatures = listed.result.slice(0, SIGNATURE_LIMIT);
  const rows = [];
  let partial = false;
  for (const item of signatures) {
    if (Date.now() >= deadline) {
      partial = true;
      break;
    }
    const signature = item?.signature;
    if (!isActivitySignature(signature)) {
      partial = true;
      continue;
    }
    const fetched = await rpcWithFallback(urls, 'getTransaction', [
      signature,
      { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' },
    ], deadline);
    if (!fetched.ok) {
      partial = true;
      if (item?.err) {
        const failed = parseActivityTransaction({
          wallet: address,
          signature,
          blockTime: item.blockTime,
          listErr: item.err,
        });
        if (failed) rows.push(failed);
      }
      continue;
    }
    const row = parseActivityTransaction({
      wallet: address,
      signature,
      blockTime: item?.blockTime,
      listErr: item?.err,
      transaction: fetched.result,
      tokens: SOLANA_TOKENS,
      kaminoPrograms: KAMINO_PROGRAM_IDS,
    });
    if (!row) partial = true;
    else rows.push(row);
  }
  return clampActivityPayload({ ok: true, partial, rows });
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
  if (!BASE58_ADDRESS.test(address || '')) return json(400, { ok: false, error: 'invalid address' });

  const ipSlot = takeIp(clientKey(request));
  if (!ipSlot) return json(429, { ok: false, error: 'unavailable' });
  if (!takeSession(cookie)) {
    releaseIp(ipSlot);
    return json(429, { ok: false, error: 'unavailable' });
  }

  try {
    const urls = rpcUrls();
    if (urls.length === 0) return json(503, { ok: false, error: 'unavailable' });
    const state = sharedState();
    const cached = state.cache.get(address);
    if (cached && cached.expires > Date.now()) return json(200, cached.body);
    const body = await loadActivity(address, urls);
    if (!body) return json(503, { ok: false, error: 'unavailable' });
    state.cache.set(address, { expires: Date.now() + CACHE_MS, body });
    trimMap(state.cache);
    return json(200, body);
  } finally {
    releaseIp(ipSlot);
  }
}
