// Shared response helpers for the agent routes. Same posture as /api/chainlink-status: every response is no-store,
// so no CDN, browser or Vercel edge ever serves an old answer.
export const NO_STORE_HEADERS = Object.freeze({
  'cache-control': 'no-store, max-age=0',
  'cdn-cache-control': 'no-store',
  'vercel-cdn-cache-control': 'no-store',
});

export function jsonResponse(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...NO_STORE_HEADERS, ...extraHeaders },
  });
}

/** M1 has no write path on any agent route: PUT, POST, PATCH and DELETE are refused with 405 and an Allow header. */
export function methodNotAllowed(schema) {
  return jsonResponse(
    405,
    { ok: false, error: 'method_not_allowed', schema, message: 'Read-only in M1: only GET (and HEAD) is supported. There is no PUT.' },
    { allow: 'GET, HEAD, OPTIONS' },
  );
}
