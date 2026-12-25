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

export async function loadKaminoPositions(address) {
  const key = clientReadKey(['kamino-positions', address || '']);
  return coalesceClientRead(key, async () => {
    const response = await fetch(`/api/kamino-positions?wallet=${encodeURIComponent(address)}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(20_000),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.ok) throw new Error(body?.error === 'busy, try again' ? 'busy, try again' : 'unavailable');
    return body;
  });
}
