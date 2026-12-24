// Keep a Kamino preview tied to the reserve, wallet, action, and amount that
// produced it. A later change must drop the old result, and a late response
// must not overwrite the current inputs.

export function previewScopeKey({ reserve, wallet } = {}) {
  return `${reserve || ''}:${wallet || ''}`;
}

export function previewRequestMatches(request, current) {
  if (!request || !current) return false;
  return request.reserve === current.reserve
    && request.wallet === current.wallet
    && request.action === current.action
    && request.amount === current.amount;
}

export function shouldApplyPreviewResult({ requestId, activeRequestId, request, current }) {
  return requestId === activeRequestId && previewRequestMatches(request, current);
}
