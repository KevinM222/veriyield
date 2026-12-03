/**
 * Alert delivery planning (pure). Decides whether a report should be sent to the alert relay and
 * builds the exact POST request. main.ts performs the send through the CRE HTTP capability only
 * when this returns `send: true`, which requires `alerting.enabled: true` and a relayUrl in config.
 * Every committed config has alerting disabled, so simulations never call out.
 */
import { keccak256, stringToHex } from "viem";
import type { AlertingConfig } from "./config";
import type { Rollup } from "./report";

export const ALERT_SCHEMA = "veriyield.cre.alert/v1";

export type AlertPayload = {
  schema: typeof ALERT_SCHEMA;
  /** "monitor" (mainnet) or "sepolia". */
  profile: string;
  severity: "warning" | "critical";
  summary: string;
  failedChecks: string[];
  alert: string;
  /** Start of the dedupe window (unix seconds). */
  windowStart: number;
  /** Same profile + severity + failed set + window => same key. The relay drops repeats. */
  dedupeKey: `0x${string}`;
};

export type AlertRequest = {
  url: string;
  method: "POST";
  headers: Record<string, string>;
  /** JSON body as a UTF-8 string; main.ts base64-encodes it for the HTTP capability. */
  bodyText: string;
  /** Alerts are not idempotent from the node's view: never cache. */
  cacheSettings: { store: false };
};

export type AlertPlan =
  | { send: false; status: "disabled" | "not-needed" | "below-threshold"; reason: string }
  | { send: true; status: "pending"; payload: AlertPayload; request: AlertRequest };

const rank = { ok: 0, warning: 1, critical: 2 } as const;

export function dedupeKey(profile: string, severity: string, failedChecks: string[], windowStart: number): `0x${string}` {
  const canonical = [ALERT_SCHEMA, profile, severity, [...failedChecks].sort().join(","), String(windowStart)].join("|");
  return keccak256(stringToHex(canonical));
}

export function planAlert(
  cfg: AlertingConfig | undefined,
  profile: string,
  report: Pick<Rollup, "ok" | "severity" | "summary" | "failedChecks" | "alert">,
  nowSeconds: number,
): AlertPlan {
  if (!cfg || !cfg.enabled || cfg.relayUrl === "") {
    return { send: false, status: "disabled", reason: "alerting is disabled in config" };
  }
  if (report.ok || report.severity === "ok" || report.alert == null) {
    return { send: false, status: "not-needed", reason: "all checks passed" };
  }
  if (rank[report.severity] < rank[cfg.minSeverity]) {
    return { send: false, status: "below-threshold", reason: `severity ${report.severity} is below minSeverity ${cfg.minSeverity}` };
  }
  const windowStart = Math.floor(nowSeconds / cfg.dedupeWindowSeconds) * cfg.dedupeWindowSeconds;
  const payload: AlertPayload = {
    schema: ALERT_SCHEMA,
    profile,
    severity: report.severity,
    summary: report.summary,
    failedChecks: [...report.failedChecks],
    alert: report.alert,
    windowStart,
    dedupeKey: dedupeKey(profile, report.severity, report.failedChecks, windowStart),
  };
  return {
    send: true,
    status: "pending",
    payload,
    request: {
      url: cfg.relayUrl,
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": payload.dedupeKey },
      bodyText: JSON.stringify(payload),
      cacheSettings: { store: false },
    },
  };
}

/** Normalize a relay response to a small stable value so every node agrees (identical consensus). */
export function ackFromStatus(statusCode: number): "accepted" | `rejected:${number}` {
  return statusCode >= 200 && statusCode < 300 ? "accepted" : `rejected:${statusCode}`;
}

export type AlertDelivery = { status: "disabled" | "not-needed" | "below-threshold" | "sent" | "failed"; detail: string };
