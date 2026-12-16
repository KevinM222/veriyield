import { MAX_BODY_BYTES, isAcceptedType, summarizeReports } from './_lib/report';
import { reportRateLimiter } from './_lib/rateLimit';

// Receives report-only CSP violation reports from browsers. Public, write-only, no storage, no secrets and no
// third-party service: each report is reduced to a sanitized summary and written with console.warn so it shows in
// the Vercel logs. Nothing is returned to the sender beyond a status.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const HEADERS = Object.freeze({ 'cache-control': 'no-store, max-age=0' });

function reply(status, extra = {}) {
  return new Response(null, { status, headers: { ...HEADERS, ...extra } });
}

/** Read at most MAX_BODY_BYTES; returns null when the body is bigger. */
async function readCapped(request) {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export async function POST(request) {
  if (!isAcceptedType(request.headers.get('content-type'))) return reply(415);
  let text;
  try {
    text = await readCapped(request);
  } catch {
    return reply(400);
  }
  if (text === null) return reply(413);
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    return reply(400);
  }
  // Over the per-instance limit: accept the report but do not log it, so browsers get a normal 204 and do not retry.
  if (!reportRateLimiter.allow()) return reply(204);
  for (const summary of summarizeReports(payload)) {
    console.warn('[csp-report]', JSON.stringify(summary));
  }
  return reply(204);
}

function notAllowed() {
  return reply(405, { allow: 'POST' });
}

export const GET = notAllowed;
export const PUT = notAllowed;
export const PATCH = notAllowed;
export const DELETE = notAllowed;
