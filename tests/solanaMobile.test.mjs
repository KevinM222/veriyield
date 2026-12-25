import assert from 'node:assert/strict';
import test from 'node:test';
import { bytesFromKey } from '../app/solana/_lib/legacyInjectedWallet.js';
import { arrangeWalletRows, isSolanaMainnetChain, restoreWalletAccount } from '../app/solana/_lib/mobileWallet.js';
import { clearScheduledCopy, scheduleCopyReset } from '../app/solana/_lib/copyReset.js';
import { sumListedBalances } from '../app/solana/_lib/holdings.js';
import { formatAmount, formatDisplayAmount, formatUpdatedAt } from '../app/solana/_lib/format.js';
import { portfolioStatusLine, showFundingHints } from '../app/solana/_lib/portfolioStatus.js';
import { SOLANA_TOKENS } from '../app/solana/_lib/tokens.js';

function request(headers) {
  const map = new Map(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return { headers: { get: (name) => map.get(String(name).toLowerCase()) ?? null } };
}

test('bytesFromKey rejects a missing or all-zero public key', () => {
  assert.equal(bytesFromKey({ toBase58: () => 'So11111111111111111111111111111111111111112' }), null);
  assert.equal(bytesFromKey({ toBytes: () => new Uint8Array(32) }), null);
  const real = new Uint8Array(32);
  real[0] = 7;
  assert.deepEqual(bytesFromKey({ toBytes: () => real }), real);
});

test('mainnet chain check accepts solana:mainnet only', () => {
  assert.equal(isSolanaMainnetChain('solana:mainnet'), true);
  assert.equal(isSolanaMainnetChain('solana:mainnet-beta'), true);
  assert.equal(isSolanaMainnetChain('solana:devnet'), false);
});

test('a stale saved account is replaced by the connected wallet’s first account', () => {
  const solflare = { address: 'So1flare111111111111111111111111111111111' };
  const phantomNew = { address: 'PhantomNew111111111111111111111111111111' };
  const wallets = [
    { name: 'Phantom', accounts: [phantomNew] },
    { name: 'Solflare', accounts: [solflare, { address: 'So1flare222222222222222222222222222222222' }] },
  ];
  const kept = restoreWalletAccount({
    selectedAddress: solflare.address,
    savedKey: 'Solflare:So1flare111111111111111111111111111111111',
    wallets,
  });
  assert.equal(kept.account, null);
  assert.equal(kept.storage, null);
  const stale = restoreWalletAccount({
    selectedAddress: solflare.address,
    savedKey: 'Phantom:PhantomOld11111111111111111111111111111',
    wallets,
  });
  assert.equal(stale.account, null);
  assert.equal(stale.storage, `Solflare:${solflare.address}`);
  const missing = restoreWalletAccount({
    selectedAddress: 'PhantomOld11111111111111111111111111111',
    savedKey: 'Phantom:PhantomOld11111111111111111111111111111',
    wallets,
  });
  assert.equal(missing.account, phantomNew);
  assert.equal(missing.storage, `Phantom:${phantomNew.address}`);
});

test('a copy timer replaces the previous one and can be cleared', () => {
  const cleared = [];
  const first = scheduleCopyReset(0, (id) => cleared.push(id), () => 4, 1500, () => {});
  const second = scheduleCopyReset(first, (id) => cleared.push(id), () => 9, 1500, () => {});
  assert.deepEqual(cleared, [4]);
  assert.equal(second, 9);
  assert.equal(clearScheduledCopy(second, (id) => cleared.push(id)), 0);
  assert.deepEqual(cleared, [4, 9]);
});

test('inside a wallet browser a missing wallet is not a deep link', () => {
  const rows = arrangeWalletRows([], { isMobile: true, inWalletBrowser: true, deferMissing: false });
  assert.deepEqual(rows.map((row) => row.kind), ['pending', 'pending']);
  assert.equal(rows[0].status, 'unavailable');
});

test('pinned wallets stay ahead of later registered wallets', () => {
  const rows = arrangeWalletRows([
    { name: 'Backpack' },
    { name: 'Solflare' },
    { name: 'Mobile Wallet Adapter' },
    { name: 'Phantom' },
  ]);
  assert.deepEqual(rows.map((row) => row.wallet.name), [
    'Phantom',
    'Solflare',
    'Backpack',
    'Mobile Wallet Adapter',
  ]);
});

test('sumListedBalances keeps a positive listed mint and skips the rest', () => {
  const usdc = SOLANA_TOKENS.find((token) => token.symbol === 'USDC');
  const rows = sumListedBalances([[{
    account: {
      data: {
        parsed: {
          info: {
            mint: usdc.mint,
            tokenAmount: { amount: '2500000' },
          },
        },
      },
    },
  }, {
    account: {
      data: {
        parsed: {
          info: {
            mint: 'NotAListedMint111111111111111111111111111',
            tokenAmount: { amount: '10' },
          },
        },
      },
    },
  }]], SOLANA_TOKENS);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].token.symbol, 'USDC');
  assert.equal(rows[0].raw, 2500000n);
  assert.equal(formatAmount(rows[0].raw, usdc.decimals), '2.5000');
  assert.equal(formatDisplayAmount(9300003432460337n, 9), '9,300,003.4325');
  assert.equal(formatDisplayAmount(1n, 9), '<0.0001');
  assert.equal(formatUpdatedAt(0), '');
  assert.equal(formatUpdatedAt(Number.NaN), '');
});

