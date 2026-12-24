import { readFileSync as nodeRead } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { configSchema, type Config } from "./config";
import simulationJson from "./config.simulation.json";
import sepoliaJson from "./config.sepolia.json";
import sepoliaV2Json from "./config.sepolia-v2.json";
import solanaJson from "./config.solana.json";
import { fakeChain } from "./fakeChain";
import { shutV2State } from "./fixtures.v2";
import { FIXTURE_NOW } from "./fixtures.sepolia";
import { GitHubIssues, alertKey, fingerprint, markerFor, planIssues, sanitize, titleFor, type OpenIssue } from "./issues";
import { httpTransport, PROFILES, runLive, runProfile, toMarkdown, type LiveEnvelope } from "./live";
import { parseArgs, runCli, type CliDeps } from "./liveCli";
import rpcs from "./live.rpcs.json";

const readFileSync = nodeRead as unknown as (p: string, enc: string) => string;
const parse = (j: unknown) => configSchema.parse(JSON.parse(JSON.stringify(j))) as Config;
const openV2 = parse(sepoliaV2Json);
openV2.sepoliaV2 = { ...openV2.sepoliaV2!, expectShutdown: false };
const cfgs = { monitor: parse(simulationJson), sepolia: parse(sepoliaJson), sepoliaV2: openV2, solana: parse(solanaJson) };
const NOW = FIXTURE_NOW;
const clock = () => NOW;

describe("runLive on the fake chain", () => {
  it("passes every profile: 39 + 26 + 31 (+2 informational) + 5 checks, exit 0, reads at the right block tags", async () => {
    const f = fakeChain({ now: NOW });
    const env = await runLive(cfgs, f.transport, { now: clock });
    expect(env.summary).toBe("PASS: 101/101 checks passed across monitor, sepolia, sepoliaV2, solana");
    expect(env.exitCode).toBe(0);
    expect(env.severity).toBe("ok");
    expect(env.profiles.monitor!.checks).toHaveLength(39);
    expect(env.profiles.sepolia!.checks).toHaveLength(26);
    expect(env.profiles.solana!.checks).toHaveLength(5);
    expect(env.profiles.sepoliaV2!.checks).toHaveLength(33);
    expect(env.profiles.sepoliaV2!.summary).toContain("(+2 informational: v2-timelock-min-delay, v2-temp-signers)");
    // mainnet: six chains read at finalized; sepolia: three multicalls for v1 plus ONE check read and ONE Agent 2 keeper
    // read for v2, at the configured "latest"
    const sepoliaReads = f.seen.filter((s) => s.chain === "ethereum-testnet-sepolia-base-1");
    expect(sepoliaReads).toHaveLength(5);
    expect(sepoliaReads.every((s) => s.block === "latest")).toBe(true);
    expect(f.seen.filter((s) => s.chain === "ethereum-mainnet-base-1").every((s) => s.block === "finalized")).toBe(true);
    for (const p of PROFILES) expect(env.profiles[p]!.alertDelivery).toEqual({ status: "disabled", detail: "alerting is disabled in config" });
  });

  it("markdown carries every profile's table and the overall line", async () => {
    const env = await runLive(cfgs, fakeChain({ now: NOW }).transport, { now: clock });
    const md = toMarkdown(env);
    expect(md).toContain("# VeriYield live monitor");
    expect(md).toContain("Mainnet monitor (six chains): ok");
    expect(md).toContain("Base Sepolia vault (testnet): ok");
    expect(md).toContain("Base Sepolia v2 vault (testnet): ok");
    expect(md).toContain("Solana SOL / USD feed: ok");
    expect(md).toContain("PASS: 101/101");
  });

  it("a subset of profiles runs only those", async () => {
    const env = await runLive({ solana: cfgs.solana }, fakeChain({ now: NOW }).transport, { now: clock });
    expect(Object.keys(env.profiles)).toEqual(["solana"]);
    expect(env.summary).toContain("5/5");
  });

  it("USDC off-peg on Base is critical (exit 2) and names the failing check", async () => {
    const f = fakeChain({ now: NOW, prices: { base: { "USDC/USD": 0.9 } } });
    const env = await runLive(cfgs, f.transport, { now: clock });
    expect(env.exitCode).toBe(2);
    expect(env.profiles.monitor!.failedChecks).toContain("base:usdc-usd:price");
    expect(env.profiles.sepolia!.severity).toBe("ok");
  });

  it("a warning-only failure gives exit 1 (ETH/USD 3% apart across chains)", async () => {
    const f = fakeChain({ now: NOW, prices: { arbitrum: { "ETH/USD": 3100 } } });
    const env = await runLive({ monitor: cfgs.monitor }, f.transport, { now: clock });
    expect(env.severity).toBe("warning");
    expect(env.exitCode).toBe(1);
    expect(env.profiles.monitor!.failedChecks).toEqual(["cross:eth-usd:spread"]);
  });

  it("one chain's RPC being down fails only that chain's checks", async () => {
    const f = fakeChain({ now: NOW, down: { "polygon-mainnet": "all 1 RPC endpoint(s) failed for polygon-mainnet" } });
    const env = await runLive({ monitor: cfgs.monitor }, f.transport, { now: clock });
    const failed = env.profiles.monitor!.failedChecks;
    expect(failed.some((n) => n.startsWith("polygon:"))).toBe(true);
    expect(failed.some((n) => n.startsWith("base:"))).toBe(false);
  });

  it("Solana: wrong owner is critical; read failure fails closed without throwing", async () => {
    const wrong = await runLive({ solana: cfgs.solana }, fakeChain({ now: NOW, solanaOwner: new Uint8Array(32) }).transport, { now: clock });
    expect(wrong.exitCode).toBe(2);
    expect(wrong.profiles.solana!.failedChecks).toContain("solana:sol-usd:account");
    const down = await runLive({ solana: cfgs.solana }, fakeChain({ now: NOW, solanaError: "solana rpc down" }).transport, { now: clock });
    expect(down.exitCode).toBe(2);
    expect(down.profiles.solana!.checks[0]!.detail).toContain("solana rpc down");
  });

  it("a crashing runner becomes a critical report instead of throwing", async () => {
    const broken = parse(simulationJson);
    delete (broken as { monitor?: unknown }).monitor;
    const { report } = await runProfile("monitor", broken, fakeChain({ now: NOW }).transport, { now: clock });
    expect(report.severity).toBe("critical");
    expect(report.failedChecks).toEqual(["monitor:runner"]);
  });
});

