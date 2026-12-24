import { clientReadKey, coalesceClientRead } from './clientReads';

export async function loadKamino(address) {
  const key = clientReadKey(['kamino', address || 'public']);
  return coalesceClientRead(key, async () => {
    const query = address ? `?wallet=${encodeURIComponent(address)}` : '';
    const response = await fetch(`/api/kamino${query}`, {
      credentials: 'same-origin',
      signal: AbortSignal.timeout(15_000),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.ok) throw new Error('unavailable');
    return body;
  });
}
