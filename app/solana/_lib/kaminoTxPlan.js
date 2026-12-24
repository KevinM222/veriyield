export async function previewKaminoAction({ wallet, action, reserve, amount }) {
  const response = await fetch('/api/kamino-simulate', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ wallet, action, reserve, amount }),
    signal: AbortSignal.timeout(25_000),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.ok) {
    const error = typeof body?.error === 'string' ? body.error : 'unavailable';
    throw new Error(error);
  }
  return body.preview;
}
