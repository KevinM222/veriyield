export async function previewKaminoAction({ wallet, action, reserve, amount, signal } = {}) {
  const timeout = AbortSignal.timeout(25_000);
  const response = await fetch('/api/kamino-simulate', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ wallet, action, reserve, amount }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.ok) {
    const error = typeof body?.error === 'string' ? body.error : 'unavailable';
    throw new Error(error);
  }
  return body.preview;
}
