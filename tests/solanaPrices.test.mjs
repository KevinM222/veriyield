import assert from 'node:assert/strict';
import test from 'node:test';
import { SOL_MINT } from '../app/solana/_lib/valuation.js';

function request(headers = {}) {
  return {
    url: 'http://veriyield.test/api/solana-prices',
    headers: {
      get(name) {
        return headers[name.toLowerCase()] ?? headers[name] ?? null;
      },
    },
  };
}

function sameOrigin(extra = {}) {
  return request({
    host: 'veriyield.test',
    'sec-fetch-site': 'same-origin',
    ...extra,
  });
}

function resetPrices() {
  globalThis.__veriyieldPrices = { buckets: new Map(), cache: null, flight: null };
}

function mockPriceFetch() {
  const previous = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({
      [SOL_MINT]: { usdPrice: 65.5, blockId: 1 },
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return {
    calls: () => calls,
    restore() {
      globalThis.fetch = previous;
    },
  };
}

test('the price route rate-limits each client and counts cache hits', async () => {
  resetPrices();
  const fetchMock = mockPriceFetch();
  try {
    const { GET } = await import('../app/api/solana-prices/route.js');
    const headers = { 'x-vercel-forwarded-for': '203.0.113.10' };
    for (let i = 0; i < 30; i += 1) {
      const response = await GET(sameOrigin(headers));
      assert.equal(response.status, 200);
    }
    const limited = await GET(sameOrigin(headers));
    assert.equal(limited.status, 429);
    assert.equal(fetchMock.calls(), 1);

    const other = await GET(sameOrigin({ 'x-vercel-forwarded-for': '203.0.113.11' }));
    assert.equal(other.status, 200);
  } finally {
    fetchMock.restore();
    resetPrices();
  }
});

test('the price route ignores a spoofed x-forwarded-for header', async () => {
  resetPrices();
  const fetchMock = mockPriceFetch();
  try {
    const { GET } = await import('../app/api/solana-prices/route.js');
    for (let i = 0; i < 30; i += 1) {
      const response = await GET(sameOrigin({ 'x-forwarded-for': `198.51.100.${i}` }));
      assert.equal(response.status, 200);
    }
    const limited = await GET(sameOrigin({ 'x-forwarded-for': '198.51.100.200' }));
    assert.equal(limited.status, 429);
  } finally {
    fetchMock.restore();
    resetPrices();
  }
});

test('the price route still rejects a cross-origin read before the limiter', async () => {
  resetPrices();
  const { GET } = await import('../app/api/solana-prices/route.js');
  const denied = await GET(request({
    host: 'veriyield.test',
    origin: 'https://evil.test',
    'sec-fetch-site': 'cross-site',
  }));
  assert.equal(denied.status, 403);
});
