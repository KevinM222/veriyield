/**
 * Find the last block at or before a timestamp without reading pruned history.
 * The window is estimated from the observed block time, then widened if needed.
 */

const WINDOW_SECONDS = 2 * 86_400;

function isPruned(err) {
  const m = String(err?.shortMessage ?? err?.message ?? err ?? '').toLowerCase();
  return m.includes('pruned') || m.includes('missing trie') || m.includes('header not found') || m.includes('history unavailable') || m.includes('invalid parameters');
}

async function readBlock(client, blockNumber) {
  try {
    return await client.getBlock({ blockNumber });
  } catch (e) {
    if (isPruned(e)) return null;
    throw e;
  }
}

export async function blockAtOrBefore(client, timestamp, { windowSeconds = WINDOW_SECONDS } = {}) {
  const head = await client.getBlock({ blockTag: 'latest' });
  if (Number(head.timestamp) <= timestamp) return head;

  const sampleNumber = head.number > 100n ? head.number - 100n : 0n;
  const sample = sampleNumber === head.number ? head : await readBlock(client, sampleNumber);
  const observed = sample && head.number > sample.number
    ? Number(head.timestamp - sample.timestamp) / Number(head.number - sample.number)
    : 2;
  const blockSeconds = observed > 0 ? observed : 2;
  const needSeconds = Math.min(windowSeconds, Math.max(0, Number(head.timestamp) - Number(timestamp)) + 600);
  let span = BigInt(Math.ceil(needSeconds / blockSeconds) + 50);
  let lo = head.number > span ? head.number - span : 0n;
  let hi = head.number;
  let best = null;

  for (let i = 0; i < 12; i++) {
    const b = await readBlock(client, lo);
    if (!b) {
      lo = lo + (hi - lo) / 2n + 1n;
      if (lo > hi) return null;
      continue;
    }
    if (Number(b.timestamp) <= timestamp || lo === 0n) break;
    span *= 2n;
    const next = head.number > span ? head.number - span : 0n;
    if (next === lo) break;
    lo = next;
  }

  while (lo <= hi) {
    const mid = (lo + hi) / 2n;
    const b = await readBlock(client, mid);
    if (!b) {
      lo = mid + 1n;
      continue;
    }
    if (Number(b.timestamp) <= timestamp) {
      best = b;
      lo = mid + 1n;
    } else {
      if (mid === 0n) break;
      hi = mid - 1n;
    }
  }
  return best;
}
