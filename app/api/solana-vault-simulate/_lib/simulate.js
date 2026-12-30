import { findAssociatedTokenPda, getCreateAssociatedTokenIdempotentInstruction } from '@solana-program/token';
import { address } from '@solana/kit';
import { createNoopSigner } from '@solana/signers';
import { prepareKaminoPreview } from '../../kamino-simulate/_lib/simulate.js';
import { deriveVaultPdas } from '../../../solana/_lib/vaultAccounts.js';
import { buildVaultInstruction, vaultUserAccounts } from '../../../solana/_lib/vaultIx.js';
import {
  applySlippageDown,
  applySlippageUp,
  convertToAssets,
  convertToShares,
  convertToSharesUp,
} from '../../../solana/_lib/vaultMath.js';
import { USDC_MINT, USDC_RESERVE, vaultDeployment } from '../../../solana/_lib/vaultConfig.js';
import { readVaultView } from '../../solana-vault/_lib/read.js';
import { buildVersionedMessage, compileVersionedMessage, simulationResourceLimits } from '../../../solana/_lib/txMessage.js';

const ACTIONS = new Set(['deposit', 'withdraw', 'redeem']);

export function parseVaultPreview(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'invalid request' };
  const wallet = typeof body.wallet === 'string' ? body.wallet.trim() : '';
  const action = typeof body.action === 'string' ? body.action.trim() : '';
  const amount = typeof body.amount === 'string' ? body.amount.trim() : '';
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) return { ok: false, error: 'invalid address' };
  if (!ACTIONS.has(action)) return { ok: false, error: 'invalid action' };
  const decimals = action === 'redeem' ? 9 : 6;
  const amountPattern = decimals === 9
    ? /^(?:0|[1-9]\d*)(?:\.\d{1,9})?$/
    : /^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/;
  if (!amountPattern.test(amount) || amount === '0') return { ok: false, error: 'invalid amount' };
  const [whole, frac = ''] = amount.split('.');
  const raw = BigInt(whole + frac.padEnd(decimals, '0'));
  if (raw <= 0n || raw > 2n ** 64n - 1n) return { ok: false, error: 'invalid amount' };
  return { ok: true, wallet, action, amount, raw };
}

export function depositShareAtaInstruction({ wallet, shareMint, shareAta }) {
  return getCreateAssociatedTokenIdempotentInstruction({
    payer: createNoopSigner(address(wallet)),
    ata: address(shareAta),
    owner: address(wallet),
    mint: address(shareMint),
  });
}

export async function simulateVaultAction(input, urls) {
  const deployment = vaultDeployment();
  if (!deployment.deployed) return { ok: false, status: 409, error: 'not deployed yet' };
  const view = await readVaultView(input.wallet);
  if (!view.deployed) return { ok: false, status: 409, error: 'not deployed yet' };

  const totalAssets = BigInt(view.totalAssets);
  const shareSupply = BigInt(view.shareSupply);
  const userShares = BigInt(view.userShares || '0');
  let expected = 0n;
  let bound = 0n;
  let blocked = '';
  if (input.action === 'deposit') {
    if (view.paused) blocked = 'Vault is paused';
    else if (shareSupply === 1000n && input.raw < 1_000_000n) blocked = 'First deposit is below the minimum';
    else if (totalAssets + input.raw > BigInt(view.depositCap)) blocked = 'Deposit would exceed the cap';
    // Inception prices against zero assets so a donation cannot mint zero shares.
    const pricedAssets = shareSupply === 1000n ? 0n : totalAssets;
    expected = convertToShares(input.raw, pricedAssets, shareSupply);
    bound = applySlippageDown(expected);
  } else if (input.action === 'withdraw') {
    expected = convertToSharesUp(input.raw, totalAssets, shareSupply);
    bound = applySlippageUp(expected);
    if (expected > userShares) blocked = 'Not enough shares';
  } else {
    expected = convertToAssets(input.raw, totalAssets, shareSupply);
    bound = applySlippageDown(expected);
    if (input.raw > userShares) blocked = 'Not enough shares';
  }

  const preview = {
    action: input.action,
    amount: input.amount,
    expected: expected.toString(),
    bound: bound.toString(),
    paused: view.paused,
    depositCap: view.depositCap,
    capUsed: view.capUsed,
    blocked,
    signing: false,
  };
  if (blocked) return { ok: true, preview: { ...preview, success: false, error: blocked } };

  const prepared = await prepareKaminoPreview({
    wallet: input.wallet,
    action: 'deposit',
    reserve: USDC_RESERVE,
    amount: '1',
  }, urls);
  if (!prepared.ok) return prepared;
  const refreshIndex = prepared.labels.indexOf('refreshScopePrices');
  if (refreshIndex < 0) return { ok: false, status: 503, error: 'unavailable' };

  const pdas = await deriveVaultPdas(deployment.programId);
  const [userUsdc] = await findAssociatedTokenPda({
    owner: address(input.wallet),
    mint: address(USDC_MINT),
    tokenProgram: address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'),
  });
  const [userSharesAta] = await findAssociatedTokenPda({
    owner: address(input.wallet),
    mint: address(pdas.shareMint),
    tokenProgram: address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'),
  });
  const ix = buildVaultInstruction({
    programId: deployment.programId,
    name: input.action,
    accounts: vaultUserAccounts({
      user: input.wallet,
      vault: pdas.vault,
      authority: pdas.authority,
      shareMint: pdas.shareMint,
      vaultUsdc: pdas.vaultUsdc,
      vaultCtoken: pdas.vaultCtoken,
      userUsdc,
      userShares: userSharesAta,
    }),
    amount: input.raw,
    bound,
  });

  const rpcUrl = urls[0];
  const blockhashResponse = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLatestBlockhash', params: [{ commitment: 'confirmed' }] }),
  });
  const blockhashBody = await blockhashResponse.json();
  const lifetime = blockhashBody?.result?.value;
  if (!lifetime?.blockhash) return { ok: false, status: 503, error: 'unavailable' };

  const instructions = [prepared.instructions[refreshIndex]];
  if (input.action === 'deposit') {
    instructions.push(depositShareAtaInstruction({
      wallet: input.wallet,
      shareMint: pdas.shareMint,
      shareAta: userSharesAta,
    }));
  }
  instructions.push(ix);
  const message = buildVersionedMessage({
    version: 0,
    feePayer: input.wallet,
    instructions,
    lifetime: { blockhash: lifetime.blockhash, lastValidBlockHeight: lifetime.lastValidBlockHeight },
    ...simulationResourceLimits(0),
  });
  const compiled = compileVersionedMessage(message);
  const simResponse = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'simulateTransaction',
      params: [compiled.wire, { encoding: 'base64', sigVerify: false, commitment: 'confirmed' }],
    }),
  });
  const simBody = await simResponse.json();
  const value = simBody?.result?.value;
  return {
    ok: true,
    preview: {
      ...preview,
      success: Boolean(value) && value.err == null,
      error: value?.err ? 'Simulation failed' : (value ? '' : 'Simulation failed'),
      unitsConsumed: value?.unitsConsumed ?? null,
    },
  };
}
