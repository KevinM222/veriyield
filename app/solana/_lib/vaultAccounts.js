import { address, getProgramDerivedAddress } from '@solana/kit';
import { USDC_MINT } from './vaultConfig.js';
import { ctokensToLiquidity, convertToAssets } from './vaultMath.js';

const encoder = new TextEncoder();

async function pda(programId, seeds) {
  const [value] = await getProgramDerivedAddress({
    programAddress: address(programId),
    seeds,
  });
  return value;
}

export async function deriveVaultPdas(programId) {
  const mintRaw = await addressBytes(address(USDC_MINT));
  return {
    vault: await pda(programId, [encoder.encode('vault'), mintRaw]),
    authority: await pda(programId, [encoder.encode('authority'), mintRaw]),
    shareMint: await pda(programId, [encoder.encode('share-mint'), mintRaw]),
    vaultUsdc: await pda(programId, [encoder.encode('vault-usdc'), mintRaw]),
    vaultCtoken: await pda(programId, [encoder.encode('vault-ctoken'), mintRaw]),
  };
}

async function addressBytes(value) {
  const { getAddressEncoder } = await import('@solana/kit');
  return new Uint8Array(getAddressEncoder().encode(address(value)));
}

function u64(data, offset) {
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(offset, true);
}

const VAULT_DISCRIMINATOR = Uint8Array.from([211, 8, 232, 43, 2, 152, 117, 119]);

export function decodeVault(data) {
  if (!(data instanceof Uint8Array) || data.length < 8 + 32 * 6 + 8 + 1) {
    throw new Error('vault account is too small');
  }
  if (!VAULT_DISCRIMINATOR.every((byte, index) => data[index] === byte)) {
    throw new Error('vault discriminator mismatch');
  }
  let offset = 8;
  const pubkey = () => {
    const slice = data.slice(offset, offset + 32);
    offset += 32;
    return slice;
  };
  pubkey();
  pubkey();
  const usdcMint = pubkey();
  const shareMint = pubkey();
  pubkey();
  pubkey();
  const depositCap = u64(data, offset);
  offset += 8;
  const paused = data[offset] === 1;
  return { usdcMint, shareMint, depositCap, paused };
}

export function tokenAmount(data) {
  if (!(data instanceof Uint8Array) || data.length < 72) return 0n;
  return u64(data, 64);
}

export function mintSupply(data) {
  if (!(data instanceof Uint8Array) || data.length < 44) return 0n;
  return u64(data, 36);
}

export function summarizeVault({ vault, idle, kaminoAssets, shareSupply, userShares }) {
  const totalAssets = idle + kaminoAssets;
  const sharePrice = Number(convertToAssets(1_000_000_000n, totalAssets, shareSupply)) / 1_000_000;
  return {
    totalAssets: totalAssets.toString(),
    idle: idle.toString(),
    kamino: kaminoAssets.toString(),
    sharePrice,
    depositCap: vault.depositCap.toString(),
    capUsed: totalAssets.toString(),
    paused: vault.paused,
    userShares: userShares == null ? null : userShares.toString(),
    userValue: userShares == null ? null : convertToAssets(userShares, totalAssets, shareSupply).toString(),
  };
}

export { ctokensToLiquidity };
