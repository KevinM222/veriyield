import { POLICY_SCHEMA } from '../../../cre/peg-rate-verification/agentActivity';
import { jsonResponse, methodNotAllowed } from '../agent-activity/_lib/http';
import { policyGet } from './_lib/handlers';

// Public, read-only snapshot of the agent runner's reviewed config. No PUT in M1.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request) {
  try {
    return policyGet(request.url);
  } catch {
    return jsonResponse(503, { ok: false, schema: POLICY_SCHEMA, error: 'unavailable' });
  }
}

const refuse = () => methodNotAllowed(POLICY_SCHEMA);
export const PUT = refuse;
export const POST = refuse;
export const PATCH = refuse;
export const DELETE = refuse;
