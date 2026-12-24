import { parseDasAssetList } from '../../../solana/_lib/dasMeta';
import { dasRpcUrl } from '../../solana-rpc/_lib/selector';
import { createReadCache, readCacheKey } from '../../solana-rpc/_lib/readCache';

const MAX_RESPONSE_BYTES = 512 * 1024;
const DAS_LIMIT = 100;
const CALL_TIMEOUT_MS = 8_000;

function dasCache() {
  const root = globalThis;
  if (!root.__veriyieldSolanaDasCache) {
    root.__veriyieldSolanaDasCache = createReadCache({ ttlMs: 20_000, maxEntries: 128 });
  }
  return root.__veriyieldSolanaDasCache;
}

export function resetDasCache() {
  dasCache().reset();
}

async function readLimited(stream, maxBytes) {
  if (!stream) return '';
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const buffer = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(buffer);
}

function degraded() {
  return { ok: true, source: 'token-accounts', assets: [] };
}

export async function loadDasAssets(owner) {
  const url = dasRpcUrl();
  if (!url) return degraded();
  const key = readCacheKey('getAssetsByOwner', [owner]);
  const cached = await dasCache().coalesce(key, async () => {
    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'getAssetsByOwner',
          params: {
            ownerAddress: owner,
            page: 1,
            limit: DAS_LIMIT,
            displayOptions: {
              showFungible: true,
              showNativeBalance: false,
            },
          },
        }),
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
    } catch {
      return null;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const text = await readLimited(response.body, MAX_RESPONSE_BYTES);
    if (text == null) return null;
    let host = '';
    try {
      host = new URL(url).host.toLowerCase();
    } catch {
      host = '';
    }
    if (host && text.toLowerCase().includes(host)) return null;
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== 'object' || parsed.error) return null;
    const assets = [...parseDasAssetList(parsed.result ?? parsed).values()].map((asset) => ({
      mint: asset.mint,
      symbol: asset.symbol,
      name: asset.name,
      image: asset.image,
      decimals: asset.decimals,
    }));
    return { ok: true, source: 'das', assets };
  });
  if (!cached) return degraded();
  return cached;
}
