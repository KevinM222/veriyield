import { CHAIN_STATUS_SCHEMA, chainStatusGet, jsonResponse, methodNotAllowed } from "./_lib/chains";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;
export const maxDuration = 20;

export async function GET(request) {
  try {
    return await chainStatusGet(request.url);
  } catch {
    return jsonResponse(503, { ok: false, schema: CHAIN_STATUS_SCHEMA, error: "unavailable" });
  }
}

const refuse = () => methodNotAllowed();
export const PUT = refuse;
export const POST = refuse;
export const PATCH = refuse;
export const DELETE = refuse;
