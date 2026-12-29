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

export async function readFeed(client, address) {
  const [round, decimals, description] = await Promise.all([
    client.readContract({ address, abi: [{ type: 'function', name: 'latestRoundData', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint80' }, { type: 'int256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint80' }] }], functionName: 'latestRoundData' }),
    client.readContract({ address, abi: [{ type: 'function', name: 'decimals', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] }], functionName: 'decimals' }),
    client.readContract({ address, abi: [{ type: 'function', name: 'description', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] }], functionName: 'description' }).catch(() => null),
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

export async function readConfigs(client, guard, strategy) {
  try {
    const r = await client.readContract({
      address: guard,
      abi: [{ type: 'function', name: 'configs', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'bool' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }] }],
      functionName: 'configs',
      args: [strategy],
    });
    return { approved: r[0], capAbs: r[1], capBps: r[2], maxLossBps: r[3] };
  } catch {
    const r = await client.readContract({
      address: guard,
      abi: [{ type: 'function', name: 'configs', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'bool' }, { type: 'uint256' }, { type: 'uint256' }] }],
      functionName: 'configs',
      args: [strategy],
    });
    return { approved: r[0], capAbs: r[1], capBps: r[2], maxLossBps: null };
  }
}