describe("confirmation re-read (filters RPC blips)", () => {
  it("a profile that fails once and then passes is reported healthy and listed as transient", async () => {
    const good = fakeChain({ now: NOW });
    let first = true;
    const transport = {
      ...good.transport,
      async solanaAccounts(...a: Parameters<typeof good.transport.solanaAccounts>) {
        if (first) {
          first = false;
          throw new Error("blip");
        }
        return good.transport.solanaAccounts(...a);
      },
    };
    const sleep = vi.fn(async () => {});
    const env = await runLive({ solana: cfgs.solana }, transport, { now: clock, confirmDelayMs: 45_000, sleep });
    expect(sleep).toHaveBeenCalledWith(45_000);
    expect(env.severity).toBe("ok");
    expect(env.transient).toEqual(["solana"]);
    expect(env.summary).toContain("recovered on re-read: solana");
    // the first read's failure is kept so blips can be studied
    expect(env.transientDetails).toHaveLength(1);
    expect(env.transientDetails![0]).toMatchObject({ profile: "solana", severity: "critical" });
    expect(env.transientDetails![0]!.failedChecks).toContain("solana:sol-usd:account");
    expect(toMarkdown(env)).toContain("## Recovered on re-read");
  });

  it("a persistent failure stays critical after the re-read; a healthy profile is never re-read", async () => {
    const sleep = vi.fn(async () => {});
    const bad = await runLive({ solana: cfgs.solana }, fakeChain({ now: NOW, solanaError: "down" }).transport, { now: clock, confirmDelayMs: 1000, sleep });
    expect(bad.severity).toBe("critical");
    expect(bad.transient).toEqual([]);
    expect(sleep).toHaveBeenCalledTimes(1);
    const ok = vi.fn(async () => {});
    await runLive({ solana: cfgs.solana }, fakeChain({ now: NOW }).transport, { now: clock, confirmDelayMs: 1000, sleep: ok });
    expect(ok).not.toHaveBeenCalled();
  });
});


