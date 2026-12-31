/**
 * Sum gas for every Agent 4 trade and flatten since a start block.
 * A missing receipt is a failure, never a zero.
 */
import { parseAbi } from 'viem';

const TRADE_EVENT = parseAbi(['event TradeExecuted(bytes32 indexed intentId, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 oracleOut)'])[0];
const FLAT_EVENT = parseAbi(['event PositionFlattened(bytes32 indexed intentId, address indexed tokenIn, uint256 amountIn, uint256 usdcOut)'])[0];

export async function gasSince(client, cfg, fromBlock, toBlock) {
  try {
    const { getLogsChunked } = await import('./logs.js');
    const tradeLogs = await getLogsChunked(client, {
      address: cfg.tradingStrategy,
      fromBlock,
      toBlock,
      event: TRADE_EVENT,
    });
    const flatLogs = await getLogsChunked(client, {
      address: cfg.tradingStrategy,
      fromBlock,
      toBlock,
      event: FLAT_EVENT,
    });
    let gasWei = 0n;
    for (const log of [...tradeLogs, ...flatLogs]) {
      const receipt = await client.getTransactionReceipt({ hash: log.transactionHash }).catch(() => null);
      if (!receipt) return { ok: false, gasWei: 0n, error: 'receipt missing for ' + log.transactionHash };
      gasWei += receipt.gasUsed * (receipt.effectiveGasPrice ?? 0n);
    }
    return { ok: true, gasWei, error: null };
  } catch (e) {
    return { ok: false, gasWei: 0n, error: e instanceof Error ? e.message.split('\n')[0] : String(e) };
  }
}
