export const GUARDRAIL_STORAGE_KEY = 'veriyield.guardrails.v1';
export const GUARDRAIL_RISKS = ['Conservative', 'Balanced', 'Aggressive'];
export const DEFAULT_GUARDRAILS = { risk: 'Balanced', maxExposure: '30' };

export function guardrailExposureLabel(maxExposure) {
  return `max exposure ${maxExposure}%`;
}

/** Closed risk card. The profile is a browser-session setting, not a vault limit. */
export function guardrailCardExposure(maxExposure) {
  return `Max exposure ${maxExposure}% · Preview limit (browser only, not enforced on-chain)`;
}

export function guardrailSessionCopy(risk, maxExposure) {
  return `${risk}, ${guardrailExposureLabel(maxExposure)}. Saved for this browser session on this device.`;
}

export function parseGuardrails(value) {
  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const risk = String(parsed.risk || '');
  const maxExposure = String(parsed.maxExposure ?? '').trim();
  if (!GUARDRAIL_RISKS.includes(risk)) return null;
  if (!/^\d+(\.\d+)?$/.test(maxExposure)) return null;
  const numeric = Number(maxExposure);
  if (numeric < 0 || numeric > 100) return null;
  return { risk, maxExposure };
}

export function readGuardrails(storage) {
  if (!storage) return { ...DEFAULT_GUARDRAILS };
  try {
    return parseGuardrails(storage.getItem(GUARDRAIL_STORAGE_KEY)) || { ...DEFAULT_GUARDRAILS };
  } catch {
    return { ...DEFAULT_GUARDRAILS };
  }
}

export function writeGuardrails(storage, draft) {
  const parsed = parseGuardrails(draft);
  if (!parsed || !storage) return { ok: false };
  try {
    storage.setItem(GUARDRAIL_STORAGE_KEY, JSON.stringify(parsed));
  } catch {
    return { ok: false };
  }
  return { ok: true, ...parsed };
}
