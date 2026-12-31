import { createPublicClient, createWalletClient, http, fallback } from 'viem';
import { base, baseSepolia } from 'viem/chains';

export function publicClientFor(urls, chain = baseSepolia) {
  const list = (urls ?? []).map((u) => http(u, { timeout: 12_000 }));
  return createPublicClient({ chain, transport: list.length > 1 ? fallback(list) : list[0] });
}

export function walletClientFor(account, urls, chain = baseSepolia) {
  const list = (urls ?? []).map((u) => http(u, { timeout: 12_000 }));
  return createWalletClient({ account, chain, transport: list.length > 1 ? fallback(list) : list[0] });
}

export function chainForId(id) {
  if (id === 8453) return base;
  if (id === 84532) return baseSepolia;
  throw new Error('unsupported chain ' + id);
}

export async function readFeed(client, address, blockNumber) {
  const at = blockNumber == null ? {} : { blockNumber };
  const [round, decimals, description] = await Promise.all([
    client.readContract({ address, abi: [{ type: 'function', name: 'latestRoundData', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint80' }, { type: 'int256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint80' }] }], functionName: 'latestRoundData', ...at }),
    client.readContract({ address, abi: [{ type: 'function', name: 'decimals', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] }], functionName: 'decimals', ...at }),
    client.readContract({ address, abi: [{ type: 'function', name: 'description', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] }], functionName: 'description', ...at }).catch(() => null),
  ]);
  return {
    roundId: round[0],
    answer: round[1],
    startedAt: round[2],
    updatedAt: round[3],
    answeredInRound: round[4],
    decimals: Number(decimals),
    description,
    address,
  };
}

export async function readConfigs(client, guard, strategy, blockNumber) {
  const at = blockNumber == null ? {} : { blockNumber };
  try {
    const r = await client.readContract({
      address: guard,
      abi: [{ type: 'function', name: 'configs', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'bool' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }] }],
      functionName: 'configs',
      args: [strategy],
      ...at,
    });
    return { approved: r[0], capAbs: r[1], capBps: r[2], maxLossBps: r[3] };
  } catch {
    const r = await client.readContract({
      address: guard,
      abi: [{ type: 'function', name: 'configs', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'bool' }, { type: 'uint256' }, { type: 'uint256' }] }],
      functionName: 'configs',
      args: [strategy],
      ...at,
    });
    return { approved: r[0], capAbs: r[1], capBps: r[2], maxLossBps: null };
  }
}

/** Empty revert or missing selector: the function is not on this legacy build. */
export function isLegacyMissingFunction(err) {
  const m = String(err?.shortMessage ?? err?.message ?? err ?? '').toLowerCase();
  if (!m) return false;
  if (m.includes('returned no data') || m.includes('missing revert data')) return true;
  if (m.includes('function selector was not recognized') || m.includes('unrecognized function')) return true;
  if (m.includes('execution reverted: 0x') || /execution reverted:?\s*$/.test(m.trim())) return true;
  // A named revert reason is a real error and stays fail-closed.
  if (m.includes('reverted with the following reason') || m.includes('execution reverted:')) return false;
  return m.includes('execution reverted') || m.includes('reverted');
}
