// Server-only Solana JSON-RPC proxy. URLs come from SOLANA_RPC_URL and
// SOLANA_RPC_FALLBACK_URL, never from NEXT_PUBLIC_ variables or the request.

const ALLOWED_METHODS = new Set([
  'getBalance',
  'getTokenAccountsByOwner',
  'getLatestBlockhash',
  'getAccountInfo',
  'getMultipleAccounts',
  'getSlot',
]);

const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com';
const MAX_BODY_BYTES = 16 * 1024;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_BATCH = 5;
const MAX_ACCOUNTS = 100;
const WINDOW_MS = 60_000;
const MAX_REQUESTS = 60;
const MAX_IN_FLIGHT = 4;
const UPSTREAM_TIMEOUT_MS = 10_000;

const buckets = new Map();

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function jsonResponse(status, payload) {
  return new Response(typeof payload === 'string' ? payload : JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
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

function clientKey(request) {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const ip = forwarded.split(',')[0].trim();
    if (ip) return ip.slice(0, 128);
  }
  const realIp = request.headers.get('x-real-ip');
  if (realIp && realIp.trim()) return realIp.trim().slice(0, 128);
  return 'unknown';
}

function takeSlot(ip) {
  const now = Date.now();
  if (buckets.size > 2000) {
    for (const [key, bucket] of buckets) {
      if (now - bucket.windowStart >= WINDOW_MS && bucket.inFlight === 0) buckets.delete(key);
    }
  }
  let bucket = buckets.get(ip);
  if (!bucket || now - bucket.windowStart >= WINDOW_MS) {
    bucket = { windowStart: now, count: 0, inFlight: 0 };
    buckets.set(ip, bucket);
  }
  if (bucket.count >= MAX_REQUESTS || bucket.inFlight >= MAX_IN_FLIGHT) return null;
  bucket.count += 1;
  bucket.inFlight += 1;
  return bucket;
}

function releaseSlot(bucket) {
  if (!bucket) return;
  bucket.inFlight = Math.max(0, bucket.inFlight - 1);
}

function isSameOrigin(request) {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (!origin || !host) return false;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.host !== host) return false;
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') return false;
  return true;
}

function isJsonContentType(value) {
  if (!value) return false;
  return value.split(';')[0].trim().toLowerCase() === 'application/json';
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
  if (value.method === 'getMultipleAccounts') {
    const accounts = params[0];
    if (accounts != null && (!Array.isArray(accounts) || accounts.length > MAX_ACCOUNTS)) return null;
  }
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

export async function POST(request) {
  if (!isJsonContentType(request.headers.get('content-type'))) return rejected(415);
  const declared = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return rejected(413);

  const slot = takeSlot(clientKey(request));
  if (!slot) {
    return jsonResponse(429, {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'RPC request rejected' },
    });
  }

  try {
    if (!isSameOrigin(request)) return rejected(403);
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

export function GET() {
  return rejected(405);
}

export function PUT() {
  return rejected(405);
}

export function DELETE() {
  return rejected(405);
}
