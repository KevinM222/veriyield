import { activityGet } from './_lib/handlers';
import { jsonResponse, methodNotAllowed } from './_lib/http';
import { ACTIVITY_SCHEMA } from '../../../cre/peg-rate-verification/agentActivity';

// Public, read-only, no secrets. Current agent decisions computed at read time (not a persisted audit history).
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Never cache upstream JSON-RPC POSTs in the Next.js Data Cache and never treat this route as static (see chainlink-status).
export const fetchCache = 'force-no-store';
export const revalidate = 0;
export const maxDuration = 30;

export async function GET(request) {
  try {
    return await activityGet(request.url);
  } catch {
    return jsonResponse(503, { ok: false, schema: ACTIVITY_SCHEMA, error: 'unavailable' });
  }
}

const refuse = () => methodNotAllowed(ACTIVITY_SCHEMA);
export const PUT = refuse;
export const POST = refuse;
export const PATCH = refuse;
export const DELETE = refuse;
