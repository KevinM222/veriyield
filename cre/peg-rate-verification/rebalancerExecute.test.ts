import { readFileSync as nodeRead } from "node:fs";
const readFileSync = nodeRead as unknown as (path: string, enc: string) => string;
import { describe, expect, it } from "vitest";
import { decodeRebalancerReport, encodeRebalancerReport, ACTION_SET_TARGET_DEBT, REBALANCER_REPORT_BYTES } from "./creRebalancerReport";
import { evaluateRebalancer } from "./rebalancer";
import { decodeRebalancer, rebalancerCalls, rebalancerTargetV2 } from "./rebalancerRead";
import { evaluateRebalancerExecute } from "./rebalancerExecute";
import { REFUSED_FLAGS, runRebalancerExecuteCli } from "./rebalancerExecuteCli";
import { answerV2, liveV2State, v2Cfg } from "./fixtures.v2";
import { size } from "viem";

const P = v2Cfg.rebalancer!;
const X = v2Cfg.rebalancerExecute!;

function snap(state = liveV2State()) {
  const target = rebalancerTargetV2(v2Cfg, P);
  return decodeRebalancer(target, answerV2(rebalancerCalls(target), state), undefined, state.now, "NORMAL");
}

describe("Agent 3B encoder", () => {
  it("encodes a 320-byte action-5 report and round-trips", () => {
    const report = encodeRebalancerReport({
      strategy: v2Cfg.vault.strategy!,
      targetDebt: 15_000_000n,
      maxLossBps: 0n,
      nonce: 1n,
      expiry: 1_800_000_000n,
      chainSelector: 10344971235874465080n,
      receiver: "0x00000000000000000000000000000000000B3B01",
    });
    expect(size(report)).toBe(REBALANCER_REPORT_BYTES);
    const d = decodeRebalancerReport(report);
    expect(d.action).toBe(ACTION_SET_TARGET_DEBT);
    expect(d.targetDebt).toBe(15_000_000n);
  });
});

describe("Agent 3B execute gate", () => {
  it("holds when the adapter is not deployed and never marks sent", () => {
    const s = snap();
    const proposal = evaluateRebalancer(s, P);
    const r = evaluateRebalancerExecute(s, proposal, X, null);
    expect(r.sent).toBe(false);
    expect(r.mode).toBe("simulation");
    expect(r.executeEnabled).toBe(false);
    expect(r.deployed).toBe(false);
    expect(["ADAPTER_NOT_DEPLOYED", "NO_ALLOCATION_PROPOSAL", "FEED_DEPEG", "FEED_STALE"]).toContain(r.hold?.code);
  });

  it("fail-closes on a depeg even if 3A already held", () => {
    const state = liveV2State();
    state.feed.answer = 97_000_000n;
    const s = snap(state);
    const r = evaluateRebalancerExecute(s, evaluateRebalancer(s, P), X, null);
    expect(r.hold?.code).toBe("FEED_DEPEG");
    expect(r.report).toBeNull();
    expect(r.sent).toBe(false);
  });

  it("encodes a report when a fixture adapter is configured and still does not send", () => {
    const s = snap();
    const proposal = evaluateRebalancer(s, P);
    if (!proposal.lanes[0]?.proposal) return;
    const adapter = "0x00000000000000000000000000000000000B3B01";
    const r = evaluateRebalancerExecute(s, proposal, { ...X, adapter, executeEnabled: false }, { lastNonce: 0n, highestSeenNonce: 0n, paused: false, chainSelector: 10344971235874465080n, isAllocator: true });
    expect(r.report).toMatch(/^0x/);
    expect(r.hold?.code).toBe("EXECUTE_DISABLED");
    expect(r.sent).toBe(false);
  });
});

describe("rebalancer:execute CLI", () => {
  const deps = () => {
    const out: string[] = [];
    const err: string[] = [];
    return {
      out: (s: string) => out.push(s),
      err: (s: string) => err.push(s),
      readText: (p: string) => readFileSync(p, "utf8"),
      now: () => liveV2State().now,
      lines: out,
      errs: err,
    };
  };

  it("refuses send flags with exit 3", async () => {
    for (const flag of REFUSED_FLAGS) {
      const d = deps();
      const code = await runRebalancerExecuteCli(["--mode", "fixture", flag], d, new URL(".", import.meta.url).pathname);
      expect(code).toBe(3);
    }
  });

  it("fixture live-9dec completes with sent false", async () => {
    const d = deps();
    const code = await runRebalancerExecuteCli(["--mode", "fixture", "--scenario", "live-9dec"], d, new URL(".", import.meta.url).pathname.replace(/\/$/, ""));
    expect(code).toBe(0);
    const j = JSON.parse(d.lines.join(""));
    expect(j.execute.sent).toBe(false);
    expect(j.execute.broadcast).toBe(false);
    expect(j.execute.mode).toBe("simulation");
  });
});
