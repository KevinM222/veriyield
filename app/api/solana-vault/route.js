import { isSameOrigin } from '../solana-rpc/route';
import { readVaultView } from './_lib/read.js';
import { vaultDeployment } from '../../solana/_lib/vaultConfig.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' },
  });
}

export async function GET(request) {
  if (!isSameOrigin(request)) return json(403, { ok: false, error: 'unavailable' });
  if (!vaultDeployment().deployed) return json(200, { ok: true, deployed: false });
  const wallet = new URL(request.url).searchParams.get('wallet') || '';
  try {
    const view = await readVaultView(wallet || null);
    return json(200, { ok: true, ...view });
  } catch {
    return json(503, { ok: false, error: 'unavailable' });
  }
}
