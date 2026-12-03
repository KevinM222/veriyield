import { describe, expect, it } from "vitest";
import { keccak256, stringToHex } from "viem";
import { ackFromStatus, ALERT_SCHEMA, dedupeKey, planAlert } from "./alerting";
import { alertingSchema, configSchema } from "./config";
import sepoliaJson from "./config.sepolia.json";
import simulationJson from "./config.simulation.json";

const NOW = 1_764_800_123;
const on = { enabled: true, relayUrl: "https://alerts.example.org/cre", minSeverity: "warning" as const, dedupeWindowSeconds: 3600 };
const crit = { ok: false, severity: "critical" as const, summary: "FAIL: 7/9 checks passed", failedChecks: ["vault-backing", "vault-strategy-wiring"], alert: "CRITICAL vault-backing: short" };
const warn = { ...crit, severity: "warning" as const, failedChecks: ["base:eth-usd:freshness"], alert: "WARNING stale" };
const pass = { ok: true, severity: "ok" as const, summary: "PASS: 9/9 checks passed", failedChecks: [], alert: null };

describe("planAlert", () => {
  it("never sends when alerting is missing, disabled, or has no URL", () => {
    expect(planAlert(undefined, "monitor", crit, NOW)).toMatchObject({ send: false, status: "disabled" });
    expect(planAlert({ ...on, enabled: false }, "monitor", crit, NOW)).toMatchObject({ send: false, status: "disabled" });
    expect(planAlert({ ...on, relayUrl: "" }, "monitor", crit, NOW)).toMatchObject({ send: false, status: "disabled" });
  });
  it("does not send for a passing report", () => {
    expect(planAlert(on, "monitor", pass, NOW)).toMatchObject({ send: false, status: "not-needed" });
  });
  it("respects minSeverity", () => {
    expect(planAlert({ ...on, minSeverity: "critical" }, "monitor", warn, NOW)).toMatchObject({ send: false, status: "below-threshold" });
    expect(planAlert({ ...on, minSeverity: "critical" }, "monitor", crit, NOW).send).toBe(true);
    expect(planAlert(on, "monitor", warn, NOW).send).toBe(true);
  });
  it("builds a POST with JSON body, idempotency key and no caching", () => {
    const p = planAlert(on, "sepolia", crit, NOW);
    if (!p.send) throw new Error("expected send");
    expect(p.request).toMatchObject({ url: on.relayUrl, method: "POST", cacheSettings: { store: false } });
    expect(p.request.headers["Content-Type"]).toBe("application/json");
    expect(p.request.headers["Idempotency-Key"]).toBe(p.payload.dedupeKey);
    const body = JSON.parse(p.request.bodyText);
    expect(body).toEqual({
      schema: ALERT_SCHEMA,
      profile: "sepolia",
      severity: "critical",
      summary: crit.summary,
      failedChecks: crit.failedChecks,
      alert: crit.alert,
      windowStart: 1_764_799_200,
      dedupeKey: p.payload.dedupeKey,
    });
  });
  it("dedupe key is stable within a window, order-insensitive, and changes with the failure set or window", () => {
    const k = dedupeKey("monitor", "critical", ["b", "a"], 3600);
    expect(k).toBe(dedupeKey("monitor", "critical", ["a", "b"], 3600));
    expect(k).toBe(keccak256(stringToHex(`${ALERT_SCHEMA}|monitor|critical|a,b|3600`)));
    expect(k).not.toBe(dedupeKey("monitor", "critical", ["a"], 3600));
    expect(k).not.toBe(dedupeKey("monitor", "warning", ["a", "b"], 3600));
    expect(k).not.toBe(dedupeKey("monitor", "critical", ["a", "b"], 7200));
    const a = planAlert(on, "monitor", crit, NOW);
    const b = planAlert(on, "monitor", crit, NOW + 60);
    const c = planAlert(on, "monitor", crit, NOW + 3600);
    if (!a.send || !b.send || !c.send) throw new Error("expected send");
    expect(a.payload.dedupeKey).toBe(b.payload.dedupeKey);
    expect(a.payload.dedupeKey).not.toBe(c.payload.dedupeKey);
  });
});

describe("ackFromStatus", () => {
  it("normalizes 2xx to accepted so all nodes agree", () => {
    expect(ackFromStatus(200)).toBe("accepted");
    expect(ackFromStatus(202)).toBe("accepted");
    expect(ackFromStatus(409)).toBe("rejected:409");
    expect(ackFromStatus(500)).toBe("rejected:500");
  });
});

describe("alerting config", () => {
  it("is present and OFF in every committed config", () => {
    for (const j of [simulationJson, sepoliaJson]) {
      const a = configSchema.parse(JSON.parse(JSON.stringify(j))).alerting!;
      expect(a.enabled).toBe(false);
      expect(a.relayUrl).toBe("");
    }
  });
  it("accepts https and loopback http only, and requires a URL when enabled", () => {
    const ok = (relayUrl: string, enabled = true) => alertingSchema.safeParse({ ...on, enabled, relayUrl }).success;
    expect(ok("https://relay.example.org/hook")).toBe(true);
    expect(ok("http://127.0.0.1:8787/alert")).toBe(true);
    expect(ok("http://localhost:8787")).toBe(true);
    expect(ok("http://relay.example.org/hook")).toBe(false);
    expect(ok("ftp://x")).toBe(false);
    expect(ok("https://")).toBe(false);
    expect(ok("", true)).toBe(false);
    expect(ok("", false)).toBe(true);
    expect(alertingSchema.safeParse({ ...on, dedupeWindowSeconds: 10 }).success).toBe(false);
  });
});

describe("cron schedule", () => {
  it("both profiles run every 15 minutes on a six-field cron", () => {
    for (const j of [simulationJson, sepoliaJson]) expect(configSchema.parse(JSON.parse(JSON.stringify(j))).cronSchedule).toBe("0 */15 * * * *");
  });
  it("rejects five-field (seconds-less) cron strings", () => {
    const sim = JSON.parse(JSON.stringify(simulationJson));
    expect(configSchema.safeParse({ ...sim, cronSchedule: "*/15 * * * *" }).success).toBe(false);
  });
});