describe("aligned cross-chain re-check (finalization lag is not a feed mismatch)", () => {
  const monitorOnly = { monitor: cfgs.monitor };
  const blocks = (f: ReturnType<typeof fakeChain>) => f.seen.map((s) => s.block);

  it("healthy runs never read at latest and carry no recheck fields", async () => {
    const f = fakeChain({ now: NOW });
    const env = await runLive(monitorOnly, f.transport, { now: clock });
    expect(new Set(blocks(f))).toEqual(new Set(["finalized"]));
    expect(env.rechecks).toBeUndefined();
    expect(env.transientDetails).toBeUndefined();
  });

  it("a wide finalized spread that the aligned latest reads do not show is reported as a pass with both numbers", async () => {
    // Ethereum's finalized block is old: it still shows 2900 while every chain at latest shows 3000.
    const f = fakeChain({ now: NOW, prices: { ethereum: { "ETH/USD": 2900 } }, latestPrices: { ethereum: { "ETH/USD": 3000 } } });
    const env = await runLive(monitorOnly, f.transport, { now: clock });
    expect(env.severity).toBe("ok");
    expect(env.exitCode).toBe(0);
    const check = env.profiles.monitor!.checks.find((c) => c.name === "cross:eth-usd:spread")!;
    expect(check.status).toBe("pass");
    expect(check.detail).toContain("finalization lag, not a feed mismatch");
    expect(check.detail).toMatch(/spread 0\.00 bps/); // aligned
    expect(check.detail).toMatch(/spread 333\.33 bps/); // finalized
    expect(env.rechecks).toHaveLength(1);
    expect(env.rechecks![0]).toMatchObject({ profile: "monitor", check: "cross:eth-usd:spread", outcome: "explained" });
    expect(env.summary).toContain("1 cross-chain spread explained by finalization lag");
    expect(toMarkdown(env)).toContain("## Aligned cross-chain re-checks");
    // exactly one extra multicall per chain, and only at latest
    expect(blocks(f).filter((b) => b === "latest")).toHaveLength(6);
    // the per-feed checks are untouched: still 39 checks, all pass
    expect(env.profiles.monitor!.checks).toHaveLength(39);
    expect(env.profiles.monitor!.failedChecks).toEqual([]);
  });

  it("a spread that is still there on aligned reads is kept as a failure and the report is identical to a run without the re-check", async () => {
    const opts = { prices: { ethereum: { "ETH/USD": 2900 } } }; // latest == finalized
    const on = await runLive(monitorOnly, fakeChain({ now: NOW, ...opts }).transport, { now: clock });
    const off = await runLive(monitorOnly, fakeChain({ now: NOW, ...opts }).transport, { now: clock, alignedRecheck: false });
    expect(on.severity).toBe("warning");
    expect(on.exitCode).toBe(1);
    expect(on.profiles.monitor).toEqual(off.profiles.monitor);
    expect(on.rechecks).toHaveLength(1);
    expect(on.rechecks![0]!.outcome).toBe("confirmed");
    expect(off.rechecks).toBeUndefined();
  });

  it("--aligned-recheck off never reads at latest", async () => {
    const f = fakeChain({ now: NOW, prices: { ethereum: { "ETH/USD": 2900 } }, latestPrices: { ethereum: { "ETH/USD": 3000 } } });
    const env = await runLive(monitorOnly, f.transport, { now: clock, alignedRecheck: false });
    expect(env.severity).toBe("warning");
    expect(blocks(f)).not.toContain("latest");
  });

  it("if too few chains answer at latest the check stays failed and the note says unavailable", async () => {
    const good = fakeChain({ now: NOW, prices: { ethereum: { "ETH/USD": 2900 } } });
    const transport = {
      ...good.transport,
      async evmCall(chain: string, to: string, data: `0x${string}`, block: "finalized" | "latest") {
        if (block === "latest") throw new Error("rpc down");
        return good.transport.evmCall(chain, to, data, block);
      },
    };
    const env = await runLive(monitorOnly, transport, { now: clock });
    expect(env.severity).toBe("warning");
    expect(env.rechecks![0]!.outcome).toBe("unavailable");
  });

  it("a USDC/USD spread is re-checked the same way and a real critical depeg on one chain stays critical", async () => {
    const f = fakeChain({ now: NOW, prices: { arbitrum: { "USDC/USD": 0.9 } } });
    const env = await runLive(monitorOnly, f.transport, { now: clock });
    expect(env.severity).toBe("critical");
    expect(env.profiles.monitor!.failedChecks).toContain("arbitrum:usdc-usd:price");
  });

  it("an explained spread is healthy on the first read, so no confirmation re-read is needed", async () => {
    const good = fakeChain({ now: NOW });
    const bad = fakeChain({ now: NOW, prices: { ethereum: { "ETH/USD": 2900 } }, latestPrices: { ethereum: { "ETH/USD": 3000 } } });
    let n = 0;
    const transport = { ...good.transport, evmCall: (c: string, to: string, d: `0x${string}`, b: "finalized" | "latest") => (n++ < 12 ? bad.transport.evmCall(c, to, d, b) : good.transport.evmCall(c, to, d, b)) };
    const env = await runLive(monitorOnly, transport, { now: clock, confirmDelayMs: 1, sleep: async () => {} });
    // first read (6 finalized + 6 latest) was explained, so it is ok and no re-read happens
    expect(env.severity).toBe("ok");
    expect(env.transient).toEqual([]);
    expect(env.rechecks).toHaveLength(1);
  });
});

// ----------------------------------------------------------------------------- http transport

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const noSleep = async () => {};

