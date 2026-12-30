// Vault addresses come from server env. Unset means the vault is not deployed.

const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const KLEND_PROGRAM_ID = 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD';
export const KAMINO_MAIN_MARKET = '7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF';
export const KAMINO_MARKET_AUTHORITY = '9DrvZvyWh1HuAoZxvYWMvkf2XCzryCpGgHqrMjyDWpmo';
export const USDC_RESERVE = 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59';
export const USDC_LIQUIDITY_SUPPLY = 'Bgq7trRgVMeq33yt235zM2onQ4bRDBsY5EWiTetF4qw6';
export const USDC_COLLATERAL_MINT = 'B8V6WVjPxW1UGwVDfxH2d2r8SyT4cqn7dQRK6XneVa7D';
export const SCOPE_PRICES = '3t4JZcueEzTbVP6kLxXrL3VpWx45jDer4eqysweBchNH';
export const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const INSTRUCTIONS_SYSVAR = 'Sysvar1nstructions1111111111111111111111111';

function readAddress(name) {
  const raw = process.env[name];
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  return BASE58_ADDRESS.test(trimmed) ? trimmed : '';
}

export function vaultDeployment() {
  const programId = readAddress('SOLANA_VAULT_PROGRAM_ID');
  const vault = readAddress('SOLANA_VAULT_ADDRESS');
  if (!programId || !vault) return { deployed: false };
  return { deployed: true, programId, vault };
}
