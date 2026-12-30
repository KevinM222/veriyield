// Instruction builders for the VeriYield vault. Account order matches the program IDL.

import { AccountRole, address } from '@solana/kit';
import {
  INSTRUCTIONS_SYSVAR,
  KAMINO_MAIN_MARKET,
  KAMINO_MARKET_AUTHORITY,
  KLEND_PROGRAM_ID,
  SCOPE_PRICES,
  TOKEN_PROGRAM_ID,
  USDC_COLLATERAL_MINT,
  USDC_LIQUIDITY_SUPPLY,
  USDC_MINT,
  USDC_RESERVE,
} from './vaultConfig.js';

export const VAULT_IX = Object.freeze({
  deposit: {
    discriminator: Uint8Array.from([242, 35, 198, 137, 82, 225, 242, 182]),
    accounts: [
      ['user', true, false],
      ['vault', false, true],
      ['vault_authority', false, false],
      ['share_mint', false, true],
      ['vault_usdc', false, true],
      ['vault_ctoken', false, true],
      ['user_usdc', false, true],
      ['user_shares', false, true],
      ['klend_program', false, false],
      ['reserve', false, true],
      ['lending_market', false, false],
      ['lending_market_authority', false, false],
      ['liquidity_mint', false, false],
      ['liquidity_supply', false, true],
      ['collateral_mint', false, true],
      ['scope_prices', false, false],
      ['instructions_sysvar', false, false],
      ['token_program', false, false],
    ],
  },
  withdraw: {
    discriminator: Uint8Array.from([183, 18, 70, 156, 148, 109, 161, 34]),
  },
  redeem: {
    discriminator: Uint8Array.from([184, 12, 86, 149, 70, 196, 97, 225]),
  },
});

VAULT_IX.withdraw.accounts = VAULT_IX.deposit.accounts;
VAULT_IX.redeem.accounts = VAULT_IX.deposit.accounts;

function role(signer, writable) {
  if (writable && signer) return AccountRole.WRITABLE_SIGNER;
  if (signer) return AccountRole.READONLY_SIGNER;
  if (writable) return AccountRole.WRITABLE;
  return AccountRole.READONLY;
}

const U64_MAX = 2n ** 64n - 1n;

function u64le(value) {
  const raw = BigInt(value);
  if (raw < 0n || raw > U64_MAX) throw new Error('amount exceeds u64');
  const buf = new Uint8Array(8);
  new DataView(buf.buffer).setBigUint64(0, raw, true);
  return buf;
}

export function buildVaultInstruction({
  programId,
  name,
  accounts,
  amount,
  bound,
}) {
  const spec = VAULT_IX[name];
  if (!spec) throw new Error('unknown vault instruction');
  const data = new Uint8Array(8 + 16);
  data.set(spec.discriminator, 0);
  data.set(u64le(amount), 8);
  data.set(u64le(bound), 16);
  return {
    programAddress: address(programId),
    accounts: spec.accounts.map(([key, signer, writable]) => ({
      address: address(accounts[key]),
      role: role(signer, writable),
    })),
    data,
  };
}

export function vaultUserAccounts({
  user,
  vault,
  authority,
  shareMint,
  vaultUsdc,
  vaultCtoken,
  userUsdc,
  userShares,
}) {
  return {
    user,
    vault,
    vault_authority: authority,
    share_mint: shareMint,
    vault_usdc: vaultUsdc,
    vault_ctoken: vaultCtoken,
    user_usdc: userUsdc,
    user_shares: userShares,
    klend_program: KLEND_PROGRAM_ID,
    reserve: USDC_RESERVE,
    lending_market: KAMINO_MAIN_MARKET,
    lending_market_authority: KAMINO_MARKET_AUTHORITY,
    liquidity_mint: USDC_MINT,
    liquidity_supply: USDC_LIQUIDITY_SUPPLY,
    collateral_mint: USDC_COLLATERAL_MINT,
    scope_prices: SCOPE_PRICES,
    instructions_sysvar: INSTRUCTIONS_SYSVAR,
    token_program: TOKEN_PROGRAM_ID,
  };
}
