import { Reserve } from '@kamino-finance/klend-sdk';
import { findAssociatedTokenPda } from '@solana-program/token';
import { address } from '@solana/kit';
import { rpcUrls } from '../../solana-upstream';
import { decodeVault, deriveVaultPdas, mintSupply, summarizeVault, tokenAmount } from '../../../solana/_lib/vaultAccounts.js';
import { ctokensToLiquidity } from '../../../solana/_lib/vaultMath.js';
import { USDC_COLLATERAL_MINT, USDC_RESERVE, vaultDeployment } from '../../../solana/_lib/vaultConfig.js';

function decodeAccount(value) {
  if (!value?.data) return null;
  const raw = Array.isArray(value.data) ? value.data[0] : value.data;
  return Uint8Array.from(Buffer.from(raw, 'base64'));
}

async function rpc(method, params) {
  let last = null;
  for (const url of rpcUrls()) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      if (!response.ok) {
        last = new Error(`rpc ${response.status}`);
        continue;
      }
      const body = await response.json();
      if (body.error) {
        last = new Error(body.error.message || 'rpc error');
        continue;
      }
      return body.result;
    } catch (error) {
      last = error;
    }
  }
  throw last || new Error('rpc unavailable');
}

function kaminoValue(reserveData, ctokenBalance, collateralSupply) {
  const reserve = Reserve.decode(Buffer.from(reserveData));
  const available = BigInt(reserve.liquidity.totalAvailableAmount.toString());
  const borrowed = BigInt(reserve.liquidity.borrowedAmountSf.toString()) >> 60n;
  const protocol = BigInt(reserve.liquidity.accumulatedProtocolFeesSf.toString()) >> 60n;
  const referrer = BigInt(reserve.liquidity.accumulatedReferrerFeesSf.toString()) >> 60n;
  const pending = BigInt(reserve.liquidity.pendingReferrerFeesSf.toString()) >> 60n;
  const total = available + borrowed - protocol - referrer - pending;
  const supply = collateralSupply || BigInt(reserve.collateral.mintTotalSupply.toString());
  return ctokensToLiquidity(ctokenBalance, total < 0n ? 0n : total, supply);
}

export async function readVaultView(wallet) {
  const deployment = vaultDeployment();
  if (!deployment.deployed) return { deployed: false };
  const pdas = await deriveVaultPdas(deployment.programId);
  if (pdas.vault !== deployment.vault) return { deployed: false, error: 'vault address mismatch' };

  const keys = [deployment.vault, pdas.vaultUsdc, pdas.vaultCtoken, pdas.shareMint, USDC_RESERVE, USDC_COLLATERAL_MINT];
  let userShares = null;
  if (wallet) {
    const [shareAta] = await findAssociatedTokenPda({
      owner: address(wallet),
      mint: address(pdas.shareMint),
      tokenProgram: address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'),
    });
    keys.push(shareAta);
  }
  const result = await rpc('getMultipleAccounts', [keys, { encoding: 'base64' }]);
  const accounts = result?.value || [];
  const vaultData = decodeAccount(accounts[0]);
  if (!vaultData) return { deployed: false, error: 'vault account missing' };
  const vault = decodeVault(vaultData);
  const idleData = decodeAccount(accounts[1]);
  const ctokenData = decodeAccount(accounts[2]);
  const shareMintData = decodeAccount(accounts[3]);
  const reserveData = decodeAccount(accounts[4]);
  if (!idleData || !ctokenData || !shareMintData || !reserveData) {
    throw new Error('vault account missing');
  }
  const idle = tokenAmount(idleData);
  const ctokens = tokenAmount(ctokenData);
  const shares = mintSupply(shareMintData);
  const collateralSupply = mintSupply(decodeAccount(accounts[5]) || new Uint8Array());
  const kamino = kaminoValue(reserveData, ctokens, collateralSupply);
  if (wallet) userShares = tokenAmount(decodeAccount(accounts[6]) || new Uint8Array());
  return {
    deployed: true,
    programId: deployment.programId,
    vault: deployment.vault,
    ...summarizeVault({ vault, idle, kaminoAssets: kamino, shareSupply: shares, userShares }),
    shareSupply: shares.toString(),
    refreshed: false,
  };
}
