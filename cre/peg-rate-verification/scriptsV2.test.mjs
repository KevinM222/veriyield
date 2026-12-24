// Tests for the v2 predeploy static gate (cre/scripts/lib/gatesV2.mjs). Plain .mjs, run by vitest.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { v2ConfigGate } from "../scripts/lib/gatesV2.mjs";
import { forbiddenCommandScan, secretScan } from "../scripts/lib/gates.mjs";

const load = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const cfg = load("./config.sepolia-v2.json");
const manifest = load("../../contracts/deployments/base-sepolia.v2.json");
const clone = (x) => JSON.parse(JSON.stringify(x));

describe("v2ConfigGate", () => {
  it("passes the committed config against the committed v2 deployments file", () => {
    const r = v2ConfigGate(cfg, manifest);
    expect(r.ok).toBe(true);
    expect(r.detail).toContain("18 addresses match contracts/deployments/base-sepolia.v2.redeploy.json (chain 84532)");
  });
  it("does not alarm when the redeploy candidate is missing or not broadcast", () => {
    expect(v2ConfigGate(cfg, null).ok).toBe(true);
    expect(v2ConfigGate(cfg, { ...manifest, broadcast: false }).detail).toContain("not a live broadcast");
  });
  it("catches every kind of drift: vault, hook feed, role holder, chain id, alerting, cron", () => {
    const a = clone(cfg);
    a.sepoliaV2.vault.vault = "0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2"; // the v1 vault
    expect(v2ConfigGate(a, manifest).detail).toContain("vault (config 0x1c324c");
    const b = clone(cfg);
    b.sepoliaV2.hook.sequencerFeed = "0x0000000000000000000000000000000000000001";
    expect(v2ConfigGate(b, manifest).detail).toContain("hook.sequencerFeed");
    const c = clone(cfg);
    c.sepoliaV2.holders.owner = "0x0000000000000000000000000000000000000002";
    expect(v2ConfigGate(c, manifest).detail).toContain("owner");
    expect(v2ConfigGate(cfg, { ...manifest, chainId: 8453 }).detail).toContain("chainId 8453");
    const d = clone(cfg);
    d.alerting = { enabled: true, relayUrl: "https://relay.example.org/x", minSeverity: "critical", dedupeWindowSeconds: 3600 };
    expect(v2ConfigGate(d, manifest).detail).toContain("alerting is on");
    const e = clone(cfg);
    e.cronSchedule = "*/15 * * * *";
    expect(v2ConfigGate(e, manifest).detail).toContain("six fields");
    expect(v2ConfigGate({ cronSchedule: "0 */15 * * * *", alerting: cfg.alerting }, manifest).ok).toBe(false);
  });
  it("is case-insensitive about addresses", () => {
    const a = clone(cfg);
    a.sepoliaV2.vault.vault = a.sepoliaV2.vault.vault.toUpperCase().replace("0X", "0x");
    expect(v2ConfigGate(a, manifest).ok).toBe(true);
  });
});

describe("the v2 files pass the repo's static scans", () => {
  const files = {
    "cre/peg-rate-verification/config.sepolia-v2.json": readFileSync(new URL("./config.sepolia-v2.json", import.meta.url), "utf8"),
    "cre/peg-rate-verification/v2.ts": readFileSync(new URL("./v2.ts", import.meta.url), "utf8"),
    "cre/peg-rate-verification/v2.test.ts": readFileSync(new URL("./v2.test.ts", import.meta.url), "utf8"),
    "cre/peg-rate-verification/fixtures.v2.ts": readFileSync(new URL("./fixtures.v2.ts", import.meta.url), "utf8"),
    "cre/peg-rate-verification/workflow.yaml": readFileSync(new URL("./workflow.yaml", import.meta.url), "utf8"),
  };
  it("no key-shaped 64-hex value, token or webhook (secrets scan) and no deploy command", () => {
    expect(secretScan(files).ok).toBe(true);
    expect(forbiddenCommandScan(files).ok).toBe(true);
  });
});
