import assert from 'node:assert/strict';
import test from 'node:test';
import { SOLANA_TOKENS } from '../app/solana/_lib/tokens.js';
import {
  catalogPaths,
  depositHistoryPath,
  isAllowedReadPath,
  resolveKaminoOrigin,
  KAMINO_HOST,
  userPaths,
} from '../app/solana/_lib/kaminoSource.js';
import {
  earnPositions,
  formatRate,
  formatUiAmount,
  formatUsd,
  lendDepositTargets,
  positionFromHistory,
  selectProducts,
} from '../app/solana/_lib/kaminoView.js';

const USDC = SOLANA_TOKENS.find((token) => token.symbol === 'USDC');
const RESERVE = 'D6q6wuobro6MPQbGCq2w8C1z3p5s5h3k3k3k3k3k3k3k';
const VAULT = 'HJFEPR111111111111111111111111111111111111';
const OBLIGATION = '5Rvm48nSVMsqmNJovS4kVAWUS6HX9jRiG3UsPq5VsyPV';
const WALLET = 'HYumVSYbkdCe7zcPDMAWxYhaNgEAwYAeyc9iRVwkP9Xv';

test('rates and amounts format as informational display text', () => {
  assert.equal(formatRate('0.04196896716282361'), '4.20%');
  assert.equal(formatRate('0.000003109'), '<0.01%');
  assert.equal(formatRate('0'), '0.00%');
  assert.equal(formatRate('0.10808522015430255'), '10.8%');
  assert.equal(formatUsd('165426356.93'), '$165.43M');
  assert.equal(formatUsd('0'), '$0');
  assert.equal(formatUsd('0.000078'), '<$0.01');
  assert.equal(formatUiAmount('0.100000713'), '0.1000');
  assert.equal(formatUiAmount('0.000000711'), '<0.0001');
});

test('listed products keep material lend reserves and the largest earn vault', () => {
  const products = selectProducts([
    {
      reserve: 'D6q6wuobro6MPQbGCq2w8C1z3p5s5h3k3k3k3k3k3k3k',
      liquidityToken: 'USDC',
      liquidityTokenMint: USDC.mint,
      supplyApy: '0.04',
      totalSupplyUsd: '165000000',
    },
    {
      reserve: '5xXxt9obro6MPQbGCq2w8C1z3p5s5h3k3k3k3k3k3k3k',
      liquidityToken: 'USDC',
      liquidityTokenMint: USDC.mint,
      supplyApy: '0',
      totalSupplyUsd: '0.10',
    },
    {
      reserve: 'NotARealMintReserve111111111111111111111111',
      liquidityToken: 'OTHER',
      liquidityTokenMint: 'NotAListedMint111111111111111111111111111',
      supplyApy: '0.2',
      totalSupplyUsd: '999999',
    },
  ], {
    [VAULT]: {
      token: USDC.mint,
      apy: { total: '0.0864' },
      holdings: { totalAumIncludingFeesUsd: '11619867.51' },
      tokensPerShare: '1',
      sharePrice: '1',
    },
    DustVault111111111111111111111111111111111: {
      token: USDC.mint,
      apy: { total: '0.5' },
      holdings: { totalAumIncludingFeesUsd: '12' },
    },
  }, SOLANA_TOKENS);
  assert.deepEqual(products.map((row) => row.name), ['USDC lend', 'USDC earn']);
  assert.equal(products[0].supplyApy, '4.00%');
  assert.equal(products[0].tvlUsd, '$165.00M');
  assert.equal(products[1].supplyApy, '8.64%');
});

test('an obligation read ignores nested market data and zero deposits', () => {
  const found = lendDepositTargets([{
    obligationAddress: OBLIGATION,
    market: { rpc: 'hidden' },
    state: {
      deposits: [
        { depositReserve: RESERVE, depositedAmount: '0' },
        { depositReserve: 'EVbyPKrHG6WBfm4dLxLMJpUDY43cCAcHSpV3KYjKsktW', depositedAmount: '99899438' },
      ],
    },
  }]);
  assert.equal(found.truncated, false);
  assert.equal(found.targets.length, 1);
  assert.equal(found.targets[0].reserve, 'EVbyPKrHG6WBfm4dLxLMJpUDY43cCAcHSpV3KYjKsktW');
  const row = positionFromHistory(
    { reserve: found.targets[0].reserve, liquidityToken: 'JITOSOL' },
    [{ tokenAmount: '0.100000713', usdAmount: '9.33', cumulativeInterestEarnedUsd: '0.000078' }],
  );
  assert.equal(row.deposited, '0.1000');
  assert.equal(row.valueUsd, '$9.33');
  assert.equal(row.earnedUsd, '<$0.01');
  assert.equal(JSON.stringify(row).includes('hidden'), false);
});

test('earn shares become a deposited amount and an empty list stays empty', () => {
  const rows = earnPositions([{
    vaultAddress: VAULT,
    totalShares: '2',
    stakedShares: '0',
    unstakedShares: '2',
  }], {
    [VAULT]: { token: USDC.mint, tokensPerShare: '1.5', sharePrice: '1.25' },
  }, SOLANA_TOKENS);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'USDC earn');
  assert.equal(rows[0].deposited, '3.0000');
  assert.equal(rows[0].valueUsd, '$2.50');
  assert.deepEqual(earnPositions([], {}, SOLANA_TOKENS), []);
});

test('read paths stay on the allowlist and reject transaction endpoints', () => {
  for (const path of [...catalogPaths(), ...userPaths(WALLET)]) {
    assert.equal(isAllowedReadPath(path), true, path);
  }
  const history = depositHistoryPath(OBLIGATION, RESERVE, 1_700_000_000_000);
  assert.equal(isAllowedReadPath(history), true);
  assert.equal(isAllowedReadPath('/kvaults/transactions'), false);
  assert.equal(isAllowedReadPath('/kamino-market/not-the-market/users/' + WALLET + '/obligations'), false);
  assert.deepEqual(userPaths('not-an-address'), []);
  const origin = resolveKaminoOrigin('');
  assert.equal(new URL(origin).host, KAMINO_HOST);
  assert.equal(resolveKaminoOrigin('https://example.com'), null);
  assert.equal(resolveKaminoOrigin('http://' + KAMINO_HOST), null);
});