describe("httpTransport", () => {
  it("sends eth_call with the block tag and returns the hex result", async () => {
    const calls: { url: string; body: any }[] = [];
    const t = httpTransport({ rpcs: { c: ["https://a.example"] }, sleep: noSleep, fetchImpl: (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return json({ jsonrpc: "2.0", id: 1, result: "0x1234" });
    }) as unknown as typeof fetch });
    expect(await t.evmCall("c", "0xabc", "0xdead", "finalized")).toBe("0x1234");
    expect(calls[0]!.body).toMatchObject({ method: "eth_call", params: [{ to: "0xabc", data: "0xdead" }, "finalized"] });
  });

  it("retries a 429 on the same URL with backoff, then succeeds", async () => {
    const sleeps: number[] = [];
    let n = 0;
    const t = httpTransport({ rpcs: { c: ["https://a.example"] }, sleep: async (ms) => void sleeps.push(ms), fetchImpl: (async () => (++n === 1 ? json({}, 429) : json({ result: "0x01" }))) as unknown as typeof fetch });
    expect(await t.evmCall("c", "0x1", "0x", "latest")).toBe("0x01");
    expect(n).toBe(2);
    expect(sleeps).toEqual([500]);
  });

  it("fails over to the next endpoint on 5xx, JSON-RPC errors and network errors, and then prefers the one that worked", async () => {
    const hits: string[] = [];
    const t = httpTransport({ rpcs: { c: ["https://a.example", "https://b.example", "https://c.example"] }, attemptsPerUrl: 1, sleep: noSleep, fetchImpl: (async (url: string) => {
      hits.push(new URL(url).host);
      if (url.includes("a.")) return json({}, 503);
      if (url.includes("b.")) return json({ error: { message: "finalized not supported" } });
      return json({ result: "0xff" });
    }) as unknown as typeof fetch });
    expect(await t.evmCall("c", "0x1", "0x", "finalized")).toBe("0xff");
    expect(hits).toEqual(["a.example", "b.example", "c.example"]);
    hits.length = 0;
    await t.evmCall("c", "0x1", "0x", "finalized");
    expect(hits).toEqual(["c.example"]);
  });

  it("when every endpoint fails the error names each host and reason, never a URL path", async () => {
    const t = httpTransport({ rpcs: { c: ["https://a.example/secret-path", "https://b.example"] }, attemptsPerUrl: 1, sleep: noSleep, fetchImpl: (async (url: string) => {
      if (url.includes("a.")) throw new Error("connect ECONNREFUSED");
      return json({}, 429);
    }) as unknown as typeof fetch });
    const err = await t.evmCall("c", "0x1", "0x", "latest").catch((e: Error) => e.message);
    expect(err).toContain("all 2 RPC endpoint(s) failed for c (eth_call)");
    expect(err).toContain("a.example: connect ECONNREFUSED");
    expect(err).toContain("b.example: HTTP 429");
    expect(err).not.toContain("secret-path");
  });

  it("rejects non-hex results, unknown chains, and maps Solana accounts", async () => {
    const t = httpTransport({ rpcs: { c: ["https://a.example"], sol: ["https://s.example"] }, sleep: noSleep, fetchImpl: (async (url: string) =>
      url.includes("s.example")
        ? json({ result: { value: [{ data: [Buffer.from("hi").toString("base64"), "base64"], owner: "11111111111111111111111111111111", lamports: 5 }, null] } })
        : json({ result: "nope" })) as unknown as typeof fetch });
    await expect(t.evmCall("c", "0x1", "0x", "latest")).rejects.toThrow("non-hex");
    await expect(t.evmCall("zzz", "0x1", "0x", "latest")).rejects.toThrow("no RPC configured for zzz");
    const acc = await t.solanaAccounts("sol", ["a", "b"], "finalized");
    expect(acc[1]).toBeNull();
    expect(Buffer.from(acc[0]!.data).toString()).toBe("hi");
    expect(acc[0]!.lamports).toBe(5n);
    expect(acc[0]!.owner).toHaveLength(32);
  });

  it("rejects a Solana reply with the wrong number of accounts", async () => {
    const t = httpTransport({ rpcs: { sol: ["https://s.example"] }, sleep: noSleep, fetchImpl: (async () => json({ result: { value: [] } })) as unknown as typeof fetch });
    await expect(t.solanaAccounts("sol", ["a"], "finalized")).rejects.toThrow("expected 1");
  });
});