test('an empty connected wallet explains that the page is read-only', () => {
  const line = portfolioStatusLine({ solRaw: 0n, listedCount: 0, balancesReady: true });
  assert.equal(line, 'Wallet connected. Read-only. No SOL or listed tokens yet.');
  assert.equal(showFundingHints({ solRaw: 0n, listedCount: 0, balancesReady: true }), true);
  assert.equal(showFundingHints({ solRaw: 1n, listedCount: 0, balancesReady: true }), false);
  assert.equal(
    portfolioStatusLine({ solRaw: 1n, listedCount: 1, balancesReady: true }),
    'Wallet connected. Read-only.',
  );
});

test('hosted runtime without VERCEL_ENV does not mint a session', async () => {
  const previous = {
    vercel: process.env.VERCEL,
    env: process.env.VERCEL_ENV,
    secret: process.env.SOLANA_RPC_PROXY_SECRET,
  };
  process.env.VERCEL = '1';
  delete process.env.VERCEL_ENV;
  delete process.env.SOLANA_RPC_PROXY_SECRET;
  const { GET, POST, isSameOrigin } = await import('../app/api/solana-rpc/route.js');
  const blocked = await GET(request({
    host: 'veriyield.test',
    origin: 'https://veriyield.test',
    'sec-fetch-site': 'same-origin',
  }));
  assert.equal(blocked.status, 503);

  assert.equal(isSameOrigin(request({
    host: 'veriyield.test',
    'sec-fetch-site': 'same-origin',
  })), true);
  assert.equal(isSameOrigin(request({
    host: 'veriyield.test',
    'sec-fetch-site': 'same-origin',
  }), { requireOrigin: true }), false);
  assert.equal(isSameOrigin(request({
    host: 'veriyield.test',
    origin: 'https://veriyield.test',
  }), { requireOrigin: true }), true);

  process.env.SOLANA_RPC_PROXY_SECRET = 'x'.repeat(32);
  delete process.env.VERCEL;
  process.env.VERCEL_ENV = 'development';
  const session = await GET(request({
    host: 'veriyield.test',
    'sec-fetch-site': 'same-origin',
  }));
  assert.equal(session.status, 200);
  const setCookies = session.headers.getSetCookie();
  assert.equal(setCookies.length, 6);
  assert.equal(setCookies.every((cookie) => cookie.includes('SameSite=Lax')), true);
  assert.equal(setCookies.some((cookie) => cookie.includes('Path=/api/solana-rpc')), true);
  assert.equal(setCookies.some((cookie) => cookie.includes('Path=/api/solana-activity')), true);
  assert.equal(setCookies.some((cookie) => cookie.includes('Path=/api/kamino-simulate')), true);
  assert.equal(setCookies.some((cookie) => cookie.includes('Path=/api/solana-send')), true);
  assert.equal(setCookies.some((cookie) => cookie.includes('Path=/api/solana-assets')), true);
  assert.equal(setCookies.some((cookie) => cookie.includes('Path=/api/kamino-positions')), true);
  assert.equal(setCookies.some((cookie) => /Path=\/api;/.test(cookie)), false);
  const token = setCookies[0].split(';')[0].split('=').slice(1).join('=');
  assert.equal(setCookies[1].startsWith(`veriyield_solana_rpc=${token}`), true);
  const post = await POST({
    ...request({
      host: 'veriyield.test',
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
      cookie: `veriyield_solana_rpc=${token}`,
    }),
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'getBalance',
          params: ['9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'],
        })));
        controller.close();
      },
    }),
  });
  assert.equal(post.status, 403);

  process.env.VERCEL = previous.vercel;
  if (previous.env === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = previous.env;
  if (previous.secret === undefined) delete process.env.SOLANA_RPC_PROXY_SECRET;
  else process.env.SOLANA_RPC_PROXY_SECRET = previous.secret;
});
