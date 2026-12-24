import assert from 'node:assert/strict';
import test from 'node:test';
import { SOLANA_TOKENS, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '../app/solana/_lib/tokens.js';
import { collectHeldTokens } from '../app/solana/_lib/tokenMeta.js';
import { parseTokenAccount } from '../app/solana/_lib/tokenAccounts.js';
import {
  applyDasMetadata,
  parseDasAsset,
  parseDasAssetList,
  sanitizeDasImage,
} from '../app/solana/_lib/dasMeta.js';
import { mergeHoldingsWithPrices } from '../app/solana/_lib/priceMerge.js';
import { loadDasAssets, resetDasCache } from '../app/api/solana-assets/_lib/das.js';
import { describeHeldToken } from '../app/solana/_lib/tokenMeta.js';

const OWNER = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
const PYUSD = '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo';
const UNKNOWN = 'UnkMintFake11111111111111111111111111111111';

function tokenAccount({ mint, amount, decimals, programId, program }) {
  return {
    account: {
      owner: programId,
      data: {
        parsed: {
          program,
          info: {
            mint,
            owner: OWNER,
            tokenAmount: { amount, decimals },
          },
        },
      },
    },
  };
}

test('Token-2022 jsonParsed accounts parse and sum with SPL Token accounts', () => {
  const parsed = parseTokenAccount(tokenAccount({
    mint: PYUSD,
    amount: '2500000',
    decimals: 6,
    programId: TOKEN_2022_PROGRAM_ID,
    program: 'spl-token-2022',
  }));
  assert.equal(parsed.raw, 2500000n);
  assert.equal(parsed.program, 'token-2022');
  assert.equal(parsed.decimals, 6);

  const rows = collectHeldTokens([
    [tokenAccount({
      mint: PYUSD,
      amount: '1000000',
      decimals: 6,
      programId: TOKEN_PROGRAM_ID,
      program: 'spl-token',
    })],
    [tokenAccount({
      mint: PYUSD,
      amount: '500000',
      decimals: 6,
      programId: TOKEN_2022_PROGRAM_ID,
      program: 'spl-token-2022',
    })],
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].raw, 1500000n);
});

test('DAS metadata is sanitized and unknown mints stay truncated without a remote image', () => {
  assert.equal(sanitizeDasImage('javascript:alert(1)'), null);
  assert.equal(sanitizeDasImage('http://cdn.example.test/token.png'), null);
  const image = sanitizeDasImage('https://cdn.example.test/token.png');
  assert.equal(image, 'https://cdn.example.test/token.png');

  const asset = parseDasAsset({
    id: UNKNOWN,
    content: {
      metadata: { name: '<b>Mystery</b>', symbol: 'MY<script>' },
      links: { image: 'https://cdn.example.test/token.png' },
    },
    token_info: { decimals: 6 },
  });
  assert.equal(asset.symbol.includes('<'), false);
  assert.equal(asset.name.includes('<'), false);
  assert.equal(asset.image, 'https://cdn.example.test/token.png');

  const unknown = describeHeldToken(UNKNOWN, 6);
  assert.equal(unknown.verified, false);
  assert.equal(unknown.symbol.includes('…'), true);
  const withDas = applyDasMetadata(unknown, parseDasAssetList([asset]));
  assert.equal(withDas.verified, false);
  assert.equal(withDas.symbol, unknown.symbol);
  assert.equal(withDas.name, 'Unverified token');
  assert.equal(withDas.image, null);
  const withoutDas = applyDasMetadata(unknown, new Map());
  assert.equal(withoutDas.image, null);
});

test('a fake mint whose DAS metadata says USDC stays truncated, unverified, and imageless', () => {
  const fakeMint = 'FakeMint111111111111111111111111111111111';
  const spoofed = parseDasAsset({
    id: fakeMint,
    content: {
      metadata: { name: 'USD Coin', symbol: 'USDC' },
      links: { image: 'https://cdn.example.test/usdc.png' },
    },
    token_info: { decimals: 6, symbol: 'USDC' },
  });
  const row = applyDasMetadata(describeHeldToken(fakeMint, 6), parseDasAssetList([spoofed]));
  assert.equal(row.verified, false);
  assert.equal(row.symbol, describeHeldToken(fakeMint, 6).symbol);
  assert.equal(row.symbol.includes('…'), true);
  assert.equal(row.symbol.includes('USDC'), false);
  assert.equal(row.name, 'Unverified token');
  assert.equal(row.image, null);
});

test('a verified mint still takes a DAS image and keeps its listed name', () => {
  const usdc = SOLANA_TOKENS.find((token) => token.symbol === 'USDC');
  const listed = describeHeldToken(usdc.mint, 6);
  const asset = parseDasAsset({
    id: usdc.mint,
    content: {
      metadata: { name: 'USD Coin', symbol: 'USDC' },
      links: { image: 'https://cdn.example.test/usdc.png' },
    },
  });
  const row = applyDasMetadata(listed, parseDasAssetList([asset]));
  assert.equal(row.verified, true);
  assert.equal(row.symbol, 'USDC');
  assert.equal(row.name, 'USD Coin');
  assert.equal(row.image, 'https://cdn.example.test/usdc.png');
});

test('DAS absent degrades to the token-account path', async () => {
  const previous = process.env.SOLANA_DAS_RPC_URL;
  delete process.env.SOLANA_DAS_RPC_URL;
  resetDasCache();
  try {
    const body = await loadDasAssets(OWNER);
    assert.deepEqual(body, { ok: true, source: 'token-accounts', assets: [] });
  } finally {
    if (previous === undefined) delete process.env.SOLANA_DAS_RPC_URL;
    else process.env.SOLANA_DAS_RPC_URL = previous;
    resetDasCache();
  }
});

test('Jupiter prices merge onto held mints that have a quote', () => {
  const rows = mergeHoldingsWithPrices([
    { mint: PYUSD, raw: 2_000_000n, decimals: 6, verified: true },
    { mint: UNKNOWN, raw: 1_000_000n, decimals: 6, verified: false },
  ], { [PYUSD]: '1', [UNKNOWN]: '2.5' });
  assert.equal(rows[0].usdLabel, '$2.00');
  assert.equal(rows[1].usdLabel, '$2.50');
  const missing = mergeHoldingsWithPrices([
    { mint: UNKNOWN, raw: 1_000_000n, decimals: 6 },
  ], {});
  assert.equal(missing[0].usdLabel, '');
});
