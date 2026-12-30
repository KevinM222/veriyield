import { isSameOrigin } from '../solana-rpc/route';
import { simRpcUrls } from '../solana-upstream';
import { parseVaultPreview, simulateVaultAction } from './_lib/simulate.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' },
  });
}

export async function POST(request) {
  if (!isSameOrigin(request, { requireOrigin: true })) return json(403, { ok: false, error: 'unavailable' });
  let body;
  try {
    body = await request.json();
  } catch {
    return json(400, { ok: false, error: 'invalid request' });
  }
  const input = parseVaultPreview(body);
  if (!input.ok) return json(400, { ok: false, error: input.error });
  try {
    const result = await simulateVaultAction(input, simRpcUrls());
    if (!result.ok) return json(result.status || 503, { ok: false, error: result.error || 'unavailable' });
    return json(200, { ok: true, preview: result.preview });
  } catch {
    return json(503, { ok: false, error: 'unavailable' });
  }
}
