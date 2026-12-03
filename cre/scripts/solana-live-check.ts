/**
 * Live, read-only run of the Solana feeds monitor WITHOUT the CRE simulator. Usage (bun):
 *   npm run solana:live [-- --json] [-- --config <file>] [-- --solana-rpc <url>] [-- --evm-rpc <url>]
 *
 * Why this exists: `cre workflow simulate` refuses to run any Solana workflow unless CRE_SOLANA_PRIVATE_KEY
 * points at a keypair that exists and is FUNDED on the cluster the RPC reads (even for a read-only
 * workflow). This repo's rules forbid keys and funds, so the real simulation of the `solana` profile is
 * blocked here. This script runs the SAME pure code the workflow runs (solana.ts: decoder, checks,
 * report) against live public RPCs, using plain JSON-RPC reads. It is not a CRE simulation: it does not
 * exercise the CRE Solana capability or DON consensus (handler_spec.ts covers the handler wiring with the
 * SDK's SolanaMock). It never signs, sends or writes anything.
 *
 * Exit code: 0 all pass, 1 warnings only, 2 a critical failure or the run could not complete.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { configSchema } from "../peg-rate-verification/config";
import { decimalsCall, decodeAggregate3, decodeFeed, encodeAggregate3, latestRoundDataCall } from "../peg-rate-verification/multicall";
import { buildSolanaReport, base58ToBytes, type EvmCrossReading, type SolanaAccountReading, type SolanaReads } from "../peg-rate-verification/solana";

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const json = process.argv.includes("--json");

/** Default RPCs: the solana-settings block of project.yaml (same public endpoints the CRE target uses). */
function projectRpcs(): Record<string, string> {
  const text = readFileSync(join(here, "../project.yaml"), "utf8");
  const block = text.split(/^solana-settings:/m)[1] ?? "";
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/chain-name:\s*(\S+)\s*\n\s*url:\s*(\S+)/g)) out[m[1]!] = m[2]!;
  return out;
}

async function rpc(url: string, method: string, params: unknown[]): Promise<any> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  const body = (await res.json()) as { result?: unknown; error?: { message: string } };
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
}

const configPath = arg("--config") ?? join(here, "../peg-rate-verification/config.solana.json");
const cfg = configSchema.parse(JSON.parse(readFileSync(configPath, "utf8"))).solana;
if (!cfg) throw new Error(`${configPath} has no "solana" profile`);
const rpcs = projectRpcs();
const solanaRpc = arg("--solana-rpc") ?? rpcs[cfg.chainName];
if (!solanaRpc) throw new Error(`no RPC for ${cfg.chainName}: pass --solana-rpc`);

let reads: SolanaReads;
try {
  const result = await rpc(solanaRpc, "getMultipleAccounts", [cfg.feeds.map((f) => f.transmissionsAccount), { encoding: "base64", commitment: cfg.commitment ?? "finalized" }]);
  const accounts: SolanaAccountReading[] = (result.value as ({ data: [string, string]; owner: string; lamports: number } | null)[]).map((a) =>
    a ? { owner: base58ToBytes(a.owner) ?? new Uint8Array(0), data: Uint8Array.from(Buffer.from(a.data[0], "base64")), lamports: BigInt(a.lamports) } : null,
  );
  reads = { accounts };
} catch (e) {
  reads = { accounts: null, error: e instanceof Error ? e.message : String(e) };
}

const evm: (EvmCrossReading | undefined)[] = [];
for (const c of cfg.crossChecks ?? []) {
  try {
    const url = arg("--evm-rpc") ?? rpcs[c.chainName];
    if (!url) throw new Error(`no RPC for ${c.chainName}: pass --evm-rpc`);
    const calls = [latestRoundDataCall(c.feed as `0x${string}`), decimalsCall(c.feed as `0x${string}`)];
    const data = await rpc(url, "eth_call", [{ to: c.multicall3, data: encodeAggregate3(calls) }, "latest"]);
    const f = decodeFeed(...(decodeAggregate3(data, calls.length) as [never, never]));
    evm.push(f.ok ? { ok: true, answer: f.answer, updatedAt: f.updatedAt, decimals: f.decimals } : { ok: false, error: f.error });
  } catch (e) {
    evm.push({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
}

const now = Math.floor(Date.now() / 1000);
const report = buildSolanaReport(cfg, reads, evm, now);
const { markdown: _md, ...rest } = report;
if (json) console.log(JSON.stringify(rest, null, 2));
else {
  console.log(`VeriYield Solana Data Feeds (live read via public RPC, NOT a CRE simulation) - ${report.summary} (severity ${report.severity})`);
  for (const c of report.checks) console.log(`  [${c.status.toUpperCase()}] ${c.name}: ${c.detail}`);
  if (report.alert) console.log(`ALERT ${report.alert}`);
}
process.exit(report.severity === "ok" ? 0 : report.severity === "warning" ? 1 : 2);
