import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { GLOSSARY, glossaryText } from '../app/solana/_lib/glossary.js';

const REQUIRED = {
  apy: 'APY: estimated yearly return, changes over time.',
  tvl: 'TVL: total value deposited in this product.',
  supplyApy: 'The yearly rate you earn for lending this token.',
  combinedApy: 'Average yearly rate across your positions, weighted by size.',
  verified: 'Verified: on the hand-checked token list. Unverified tokens are left out of totals.',
  obligation: 'Your Kamino lending account, which holds your deposits and borrows.',
  ltv: 'How much you borrowed compared with what you deposited.',
  liquidationLtv: 'The level where your deposits can be sold to repay the loan.',
  reserve: 'The pool for one token on Kamino.',
  mint: "The token's on-chain ID.",
  tokenProgram: 'The program that manages this token, classic SPL Token or Token-2022.',
  computeUnits: 'Compute units: how much work the simulation used.',
  computeUnitLimit: 'Suggested compute-unit limit: a cap on that work.',
  priorityFee: 'Priority fee: extra SOL paid to be processed faster.',
  lamports: 'Lamports: tiny units of SOL used for fees.',
  simulatedFee: 'Simulated fee: estimated SOL cost of this transaction.',
  messageVersion: 'Message version: the transaction format.',
  lastValidBlockHeight: 'Last valid block height: after this, the preview expires.',
  scopeOracle: 'Scope oracle: the price feed Kamino uses for this token.',
};

test('glossary keeps the short plain-English lines for Earn and portfolio terms', () => {
  for (const [key, text] of Object.entries(REQUIRED)) {
    assert.equal(GLOSSARY[key], text, key);
    assert.equal(glossaryText(key), text, key);
    assert.equal(text.includes('\n'), false, key);
    assert.ok(text.length <= 90, `${key} is too long`);
    assert.equal(/https?:\/\//.test(text), false, key);
  }
});

test('unknown glossary keys return an empty string', () => {
  assert.equal(glossaryText('missing'), '');
  assert.equal(glossaryText(''), '');
  assert.equal(glossaryText(null), '');
});

test('Solana Earn and portfolio screens reuse the glossary and one tooltip', () => {
  const files = [
    'app/solana/_components/SolanaKamino.js',
    'app/solana/_components/SolanaDepositPlan.js',
    'app/solana/_components/SolanaAllocation.js',
    'app/solana/_components/SolanaPortfolio.js',
    'app/solana/_components/SolanaKaminoPositions.js',
    'app/solana/_components/SolanaKaminoPreview.js',
  ];
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    assert.equal(source.includes("from '../_lib/glossary'"), true, file);
    assert.equal(source.includes('SolanaInfoTip'), true, file);
  }
  const kamino = readFileSync('app/solana/_components/SolanaKamino.js', 'utf8');
  assert.equal(kamino.includes("glossaryText('apy')"), true);
  assert.equal(kamino.includes("glossaryText('tvl')"), true);
  const plan = readFileSync('app/solana/_components/SolanaDepositPlan.js', 'utf8');
  assert.equal(plan.includes("glossaryText('supplyApy')"), true);
  const allocation = readFileSync('app/solana/_components/SolanaAllocation.js', 'utf8');
  assert.equal(allocation.includes("glossaryText('verified')"), true);
  assert.equal(allocation.includes("glossaryText('combinedApy')"), true);
  const portfolio = readFileSync('app/solana/_components/SolanaPortfolio.js', 'utf8');
  assert.equal(portfolio.includes("glossaryText('verified')"), true);
  assert.equal(portfolio.includes("glossaryText('mint')"), true);
  assert.equal(portfolio.includes("glossaryText('tokenProgram')"), true);
  const positions = readFileSync('app/solana/_components/SolanaKaminoPositions.js', 'utf8');
  assert.equal(positions.includes("glossaryText('obligation')"), true);
  assert.equal(positions.includes("glossaryText('ltv')"), true);
  assert.equal(positions.includes("glossaryText('liquidationLtv')"), true);
  assert.equal(positions.includes("glossaryText('reserve')"), true);
});

test('Kamino preview keeps the result line visible and tucks technical fields into Details', () => {
  const preview = readFileSync('app/solana/_components/SolanaKaminoPreview.js', 'utf8');
  assert.equal(preview.includes('Simulation succeeded'), true);
  assert.equal(preview.includes('Preview (simulation only)'), true);
  assert.match(preview, /<details[\s\S]*Compute units used/);
  assert.match(preview, /<details[\s\S]*Priority fee estimate/);
  assert.match(preview, /<details[\s\S]*Message version/);
  assert.match(preview, /<details[\s\S]*Last valid block height/);
  assert.match(preview, /<details[\s\S]*Scope oracle/);
  assert.match(preview, /<details[\s\S]*lamports/);
  const resultAt = preview.indexOf('>Result<');
  const detailsAt = preview.indexOf('<details');
  assert.ok(resultAt > 0 && detailsAt > resultAt);
  assert.equal(preview.includes("glossaryText('computeUnits')"), true);
  assert.equal(preview.includes("glossaryText('priorityFee')"), true);
  assert.equal(preview.includes("glossaryText('lamports')"), true);
  assert.equal(preview.includes("glossaryText('messageVersion')"), true);
  assert.equal(preview.includes("glossaryText('lastValidBlockHeight')"), true);
  assert.equal(preview.includes("glossaryText('scopeOracle')"), true);
});
