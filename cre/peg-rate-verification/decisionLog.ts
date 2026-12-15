/**
 * The Agent 3A decision log line (veriyield.agent-decision/v1), shared by the CLI (`rebalancer:propose --log`) and the
 * agent-activity API so both produce byte-identical lines from the same result. Pure: no I/O, no clock (the caller
 * passes the timestamp).
 */
import type { RebalancerResult } from "./rebalancer";
import type { Tier } from "./sentinel";

export const DECISION_LOG_SCHEMA = "veriyield.agent-decision/v1";

/** The part of a run report a log line needs. rebalancerCli's RebalancerRunReport satisfies it. */
export type DecisionRun = { mode: "live-rpc" | "fixture"; scenario: string | null; rebalancer: RebalancerResult };

export type DecisionLogEntry = {
  schema: typeof DECISION_LOG_SCHEMA;
  /** epoch milliseconds (the agent-activity/v1 convention) */
  timestamp: number;
  agent: "agent-3a-rebalancer";
  mode: "live-rpc" | "fixture";
  scenario: string | null;
  chainId: number;
  label: string;
  blockNumber: string | null;
  sentinelTier: Tier | null;
  lane: "allocation" | "trading";
  decision: "propose" | "hold";
  code: string;
  detail: string;
  action: string | null;
  nonce: string | null;
  /** decimal USDC strings (or null), the agent-activity/v1 convention */
  amounts: { currentDebt: string | null; targetDebt: string | null; minUsdcOut: string | null };
  payload: string | null;
  report: string | null;
  deliverable: boolean | null;
  sent: false;
};

export function decisionLogEntries(r: DecisionRun, chainId: number, nowMs: number): DecisionLogEntry[] {
  const reb = r.rebalancer;
  return reb.lanes.map((l) => {
    const p = l.proposal;
    const minOut = p && p.args.minUsdcOut != null ? String(p.args.minUsdcOut) : null;
    return {
      schema: DECISION_LOG_SCHEMA, timestamp: nowMs, agent: "agent-3a-rebalancer", mode: r.mode, scenario: r.scenario, chainId, label: reb.label, blockNumber: reb.blockNumber,
      sentinelTier: reb.sentinelTier, lane: l.lane, decision: p ? "propose" : "hold", code: p ? p.code : l.hold!.code, detail: p ? p.detail : l.hold!.detail,
      action: p ? p.action : null, nonce: p ? p.nonce : null,
      amounts: { currentDebt: p && p.args.currentDebtUsdc != null ? String(p.args.currentDebtUsdc) : l.lane === "allocation" ? ((reb.facts.currentDebt as string | undefined) ?? null) : null, targetDebt: p && p.args.targetDebtUsdc != null ? String(p.args.targetDebtUsdc) : null, minUsdcOut: minOut == null ? null : (Number(BigInt(minOut)) / 1e6).toFixed(6) },
      payload: p ? p.payload : null, report: p ? p.report : null, deliverable: p ? p.deliverable : null, sent: false,
    };
  });
}
