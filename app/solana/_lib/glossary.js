export const GLOSSARY = {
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
  vaultAssets: 'Idle USDC plus USDC supplied to Kamino.',
  vaultIdle: 'USDC sitting in the vault, not yet supplied to Kamino.',
  sharePrice: 'USDC value of one vault share.',
  depositCap: 'Maximum USDC the vault will accept.',
};

export function glossaryText(key) {
  if (typeof key !== 'string' || !key) return '';
  return typeof GLOSSARY[key] === 'string' ? GLOSSARY[key] : '';
}
