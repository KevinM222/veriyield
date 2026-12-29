/**
 * Paginated eth_getLogs with retry. A failed chunk is an error, never an empty list.
 */
import { parseAbiItem } from 'viem';

export const TRANSFER_EVENT = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');

export async function getLogsChunked(client, query, { chunk = 9_000n, retries = 3 } = {}) {
  const fromBlock = BigInt(query.fromBlock);
  const toBlock = BigInt(query.toBlock);
  const out = [];
  let step = BigInt(chunk);
  for (let start = fromBlock; start <= toBlock; ) {
    let end = start + step - 1n > toBlock ? toBlock : start + step - 1n;
    let lastErr = null;
    let logs = null;
    for (let attempt = 0; attempt < retries; attempt++) {
      try {
        logs = await client.getLogs({ ...query, fromBlock: start, toBlock: end });
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        if (step > 500n) {
          step = step / 2n;
          end = start + step - 1n > toBlock ? toBlock : start + step - 1n;
        }
        await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
      }
    }
    if (lastErr) {
      const err = new Error('log read failed for blocks ' + start + '-' + end + ': ' + (lastErr.shortMessage || lastErr.message || lastErr));
      err.cause = lastErr;
      throw err;
    }
    out.push(...logs);
    start = end + 1n;
  }
  return out;
}

/** Asset transfers between the vault and a strategy. Debt reports do not move tokens. */
export async function vaultStrategyTransfers(client, { asset, vault, strategy, fromBlock, toBlock }) {
  const [inbound, outbound] = await Promise.all([
    getLogsChunked(client, {
      address: asset,
      event: TRANSFER_EVENT,
      args: { from: vault, to: strategy },
      fromBlock,
      toBlock,
    }),
    getLogsChunked(client, {
      address: asset,
      event: TRANSFER_EVENT,
      args: { from: strategy, to: vault },
      fromBlock,
      toBlock,
    }),
  ]);
  const flows = [
    ...inbound.map((log) => ({ direction: 'in', amount: log.args.value, blockNumber: log.blockNumber, txHash: log.transactionHash })),
    ...outbound.map((log) => ({ direction: 'out', amount: log.args.value, blockNumber: log.blockNumber, txHash: log.transactionHash })),
  ];
  flows.sort((a, b) => (a.blockNumber < b.blockNumber ? -1 : a.blockNumber > b.blockNumber ? 1 : 0));
  return flows;
}
