import assert from 'node:assert/strict';
import test from 'node:test';
import { SOLANA_TOKENS } from '../app/solana/_lib/tokens.js';
import {
  balanceViewState,
  collectHeldTokens,
  describeHeldToken,
  presentHoldings,
  sanitizeTokenLabel,
  shouldRefreshOnFocus,
  tokenInitials,
} from '../app/solana/_lib/tokenMeta.js';
import { noWalletMessage, walletOpenMessage } from '../app/solana/_lib/connectCopy.js';

const USDC = SOLANA_TOKENS.find((token) => token.symbol === 'USDC');
const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';

test('token labels drop markup and control characters', () => {
  assert.equal(sanitizeTokenLabel('<script>alert(1)</script>'), 'alert(1)');
  assert.equal(sanitizeTokenLabel('A&B <img src=x>'), 'AB');
  assert.equal(sanitizeTokenLabel('bad\u0000name'), 'badname');
  assert.equal(sanitizeTokenLabel('x'.repeat(40), 8), 'xxxxxxxx');
  assert.equal(sanitizeTokenLabel('   '), '');
  assert.equal(tokenInitials('<b>us</b>'), 'US');
  assert.equal(tokenInitials(''), '?');
});

test('known mints keep a name and unknown mints stay unverified', () => {
  const listed = describeHeldToken(USDC.mint, 6);
  assert.equal(listed.verified, true);
  assert.equal(listed.symbol, 'USDC');
  assert.equal(listed.initials, 'US');
  const extra = describeHeldToken(BONK, 5);
  assert.equal(extra.symbol, 'BONK');
  assert.equal(extra.name, 'Bonk');
  assert.equal(extra.verified, true);
  const unknown = describeHeldToken('NotAListedMint111111111111111111111111111', 6);
  assert.equal(unknown.verified, false);
  assert.equal(unknown.name, 'Unverified token');
  assert.equal(unknown.symbol.includes('…'), true);
  const hostile = describeHeldToken('Mint111111111111111111111111111111111111111', 9, [{
    mint: 'Mint111111111111111111111111111111111111111',
    symbol: '<svg onload=alert(1)>',
    name: 'Name\n<script>x</script>',
    decimals: 9,
  }]);
  assert.equal(hostile.symbol.includes('<'), false);
  assert.equal(hostile.name.includes('<'), false);
});

test('collectHeldTokens sums every positive mint and keeps chain decimals', () => {
  const rows = collectHeldTokens([[{
    account: { data: { parsed: { info: { mint: USDC.mint, tokenAmount: { amount: '10', decimals: 6 } } } } },
  }, {
    account: { data: { parsed: { info: { mint: 'OtherMint111111111111111111111111111111111', tokenAmount: { amount: '0', decimals: 9 } } } } },
  }], [{
    account: { data: { parsed: { info: { mint: USDC.mint, tokenAmount: { amount: '5', decimals: 6 } } } } },
  }]]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].raw, 15n);
  assert.equal(rows[0].decimals, 6);
});

test('balance view covers loading, failure, offline, and stale reads', () => {
  assert.equal(balanceViewState({ offline: true, failed: true }).kind, 'offline');
  assert.equal(balanceViewState({ loading: true }).kind, 'loading');
  assert.match(balanceViewState({ failed: true }).message, /try again/i);
  const now = 100_000;
  assert.equal(balanceViewState({ updatedAt: now - 60_000, now }).kind, 'ready');
  assert.equal(balanceViewState({ updatedAt: now - 60_001, now }).kind, 'stale');
  assert.equal(shouldRefreshOnFocus(0, now), true);
  assert.equal(shouldRefreshOnFocus(now - 19_000, now), false);
  assert.equal(shouldRefreshOnFocus(now - 20_000, now), true);
  const shown = presentHoldings([
    { verified: true, symbol: 'USDC' },
    ...Array.from({ length: 10 }, (_, index) => ({ verified: false, symbol: `U${index}` })),
  ]);
  assert.equal(shown.rows.length, 9);
  assert.equal(shown.hiddenUnverified, 2);
});

test('wallet return copy names Phantom and Solflare', () => {
  assert.match(walletOpenMessage('phantom'), /Phantom/);
  assert.match(walletOpenMessage('solflare'), /Solflare/);
  assert.match(noWalletMessage(), /Phantom or Solflare/);
});