describe("live.rpcs.json", () => {
  const names = new Set<string>([
    ...cfgs.monitor.monitor!.chains.map((c) => c.chainName),
    cfgs.sepolia.sepolia!.chainName,
    cfgs.solana.solana!.chainName,
    ...(cfgs.solana.solana!.crossChecks ?? []).map((c) => c.chainName),
  ]);
  it("has endpoints for every chain any profile reads, https only, no keys", () => {
    for (const n of names) {
      const list = (rpcs as unknown as Record<string, string[]>)[n];
      expect(list, n).toBeTruthy();
      expect(list!.length).toBeGreaterThanOrEqual(1);
      for (const u of list!) {
        expect(u).toMatch(/^https:\/\//);
        expect(u).not.toMatch(/[?=]|key|token|secret/i);
      }
    }
  });
  it("starts every list with the endpoint cre/project.yaml uses", () => {
    const yaml = readFileSync(new URL("../project.yaml", import.meta.url).pathname, "utf8");
    for (const m of yaml.matchAll(/chain-name:\s*(\S+)\s*\n\s*url:\s*(\S+)/g)) {
      const list = (rpcs as unknown as Record<string, string[]>)[m[1]!];
      if (list) expect(list[0], m[1]).toBe(m[2]);
    }
  });
});

// ----------------------------------------------------------------------------- issues

const envelope = (over: Partial<Record<(typeof PROFILES)[number], { severity: "ok" | "warning" | "critical"; failed?: string[] }>>): LiveEnvelope => {
  const profiles: LiveEnvelope["profiles"] = {};
  for (const [n, v] of Object.entries(over) as [(typeof PROFILES)[number], { severity: "ok" | "warning" | "critical"; failed?: string[] }][]) {
    const failed = v.failed ?? [];
    profiles[n] = {
      ok: v.severity === "ok",
      severity: v.severity,
      summary: v.severity === "ok" ? "PASS: 5/5 checks passed" : `FAIL: ${failed.length} failed`,
      failedChecks: failed,
      alert: v.severity === "ok" ? null : `[${v.severity.toUpperCase()}] ${failed.join(", ")}`,
      checks: [...failed.map((name) => ({ name, status: "fail" as const, severity: "critical" as const, detail: `${name} broke @someone #12` })), { name: "fine", status: "pass" as const, severity: "warning" as const, detail: "ok" }],
      markdown: "",
      alertDelivery: { status: "disabled", detail: "" },
    };
  }
  return { schema: "veriyield.monitor.live/v1", generatedAt: "2026-12-03T21:00:00.000Z", source: "t", severity: "ok", exitCode: 0, summary: "", transient: [], profiles };
};
const open = (profile: string, r: { severity: "warning" | "critical"; failedChecks: string[] }, labels = ["cre-monitor", r.severity === "critical" ? "critical" : "warning"], n = 7): OpenIssue => ({
  number: n,
  title: titleFor(profile),
  body: `${markerFor(profile)}\n<!-- cre-monitor-fp:${fingerprint(r)} -->\nbody`,
  labels,
});

describe("planIssues", () => {
  it("opens one issue per unhealthy profile, titled by the alert key, labelled critical or warning", () => {
    const a = planIssues(envelope({ monitor: { severity: "critical", failed: ["base:usdc-usd:price"] }, sepolia: { severity: "warning", failed: ["read-lag"] }, solana: { severity: "ok" } }), []);
    expect(a.map((x) => `${x.profile}=${x.type}`)).toEqual(["monitor=create", "sepolia=create", "solana=noop"]);
    const m = a[0] as Extract<(typeof a)[number], { type: "create" }>;
    expect(m.payload.title).toBe("CRE monitor alert: monitor [cre-monitor:monitor]");
    expect(m.payload.labels).toEqual(["cre-monitor", "critical"]);
    expect((a[1] as typeof m).payload.labels).toEqual(["cre-monitor", "warning"]);
    expect(m.payload.body).toContain(markerFor("monitor"));
    expect(m.payload.body).toContain("`base:usdc-usd:price` (critical)");
    expect(m.payload.body).not.toContain("@someone");
    expect(m.payload.body).toContain("# 12");
  });

  it("does nothing for an unchanged failure (dedupe: no edit, no comment)", () => {
    const r = { severity: "critical" as const, failedChecks: ["b", "a"] };
    const a = planIssues(envelope({ monitor: { severity: "critical", failed: ["a", "b"] } }), [open("monitor", r)]);
    expect(a).toEqual([{ type: "noop", profile: "monitor", reason: "issue #7 already describes this failure set" }]);
  });

  it("updates and comments once when the failed set or severity changes, keeping foreign labels", () => {
    const old = { severity: "warning" as const, failedChecks: ["x"] };
    const a = planIssues(envelope({ monitor: { severity: "critical", failed: ["x", "y"] } }), [open("monitor", old, ["cre-monitor", "warning", "triage"])]);
    expect(a).toHaveLength(1);
    const u = a[0] as Extract<(typeof a)[number], { type: "update" }>;
    expect(u.type).toBe("update");
    expect(u.number).toBe(7);
    expect(u.payload.labels).toEqual(["triage", "cre-monitor", "critical"]);
    expect(u.comment).toContain("now critical (x, y)");
  });

  it("closes the issue with a comment when the profile is healthy again; ignores unrelated and other-profile issues", () => {
    const r = { severity: "critical" as const, failedChecks: ["a"] };
    const other: OpenIssue = { number: 3, title: "something else", body: "no marker", labels: ["cre-monitor"] };
    const a = planIssues(envelope({ monitor: { severity: "ok" }, solana: { severity: "ok" } }), [open("monitor", r), other, open("sepolia", r, undefined, 9)]);
    expect(a.map((x) => x.type)).toEqual(["close", "noop"]);
    expect((a[0] as { number: number }).number).toBe(7);
    // sepolia was not run, so its issue (#9) is untouched
    expect(a.some((x) => x.profile === "sepolia")).toBe(false);
  });

  it("--issues-min critical treats warnings as healthy (and closes an old warning issue)", () => {
    const w = { severity: "warning" as const, failedChecks: ["cross:eth-usd:spread"] };
    expect(planIssues(envelope({ monitor: { severity: "warning", failed: w.failedChecks } }), [], undefined, "critical")[0]).toMatchObject({ type: "noop", reason: expect.stringContaining("below the issue threshold") });
    expect(planIssues(envelope({ monitor: { severity: "warning", failed: w.failedChecks } }), [open("monitor", w)], undefined, "critical")[0]!.type).toBe("close");
  });

  it("fingerprint ignores order; sanitize strips mentions and bounds length", () => {
    expect(fingerprint({ severity: "warning", failedChecks: ["b", "a"] })).toBe(fingerprint({ severity: "warning", failedChecks: ["a", "b"] }));
    expect(sanitize("hi @octocat see #5")).toBe("hi (at)octocat see # 5");
    expect(sanitize("x".repeat(5000)).length).toBe(600);
    expect(alertKey("solana")).toBe("cre-monitor:solana");
  });
});

describe("GitHubIssues (mock API)", () => {
  const mk = (rows: unknown[] = []) => {
    const log: { method: string; url: string; body?: any; auth?: string }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      log.push({ method: String(init.method), url, body: init.body ? JSON.parse(String(init.body)) : undefined, auth: (init.headers as Record<string, string>).authorization });
      if (init.method === "GET") return json(rows);
      return json({ ok: true }, init.method === "POST" ? 201 : 200);
    }) as unknown as typeof fetch;
    return { log, gh: new GitHubIssues({ repo: "KevinM222/veriyield", token: "t0k", fetchImpl }) };
  };

  it("lists open cre-monitor issues and drops pull requests", async () => {
    const { gh, log } = mk([
      { number: 1, title: "a", body: null, labels: [{ name: "cre-monitor" }], pull_request: {} },
      { number: 2, title: "b", body: "x", labels: [{ name: "cre-monitor" }, "critical"] },
    ]);
    const issues = await gh.listOpen();
    expect(issues).toEqual([{ number: 2, title: "b", body: "x", labels: ["cre-monitor", "critical"] }]);
    expect(log[0]!.url).toBe("https://api.github.com/repos/KevinM222/veriyield/issues?state=open&labels=cre-monitor&per_page=100");
    expect(log[0]!.auth).toBe("Bearer t0k");
  });

  it("apply sends exactly the planned writes: create; update+comment; comment+close", async () => {
    const { gh, log } = mk();
    const r = { severity: "warning" as const, failedChecks: ["x"] };
    const actions = planIssues(
      envelope({ monitor: { severity: "critical", failed: ["k"] }, sepolia: { severity: "critical", failed: ["new"] }, solana: { severity: "ok" } }),
      [open("sepolia", r, undefined, 11), open("solana", { severity: "critical", failedChecks: ["z"] }, undefined, 12)],
    );
    const sent = await gh.apply(actions);
    expect(sent.map((s) => `${s.method} ${s.url.replace("https://api.github.com/repos/KevinM222/veriyield", "")}`)).toEqual([
      "POST /issues",
      "PATCH /issues/11",
      "POST /issues/11/comments",
      "POST /issues/12/comments",
      "PATCH /issues/12",
    ]);
    expect(log.at(-1)!.body).toEqual({ state: "closed", state_reason: "completed" });
  });

  it("requestsFor never calls the API (dry-run), noop yields nothing, bad repo and missing token are refused", async () => {
    const { gh, log } = mk();
    expect(gh.requestsFor({ type: "noop", profile: "x", reason: "" })).toEqual([]);
    expect(gh.requestsFor({ type: "create", profile: "x", payload: { title: "t", body: "b", labels: [] } })).toHaveLength(1);
    expect(log).toHaveLength(0);
    expect(() => new GitHubIssues({ repo: "../../evil" })).toThrow("invalid repository");
    await expect(new GitHubIssues({ repo: "a/b" }).listOpen()).rejects.toThrow("GITHUB_TOKEN is required");
  });

  it("surfaces an HTTP error without leaking the token", async () => {
    const gh = new GitHubIssues({ repo: "a/b", token: "SECRET-TOKEN", fetchImpl: (async () => json({}, 403)) as unknown as typeof fetch });
    const err = await gh.listOpen().catch((e: Error) => e.message);
    expect(err).toContain("HTTP 403");
    expect(err).not.toContain("SECRET-TOKEN");
  });
});

