import { describe, expect, it, vi } from 'vitest';
import { MAX_BODY_BYTES, MAX_REPORTS, blockedHost, contentTypeOf, documentPath, isAcceptedType, summarizeReports } from './report';
import { GET, POST } from '../route';

const SECRET = 'https://user:hunter2@evil.example.com:8443/path/x?token=SECRET#frag';

describe('content types', () => {
  it('accepts the two report formats, with parameters and any case', () => {
    expect(isAcceptedType('application/csp-report')).toBe(true);
    expect(isAcceptedType('application/reports+json')).toBe(true);
    expect(isAcceptedType('Application/Reports+JSON; charset=utf-8')).toBe(true);
    expect(contentTypeOf('application/csp-report; charset=x')).toBe('application/csp-report');
  });
  it('rejects everything else', () => {
    for (const t of ['application/json', 'text/plain', 'multipart/form-data', '', null, undefined]) expect(isAcceptedType(t)).toBe(false);
  });
});

describe('sanitizing', () => {
  it('keeps only the host of a blocked URL', () => {
    expect(blockedHost(SECRET)).toBe('evil.example.com');
    expect(blockedHost('wss://relay.walletconnect.org/?auth=1')).toBe('relay.walletconnect.org');
    expect(blockedHost('inline')).toBe('inline');
    expect(blockedHost('eval')).toBe('eval');
    expect(blockedHost('data:text/html;base64,AAAA')).toBe('data');
    expect(blockedHost('')).toBe('unknown');
    expect(blockedHost(5)).toBe('unknown');
    expect(blockedHost('not a url')).toBe('invalid');
  });
  it('keeps only the path of the document', () => {
    expect(documentPath('https://veriyield.vercel.app/dashboard?wallet=0xabc&x=1#top')).toBe('/dashboard');
    expect(documentPath('https://user:pw@veriyield.vercel.app/solana')).toBe('/solana');
    expect(documentPath(undefined)).toBe('unknown');
  });
  it('summarizes the legacy report-uri body', () => {
    const out = summarizeReports({ 'csp-report': { 'document-uri': 'https://veriyield.vercel.app/dashboard?a=1', 'blocked-uri': SECRET, 'violated-directive': "connect-src 'self'", 'effective-directive': 'connect-src', 'original-policy': 'default-src ...', referrer: 'https://x.com/?s=1', 'client-ip': '1.2.3.4', 'script-sample': 'secret()' } });
    expect(out).toEqual([{ directive: 'connect-src', blockedHost: 'evil.example.com', documentPath: '/dashboard', disposition: 'report' }]);
    expect(JSON.stringify(out)).not.toMatch(/SECRET|hunter2|1\.2\.3\.4|frag|secret\(/);
  });
  it('summarizes the Reporting API body and ignores other report types', () => {
    const out = summarizeReports([
      { type: 'csp-violation', body: { documentURL: 'https://veriyield.vercel.app/?q=1', blockedURL: 'https://app.safe.global/x?y=1', effectiveDirective: 'connect-src', disposition: 'report' } },
      { type: 'deprecation', body: { id: 'x' } },
    ]);
    expect(out).toEqual([{ directive: 'connect-src', blockedHost: 'app.safe.global', documentPath: '/', disposition: 'report' }]);
  });
  it('caps the number of reports and survives junk', () => {
    const many = Array.from({ length: 50 }, () => ({ type: 'csp-violation', body: { effectiveDirective: 'img-src' } }));
    expect(summarizeReports(many)).toHaveLength(MAX_REPORTS);
    expect(summarizeReports(null)).toEqual([]);
    expect(summarizeReports('x')).toEqual([]);
    expect(summarizeReports({ 'csp-report': 'x' })).toEqual([]);
    expect(summarizeReports([{ type: 'csp-violation', body: { effectiveDirective: "bad; directive<script>" } }])[0].directive).toBe('unknown');
  });
});

describe('POST /api/csp-report', () => {
  const post = (body, type = 'application/csp-report', extra = {}) => new Request('https://veriyield.vercel.app/api/csp-report', { method: 'POST', headers: { 'content-type': type, ...extra }, body });
  const report = JSON.stringify({ 'csp-report': { 'document-uri': 'https://veriyield.vercel.app/dashboard?a=1', 'blocked-uri': SECRET, 'effective-directive': 'connect-src' } });

  it('returns 204 with no-store and logs only the sanitized summary', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await POST(post(report));
    expect(res.status).toBe(204);
    expect(res.headers.get('cache-control')).toMatch(/no-store/);
    expect(await res.text()).toBe('');
    expect(warn).toHaveBeenCalledTimes(1);
    const line = warn.mock.calls[0].join(' ');
    expect(line).toContain('evil.example.com');
    expect(line).toContain('/dashboard');
    expect(line).not.toMatch(/SECRET|hunter2|token|\?a=1|8443/);
    warn.mockRestore();
  });
  it('accepts application/reports+json', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await POST(post(JSON.stringify([{ type: 'csp-violation', body: { blockedURL: 'inline', effectiveDirective: 'script-src', documentURL: 'https://veriyield.vercel.app/solana' } }]), 'application/reports+json'));
    expect(res.status).toBe(204);
    expect(warn.mock.calls[0].join(' ')).toContain('script-src');
    warn.mockRestore();
  });
  it('rejects other content types (415), bad JSON (400) and big bodies (413)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await POST(post(report, 'application/json'))).status).toBe(415);
    expect((await POST(post('{nope'))).status).toBe(400);
    expect((await POST(post('x'.repeat(MAX_BODY_BYTES + 1)))).status).toBe(413);
    expect((await POST(post(report, 'application/csp-report', { 'content-length': String(MAX_BODY_BYTES + 1) }))).status).toBe(413);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
  it('is POST only', async () => {
    const res = await GET();
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
  });
});
