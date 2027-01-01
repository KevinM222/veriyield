import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { robinhoodRpcOrigin, buildContentSecurityPolicyReportOnly, REPORT_TO_HEADER } = require('../config/securityHeaders.js');
const nextConfig = require('../next.config.js');

const BASE_ORIGIN = 'https://rpc.mainnet.chain.robinhood.com';

test('a valid https origin is accepted, with or without a path or an explicit port', () => {
  assert.equal(robinhoodRpcOrigin('https://rpc.example.com'), 'https://rpc.example.com');
  assert.equal(robinhoodRpcOrigin('https://rpc.example.com/v1/key?x=1'), 'https://rpc.example.com');
  assert.equal(robinhoodRpcOrigin('  https://rpc.example.com:8545/path  '), 'https://rpc.example.com:8545');
  assert.equal(robinhoodRpcOrigin('https://rpc.example.com:443'), 'https://rpc.example.com');
});

test('values that could inject into a CSP header add nothing', () => {
  const bad = [
    undefined, null, '', '   ', 42,
    'https://a.com;',
    'https://a.com;script-src *',
    'https://a.com"',
    "https://a.com'",
    'https://a.com b.com',
    'https://*.example.com',
    'https://user:pw@a.com',
    'https://user@a.com',
    'http://a.com',
    'ftp://a.com',
    'wss://a.com',
    'a.com',
    'https://',
    'not a url',
  ];
  for (const raw of bad) assert.equal(robinhoodRpcOrigin(raw), '', String(raw));
});

test('an unset or rejected value leaves connect-src exactly as built in; a valid one adds one origin', () => {
  const policy = (raw) => buildContentSecurityPolicyReportOnly(raw);
  const baseline = policy(undefined);
  for (const raw of ['https://a.com;', 'https://a.com"', 'https://*.example.com', 'https://user:pw@a.com', 'http://a.com']) {
    assert.equal(policy(raw), baseline, raw);
  }
  const withPort = policy('https://rpc.example.com:8545/key');
  assert.ok(withPort.includes(' https://rpc.example.com:8545 '));
  assert.equal(withPort.split(';').length, baseline.split(';').length, 'must not add directives');
  assert.ok(baseline.includes(BASE_ORIGIN));
});

test('the report-only policy keeps its directives and adds only report-uri and report-to', () => {
  const policy = buildContentSecurityPolicyReportOnly(undefined);
  const directives = policy.split('; ').map((d) => d.split(' ')[0]);
  assert.deepEqual(directives, ['default-src', 'script-src', 'style-src', 'img-src', 'font-src', 'connect-src', 'frame-src', 'worker-src', 'object-src', 'base-uri', 'form-action', 'frame-ancestors', 'report-uri', 'report-to']);
  assert.ok(policy.includes('report-uri /api/csp-report'));
  assert.ok(policy.includes('report-to csp-endpoint'));
  assert.ok(policy.includes("frame-ancestors 'none'; report-uri"));
});

test('Report-To defines the csp-endpoint group at the same-origin collector', () => {
  const group = JSON.parse(REPORT_TO_HEADER);
  assert.equal(group.group, 'csp-endpoint');
  assert.deepEqual(group.endpoints, [{ url: '/api/csp-report' }]);
  assert.ok(group.max_age > 0);
});

test('next.config sends the report-only CSP and Report-To, and no enforced CSP', async () => {
  const [{ headers }] = await nextConfig.headers();
  const keys = headers.map((h) => h.key);
  assert.ok(keys.includes('Content-Security-Policy-Report-Only'));
  assert.ok(keys.includes('Report-To'));
  assert.ok(!keys.includes('Content-Security-Policy'));
  const ro = headers.find((h) => h.key === 'Content-Security-Policy-Report-Only').value;
  assert.ok(ro.includes('report-uri /api/csp-report'));
  assert.equal(typeof nextConfig.webpack, 'function');
  const cfg = nextConfig.webpack({ resolve: { fallback: {} }, module: { rules: [] } });
  assert.deepEqual(Object.keys(cfg.resolve.fallback).sort(), ['@x402/core/client', '@x402/evm', '@x402/svm', '@x402/svm/exact/client', 'fs', 'net', 'tls']);
});