// ----------------------------------------------------------------------------- cli

const here = (p: string) => new URL(p, import.meta.url).pathname;
function deps(over: Partial<CliDeps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const files: Record<string, string> = {};
  const d: CliDeps = {
    transport: fakeChain({ now: NOW, v2: shutV2State(NOW) }).transport,
    readText: (p) => readFileSync(p, "utf8"),
    writeText: (p, t) => void (files[p] = t),
    appendText: (p, t) => void (files[p] = (files[p] ?? "") + t),
    mkdir: () => {},
    now: clock,
    sleep: noSleep,
    out: (s) => out.push(s),
    err: (s) => err.push(s),
    ...over,
  };
  return { d, out, err, files };
}
const base = here("./");

describe("parseArgs", () => {
  it("parses flags and rejects bad ones", () => {
    const p = parseArgs(["--profile", "monitor,solana", "--json", "--rpc", "x=https://a,https://b", "--confirm-delay", "30", "--issues", "dry-run", "--issues-min", "critical", "--out", "/tmp/o"]);
    expect(p).toMatchObject({ profiles: ["monitor", "solana"], json: true, confirmDelay: 30, issues: "dry-run", issuesMin: "critical", outDir: "/tmp/o", rpcs: { x: ["https://a", "https://b"] } });
    expect(() => parseArgs(["--profile", "nope"])).toThrow("unknown profile");
    expect(() => parseArgs(["--bogus"])).toThrow("unknown option");
    expect(() => parseArgs(["--issues", "yes"])).toThrow("--issues must be");
    expect(() => parseArgs(["--rpc", "x=ftp://a"])).toThrow("http(s)");
    expect(() => parseArgs(["--confirm-delay", "9999"])).toThrow("0-600");
    expect(parseArgs([]).alignedRecheck).toBe(true);
    expect(parseArgs(["--aligned-recheck", "off"]).alignedRecheck).toBe(false);
    expect(() => parseArgs(["--aligned-recheck", "maybe"])).toThrow("on or off");
    expect(() => parseArgs(["--out"])).toThrow("needs a value");
  });
});

