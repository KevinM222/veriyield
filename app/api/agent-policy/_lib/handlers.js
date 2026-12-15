// GET /api/agent-policy: a read-only snapshot of the agent runner's reviewed config as veriyield.agent-policy/v1.
// Labeled "Enforced by agent runner". There is no PUT in M1 (no durable storage on Vercel, so a write could not persist).
// The x402 spend gate is off until the Agent Firm integration (1.17): its spend and usage fields are null. No RPC, no secret.
import { POLICY_SCHEMA, buildPolicySnapshot } from '../../../../cre/peg-rate-verification/agentActivity';
import { v2Config } from '../../agent-activity/_lib/handlers';
import { jsonResponse } from '../../agent-activity/_lib/http';

export function policyGet(url, { now = Date.now, cfg = v2Config() } = {}) {
  if ([...new URL(url).searchParams.keys()].length > 0) {
    return jsonResponse(400, { ok: false, schema: POLICY_SCHEMA, error: 'bad_request', message: 'this endpoint takes no parameters' });
  }
  return jsonResponse(200, buildPolicySnapshot(cfg, now()));
}
