import { describe, expect, it } from "vitest";
import { httpTransport } from "./live";

describe("httpTransport never lets a JSON-RPC answer be cached (VeriYield Security, 14 Dec 2026)", () => {
  it("sends every eth_call with cache: no-store, at the block tag it was given", async () => {
    const inits: RequestInit[] = [];
    const t = httpTransport({ rpcs: { c: ["https://rpc.example"] }, fetchImpl: (async (_u: string, init: RequestInit) => {
      inits.push(init);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x01" }), { status: 200 });
    }) as unknown as typeof fetch });
    await t.evmCall("c", "0x0000000000000000000000000000000000000001", "0x42cbb15c", "latest");
    expect(inits[0]!.cache).toBe("no-store");
    expect(JSON.parse(String(inits[0]!.body)).params[1]).toBe("latest");
  });

  it("blockHeader reads eth_getBlockByNumber(tag, false), no-store, and decodes number and timestamp", async () => {
    const bodies: { method: string; params: unknown[] }[] = [];
    const inits: RequestInit[] = [];
    const t = httpTransport({ rpcs: { c: ["https://rpc.example"] }, fetchImpl: (async (_u: string, init: RequestInit) => {
      inits.push(init);
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { number: "0x447ba3c", timestamp: "0x6b2f3a1e" } }), { status: 200 });
    }) as unknown as typeof fetch });
    const h = await t.blockHeader!("c", "latest");
    expect(h).toEqual({ number: 0x447ba3cn, timestamp: 0x6b2f3a1e });
    expect(bodies[0]).toMatchObject({ method: "eth_getBlockByNumber", params: ["latest", false] });
    expect(inits[0]!.cache).toBe("no-store");
  });

  it("blockHeader throws (never invents a head) when the RPC returns no block", async () => {
    const t = httpTransport({ rpcs: { c: ["https://rpc.example"] }, fetchImpl: (async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }), { status: 200 })) as unknown as typeof fetch });
    await expect(t.blockHeader!("c", "latest")).rejects.toThrow();
  });
});