describe("runCli", () => {
  it("healthy run: exit 0, summary text, no issue traffic", async () => {
    const { d, out } = deps();
    expect(await runCli([], {}, d, base)).toBe(0);
    const text = out.join("");
    expect(text).toContain("PASS: 101/101 checks passed across monitor, sepolia, sepoliaV2, solana");
    expect(text).toContain("[sepolia] PASS: 26/26");
  });

  it("--json prints the envelope; --out writes report.json, report.md, issues.json; step summary is appended", async () => {
    const { d, out, files } = deps();
    expect(await runCli(["--json", "--out", "/o"], { GITHUB_STEP_SUMMARY: "/sum.md" }, d, base)).toBe(0);
    const env = JSON.parse(out.join(""));
    expect(env.schema).toBe("veriyield.monitor.live/v1");
    expect(Object.keys(env.profiles)).toEqual(["monitor", "sepolia", "sepoliaV2", "solana"]);
    expect(JSON.parse(files["/o/report.json"]!).exitCode).toBe(0);
    expect(files["/o/report.md"]).toContain("# VeriYield live monitor");
    expect(JSON.parse(files["/o/issues.json"]!).mode).toBe("off");
    expect(files["/sum.md"]).toContain("PASS: 101/101");
  });

  it("failure injection: a wrong feed address in a local config exits 2 and, in dry-run, shows the issue payload without any HTTP call", async () => {
    const bad = JSON.parse(JSON.stringify(simulationJson));
    const chain = bad.monitor.chains.find((c: { id: string }) => c.id === "base");
    chain.feeds[0].address = "0x0000000000000000000000000000000000000001";
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url}`);
      return json([]);
    }) as unknown as typeof fetch;
    const { d, out } = deps({ fetchImpl, readText: (p) => (p === "/tmp/bad-monitor.json" ? JSON.stringify(bad) : readFileSync(p, "utf8")) });
    const code = await runCli(["--profile", "monitor", "--config-monitor", "/tmp/bad-monitor.json", "--issues", "dry-run"], { GITHUB_REPOSITORY: "KevinM222/veriyield" }, d, base);
    expect(code).toBe(2);
    const text = out.join("");
    expect(text).toContain("[FAIL] base:usdc-usd:price");
    expect(text).toContain("ISSUES (dry-run: nothing was sent). monitor=create");
    expect(text).toContain('"labels":["cre-monitor","critical"]');
    expect(calls).toEqual([]); // no token: dry-run makes no HTTP call at all
  });

  it("dry-run with a critical failure prints POST /issues with the labelled payload and sends no write", async () => {
    const f = fakeChain({ now: NOW, prices: { base: { "USDC/USD": 0.5 } } });
    const writes: string[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      if (init.method !== "GET") writes.push(`${init.method} ${url}`);
      return json([]);
    }) as unknown as typeof fetch;
    const { d, out, files } = deps({ transport: f.transport, fetchImpl });
    const code = await runCli(["--profile", "monitor", "--issues", "dry-run", "--out", "/o"], { GITHUB_REPOSITORY: "KevinM222/veriyield", GITHUB_TOKEN: "readonly" }, d, base);
    expect(code).toBe(2);
    const text = out.join("");
    expect(text).toContain("POST https://api.github.com/repos/KevinM222/veriyield/issues");
    expect(text).toContain('"labels":["cre-monitor","critical"]');
    expect(text).toContain("CRE monitor alert: monitor [cre-monitor:monitor]");
    expect(writes).toEqual([]);
    expect(JSON.parse(files["/o/issues.json"]!).actions[0].type).toBe("create");
  });

  it("apply refuses to run outside GitHub Actions or without a token (exit 3), and works inside with mocks", async () => {
    const a = deps();
    expect(await runCli(["--issues", "apply"], {}, a.d, base)).toBe(3);
    expect(a.err.join("")).toContain("only runs inside GitHub Actions");
    const b = deps();
    expect(await runCli(["--issues", "apply"], { GITHUB_ACTIONS: "true" }, b.d, base)).toBe(3);
    expect(b.err.join("")).toContain("GITHUB_TOKEN");
    const f = fakeChain({ now: NOW, solanaError: "down" });
    const log: string[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      log.push(`${init.method} ${url.replace("https://api.github.com/repos/o/r", "")}`);
      return init.method === "GET" ? json([]) : json({}, 201);
    }) as unknown as typeof fetch;
    const c = deps({ transport: f.transport, fetchImpl });
    expect(await runCli(["--profile", "solana", "--issues", "apply"], { GITHUB_ACTIONS: "true", GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "5", GITHUB_SERVER_URL: "https://github.com" }, c.d, base)).toBe(2);
    expect(log).toEqual(["GET /issues?state=open&labels=cre-monitor&per_page=100", "POST /issues"]);
  });

  it("an issue API failure is reported but never changes the monitor's exit code", async () => {
    const f = fakeChain({ now: NOW, solanaError: "down" });
    const fetchImpl = (async () => json({}, 500)) as unknown as typeof fetch;
    const { d, err } = deps({ transport: f.transport, fetchImpl });
    expect(await runCli(["--profile", "solana", "--issues", "apply"], { GITHUB_ACTIONS: "true", GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r" }, d, base)).toBe(2);
    expect(err.join("")).toContain("issue handling failed");
  });

  it("harness errors exit 3: bad flag, missing profile in config, unreadable file", async () => {
    expect(await runCli(["--nope"], {}, deps().d, base)).toBe(3);
    expect(await runCli(["--profile", "solana", "--config-solana", here("./config.sepolia.json")], {}, deps().d, base)).toBe(3);
    expect(await runCli(["--profile", "solana", "--config-solana", "/nonexistent.json"], {}, deps().d, base)).toBe(3);
  });

  it("--help prints usage and exits 0", async () => {
    const { d, out } = deps();
    expect(await runCli(["--help"], {}, d, base)).toBe(0);
    expect(out.join("")).toContain("monitor:live");
  });
});

// ----------------------------------------------------------------------------- v2 profile (sepoliaV2)

describe("sepoliaV2 profile in the live harness and CLI", () => {
  it("healthy: exit 0 even though two informational testnet findings are failing; they stay visible", async () => {
    const f = fakeChain({ now: NOW });
    const env = await runLive({ sepoliaV2: cfgs.sepoliaV2 }, f.transport, { now: clock });
    expect(env.exitCode).toBe(0);
    expect(env.severity).toBe("ok");
    expect(env.summary).toBe("PASS: 31/31 checks passed across sepoliaV2");
    const p = env.profiles.sepoliaV2!;
    expect(p.checks.filter((c) => c.status === "fail").map((c) => c.name)).toEqual(["v2-timelock-min-delay", "v2-temp-signers"]);
    expect(p.failedChecks).toEqual([]);
    expect(toMarkdown(env)).toContain("[informational] TL48 minDelay is 60s on-chain");
    // one read for the v2 checks plus one isolated Agent 2 keeper read (16 sub-calls), both at the configured block tag
    expect(f.seen).toHaveLength(2);
    expect(f.seen[0]).toMatchObject({ chain: "ethereum-testnet-sepolia-base-1", block: "latest" });
    expect(f.seen[1]).toMatchObject({ chain: "ethereum-testnet-sepolia-base-1", block: "latest", subcalls: 16 });
    // the live 9 Dec state: nothing due (no debt to book, TestnetVault rejects reportVaultIdle, no tendTrigger)
    expect((p as { keeper?: { summary: string } }).keeper?.summary).toBe("keeper v2: nothing due, 3 skipped (reportStrategy NOTHING_TO_BOOK, reportVaultIdle NOTHING_TO_BOOK, tend TEND_UNSUPPORTED)");
  });

  it("a stale feed (hook cutoff passed) is critical, exit 2, and names the check", async () => {
    const { withV2, liveV2State } = await import("./fixtures.v2");
    const f = fakeChain({ now: NOW, v2: withV2({ feed: { ageSeconds: 90_001 } }, liveV2State(NOW)) });
    const env = await runLive({ sepoliaV2: cfgs.sepoliaV2 }, f.transport, { now: clock });
    expect(env.exitCode).toBe(2);
    expect(env.profiles.sepoliaV2!.failedChecks).toContain("v2-hook-price-ok");
  });

  it("an unreachable chain is a critical report, not a crash", async () => {
    const f = fakeChain({ now: NOW, down: { "ethereum-testnet-sepolia-base-1": "all 3 RPC endpoint(s) failed for ethereum-testnet-sepolia-base-1" } });
    const env = await runLive({ sepoliaV2: cfgs.sepoliaV2 }, f.transport, { now: clock });
    expect(env.exitCode).toBe(2);
    expect(env.profiles.sepoliaV2!.checks.some((c) => c.detail.includes("multicall failed: all 3 RPC endpoint(s) failed"))).toBe(true);
  });

  it("informational-only failures never open an issue (real v2 report); a real failure does, under its own key", async () => {
    const real = await runLive({ sepoliaV2: cfgs.sepoliaV2 }, fakeChain({ now: NOW }).transport, { now: clock });
    expect(real.profiles.sepoliaV2!.checks.some((c) => c.status === "fail")).toBe(true); // informational findings present
    const healthy = planIssues(real, []);
    expect(healthy.find((a) => a.profile === "sepoliaV2")).toMatchObject({ type: "noop", reason: "healthy, no open issue" });
    const bad = planIssues(envelope({ sepoliaV2: { severity: "critical", failed: ["v2-hook-price-ok"] } }), []);
    expect(bad.find((a) => a.profile === "sepoliaV2")!.type).toBe("create");
    expect(alertKey("sepoliaV2")).toBe("cre-monitor:sepoliaV2");
    expect(markerFor("sepoliaV2")).toContain("cre-monitor:sepoliaV2");
  });

  it("CLI: --profile sepoliaV2 runs only v2 and prints its summary; --config-sepoliaV2 failure injection exits 2 with a dry-run issue", async () => {
    const a = deps();
    expect(await runCli(["--profile", "sepoliaV2"], {}, a.d, base)).toBe(0);
    expect(a.out.join("")).toContain("PASS: 31/31 checks passed across sepoliaV2");
    const liveManifest = readFileSync(here("../../contracts/deployments/base-sepolia.v2.json"), "utf8");
    const bad = JSON.parse(JSON.stringify(sepoliaV2Json));
    bad.sepoliaV2.hook.expectTestnetProfile = false; // hydrate overlays addresses; this policy flag is not in the manifest
    const b = deps({
      readText: (p) => (p === "/tmp/bad-v2.json" ? JSON.stringify(bad) : p.endsWith("base-sepolia.v2.redeploy.json") ? liveManifest : readFileSync(p, "utf8")),
    });
    const code = await runCli(["--profile", "sepoliaV2", "--config-sepoliaV2", "/tmp/bad-v2.json", "--issues", "dry-run"], { GITHUB_REPOSITORY: "KevinM222/veriyield" }, b.d, base);
    expect(code).toBe(2);
    const text = b.out.join("");
    expect(text).toContain("[FAIL] v2-hook-feed-wiring");
    expect(text).toContain("ISSUES (dry-run: nothing was sent). sepoliaV2=create");
  });

  it("parseArgs accepts the profile name and its config flag", () => {
    expect(parseArgs(["--profile", "sepolia,sepoliaV2"]).profiles).toEqual(["sepolia", "sepoliaV2"]);
    expect(parseArgs(["--config-sepoliaV2", "/x.json"]).configs.sepoliaV2).toBe("/x.json");
    expect(() => parseArgs(["--profile", "v2"])).toThrow("unknown profile");
  });
});
