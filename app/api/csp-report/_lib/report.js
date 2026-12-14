// Turns a browser CSP violation report into a short, safe log summary. Pure, no I/O.
// Only the violated directive, the blocked host and the page path survive. Full URLs, query strings, fragments,
// credentials, referrers, sample text and IPs are dropped, so a report can never carry a secret into the logs.

export const MAX_BODY_BYTES = 16 * 1024;
export const MAX_REPORTS = 10;
export const ACCEPTED_TYPES = ['application/csp-report', 'application/reports+json'];

const KEYWORDS = new Set(['inline', 'eval', 'self', 'data', 'blob', 'mediastream', 'filesystem', 'wasm-eval', 'trusted-types-policy']);
const DIRECTIVE = /^[a-z][a-z0-9-]{0,40}$/;
const HOST = /^[a-z0-9.-]{1,253}$/i;

export function contentTypeOf(header) {
  return String(header || '').split(';')[0].trim().toLowerCase();
}

export function isAcceptedType(header) {
  return ACCEPTED_TYPES.includes(contentTypeOf(header));
}

/** 'https://user:pw@cdn.example.com:8443/a/b?token=1#x' -> 'cdn.example.com'. Keywords like 'inline' pass through. */
export function blockedHost(value) {
  if (typeof value !== 'string' || value === '') return 'unknown';
  const lower = value.trim().toLowerCase();
  if (KEYWORDS.has(lower)) return lower;
  try {
    const url = new URL(value);
    const scheme = url.protocol.replace(':', '');
    if (url.hostname && HOST.test(url.hostname)) return url.hostname.toLowerCase();
    // data:, blob:, about: and similar carry no host; report the scheme only, never the payload.
    return DIRECTIVE.test(scheme) ? scheme : 'unknown';
  } catch {
    return 'invalid';
  }
}

/** Page URL -> its path only ('/dashboard'). Never the query, fragment, host or credentials. */
export function documentPath(value) {
  if (typeof value !== 'string' || value === '') return 'unknown';
  try {
    const path = new URL(value, 'https://placeholder.invalid').pathname;
    return path.slice(0, 120);
  } catch {
    return 'invalid';
  }
}

function pick(body, ...keys) {
  for (const key of keys) if (typeof body?.[key] === 'string' && body[key] !== '') return body[key];
  return undefined;
}

function summarize(body) {
  if (!body || typeof body !== 'object') return null;
  const directive = pick(body, 'effective-directive', 'effectiveDirective', 'violated-directive', 'violatedDirective');
  const name = directive ? directive.split(/\s+/)[0].toLowerCase() : '';
  return {
    directive: DIRECTIVE.test(name) ? name : 'unknown',
    blockedHost: blockedHost(pick(body, 'blocked-uri', 'blockedURL', 'blockedUri')),
    documentPath: documentPath(pick(body, 'document-uri', 'documentURL', 'documentUri')),
    disposition: pick(body, 'disposition') === 'enforce' ? 'enforce' : 'report',
  };
}

/**
 * Accepts both formats: the legacy report-uri body { "csp-report": {...} } and the Reporting API body
 * [ { type: 'csp-violation', body: {...} } ]. Returns at most MAX_REPORTS summaries; anything else is dropped.
 */
export function summarizeReports(payload) {
  const items = [];
  if (Array.isArray(payload)) {
    for (const entry of payload) if (entry && entry.type === 'csp-violation') items.push(entry.body);
  } else if (payload && typeof payload === 'object') {
    items.push(payload['csp-report'] ?? null);
  }
  return items.slice(0, MAX_REPORTS).map(summarize).filter(Boolean);
}
