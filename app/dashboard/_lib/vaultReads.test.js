import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  bindRefetchOnWindowFocus,
  notifyVaultReads,
  subscribeVaultReads,
} from "./vaultReads";

describe("vault allowance refresh", () => {
  it("refetches when the window fires focus, not when it blurs", () => {
    const target = new EventTarget();
    const calls = [];
    const stop = bindRefetchOnWindowFocus(target, () => {
      calls.push("focus");
    });
    target.dispatchEvent(new Event("blur"));
    target.dispatchEvent(new Event("visibilitychange"));
    expect(calls).toEqual([]);
    target.dispatchEvent(new Event("focus"));
    expect(calls).toEqual(["focus"]);
    stop();
    target.dispatchEvent(new Event("focus"));
    expect(calls).toEqual(["focus"]);
  });

  it("tells the checklist to reread allowance after the panel refreshes", () => {
    const calls = [];
    const stop = subscribeVaultReads(() => calls.push("checklist"));
    notifyVaultReads();
    expect(calls).toEqual(["checklist"]);
    stop();
    notifyVaultReads();
    expect(calls).toEqual(["checklist"]);
  });

  it("refreshes vault balances that are not the panel's own query", () => {
    const hooks = [
      "../_hooks/useVaultPosition.js",
      "../_hooks/useVaultAccounting.js",
      "../_hooks/useVaultHookState.js",
      "../_hooks/useAgentStatus.js",
      "../_hooks/useVaultLimits.js",
    ];
    for (const hook of hooks) {
      const source = readFileSync(new URL(hook, import.meta.url), "utf8");
      expect(source).toContain("subscribeVaultReads");
      expect(source).toContain("void refetch()");
    }
  });
});