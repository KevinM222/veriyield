/**
 * Command line for Agent 3B (npm run rebalancer:execute). Simulation only.
 * Reuses Agent 3A's read and proposal, then encodes an action-5 report when an adapter is configured.
 * --execute / --broadcast / --send / --sign / --private-key are refused.
 */
import { configSchema } from "./config";
import { evaluateRebalancerExecute, rebalancerExecuteMarkdown, type RebalancerExecuteResult } from "./rebalancerExecute";
import { type RebalancerExecutePolicy } from "./creRebalancerReport";
import { evaluateRebalancer } from "./rebalancer";
import { decodeRebalancer, rebalancerCalls, rebalancerTargetV2 } from "./rebalancerRead";
import { httpTransport, type Transport } from "./live";
import { decodeAggregate3, encodeAggregate3, errorText } from "./multicall";
import { buildV2Report, v2Calls } from "./v2";
import { REBALANCER_SCENARIOS } from "./rebalancerCli";
import { answerV2 } from "./fixtures.v2";


export const REBALANCER_EXECUTE_RUN_SCHEMA = "veriyield.rebalancer-execute.run/v1";
export const REFUSED_FLAGS = ["--execute", "--broadcast", "--send", "--sign", "--private-key"] as const;

export const REBALANCER_EXECUTE_USAGE =
  "rebalancer:execute - Agent 3B dry run (encodes the action-5 report from a 3A proposal; signs and sends nothing)\n\n" +
  "  --mode live|fixture     live (default): eth_calls to Base Sepolia v2; fixture: a 3A scenario\n" +
  "  --scenario <name>       fixture scenario (default live-9dec)\n" +
  "  --config <file>         v2 profile config (default config.sepolia-v2.json)\n" +
  "  --adapter <address>     VeriYieldCreRebalancerAdapter. Unset: not deployed\n" +
  "  --markdown              print markdown instead of JSON\n" +
  "Refused: --execute, --broadcast, --send, --sign, --private-key.\n";

type Deps = {
  transport?: Transport;
  readText: (path: string) => string;
  writeText?: (path: string, text: string) => void;
  now?: () => number;
  out: (s: string) => void;
  err: (s: string) => void;
};

export async function runRebalancerExecuteCli(argv: string[], deps: Deps, baseDir: string): Promise<number> {
  try {
    for (const a of argv) {
      if ((REFUSED_FLAGS as readonly string[]).includes(a.split("=")[0]!)) {
        throw new Error(a + " is not supported: rebalancer:execute is simulation-only and never signs or sends");
      }
    }
    if (argv.includes("--help") || argv.includes("-h")) {
      deps.out(REBALANCER_EXECUTE_USAGE);
      return 0;
    }
    const mode = flag(argv, "--mode") ?? "live";
    const scenario = flag(argv, "--scenario") ?? "live-9dec";
    const configPath = flag(argv, "--config") ?? baseDir + "/config.sepolia-v2.json";
    const adapterFlag = flag(argv, "--adapter");
    const markdown = argv.includes("--markdown");
    const cfg = configSchema.parse(JSON.parse(deps.readText(configPath))).sepoliaV2;
    if (!cfg?.rebalancer || !cfg.rebalancerExecute) throw new Error("config needs rebalancer and rebalancerExecute blocks");
    const policy: RebalancerExecutePolicy = { ...cfg.rebalancerExecute, adapter: adapterFlag ?? cfg.rebalancerExecute.adapter };
    const nowSeconds = deps.now ? deps.now() : Math.floor(Date.now() / 1000);

    let snapshot;
    let proposal;
    if (mode === "fixture") {
      const sc = REBALANCER_SCENARIOS[scenario];
      if (!sc) throw new Error("unknown scenario " + scenario);
      const state = sc.state();
      const target = rebalancerTargetV2(cfg, cfg.rebalancer);
      snapshot = decodeRebalancer(target, answerV2(rebalancerCalls(target), state), undefined, state.now, "NORMAL");
      proposal = evaluateRebalancer(snapshot, cfg.rebalancer);
    } else if (mode === "live") {
      const transport = deps.transport ?? httpTransport({ timeoutMs: 6000, attemptsPerUrl: 1 });
      const check = decodeAggregate3(await transport.evmCall(cfg.chainName, cfg.multicall3, encodeAggregate3(v2Calls(cfg)), cfg.readBlock ?? "latest"), v2Calls(cfg).length);
      const report = buildV2Report(cfg, check, undefined, nowSeconds);
      const target = rebalancerTargetV2(cfg, cfg.rebalancer);
      const calls = rebalancerCalls(target);
      const results = decodeAggregate3(await transport.evmCall(cfg.chainName, cfg.multicall3, encodeAggregate3(calls), target.readBlock), calls.length);
      snapshot = decodeRebalancer(target, results, undefined, nowSeconds, report.sentinel?.tier ?? null);
      proposal = evaluateRebalancer(snapshot, cfg.rebalancer);
    } else {
      throw new Error("mode must be live or fixture");
    }

    const result = evaluateRebalancerExecute(snapshot, proposal, policy, null);
    const body = { schema: REBALANCER_EXECUTE_RUN_SCHEMA, mode, scenario: mode === "fixture" ? scenario : null, execute: result, proposal };
    deps.out(markdown ? rebalancerExecuteMarkdown(result) + "\n" : JSON.stringify(body, jsonSafe, 2) + "\n");
    return 0;
  } catch (e) {
    deps.err("rebalancer:execute: " + errorText(e) + "\n");
    return 3;
  }
}

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  if (!v || v.startsWith("--")) throw new Error(name + " needs a value");
  return v;
}

function jsonSafe(_k: string, v: unknown) {
  return typeof v === "bigint" ? v.toString() : v;
}

export type { RebalancerExecuteResult };
