import { describe, expect, it } from "vitest";
import { discoverKeeper, knownKeepersFor } from "./readKeeper";

const GUARD = "0xc0ce57d45b5028fa982ddd9683069f5830b711e5";
const VAULT = "0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2";
const KEEPER = "0x1111111111111111111111111111111111111111";
const STRATEGY = "0x901a7b8633e3d5b90781bb80e4ed6f5ecef7ebfd";
const EOA = "0x269ff19bf193af132ce31f906c94febb25383a4c";
const OTHER = "0x2222222222222222222222222222222222222222";

function clientFor({
  logs = [],
  code = {},
  vaultOf = {},
  allowed = {},
  lastMove = {},
  head = 100n,
  failLogs = false,
  onLastMove,
} = {}) {
  return {
    async getBlockNumber() {
      return head;
    },
    async getLogs() {
      if (failLogs) throw new Error("range limited");
      return logs;
    },
    async getBytecode({ address }) {
      return code[address.toLowerCase()] ?? "0x";
    },
    async readContract({ address, functionName, args }) {
      const who = (args?.[0] || address).toLowerCase();
      if (functionName === "vault") return vaultOf[address.toLowerCase()];
      if (functionName === "allocators") return Boolean(allowed[who]);
      if (functionName === "lastMove") {
        if (onLastMove) onLastMove(args?.[0]);
        return lastMove[who] ?? 0n;
      }
      throw new Error(`unexpected ${functionName}`);
    },
  };
}

const gate = { allocatorGuard: GUARD, vault: VAULT, strategy: STRATEGY };

describe("discoverKeeper", () => {
  it("returns none when the log window has no keeper grant", async () => {
    const found = await discoverKeeper(clientFor(), gate);
    expect(found).toEqual({ status: "none" });
  });

  it("skips an allocator with no code and a contract wired to another vault", async () => {
    const found = await discoverKeeper(clientFor({
      logs: [
        { blockNumber: 90n, args: { who: EOA, ok: true } },
        { blockNumber: 80n, args: { who: OTHER, ok: true } },
      ],
      code: { [OTHER.toLowerCase()]: "0x6000" },
      vaultOf: { [OTHER.toLowerCase()]: "0x3333333333333333333333333333333333333333" },
      allowed: { [OTHER.toLowerCase()]: true },
    }), gate);
    expect(found).toEqual({ status: "none" });
  });

  it("reads a keeper from AllocatorSet, then its role and lastMove", async () => {
    const idle = await discoverKeeper(clientFor({
      logs: [
        { blockNumber: 10n, args: { who: EOA, ok: true } },
        { blockNumber: 40n, args: { who: KEEPER, ok: true } },
      ],
      code: { [KEEPER.toLowerCase()]: "0x6000" },
      vaultOf: { [KEEPER.toLowerCase()]: VAULT },
      allowed: { [KEEPER.toLowerCase()]: true, [EOA.toLowerCase()]: true },
      lastMove: { [KEEPER.toLowerCase()]: 99n, [STRATEGY.toLowerCase()]: 0n },
    }), gate);
    expect(idle).toEqual({ status: "registered", address: KEEPER, lastMove: 0n });

    const moved = await discoverKeeper(clientFor({
      logs: [{ blockNumber: 40n, args: { who: KEEPER, ok: true } }],
      code: { [KEEPER.toLowerCase()]: "0x6000" },
      vaultOf: { [KEEPER.toLowerCase()]: VAULT },
      allowed: { [KEEPER.toLowerCase()]: true },
      lastMove: { [KEEPER.toLowerCase()]: 1n, [STRATEGY.toLowerCase()]: 1_700_000_000n },
    }), gate);
    expect(moved.lastMove).toBe(1_700_000_000n);
  });

  it("reads lastMove for the strategy and fails if the keeper address is passed", async () => {
    const calls = [];
    const found = await discoverKeeper(clientFor({
      logs: [{ blockNumber: 40n, args: { who: KEEPER, ok: true } }],
      code: { [KEEPER.toLowerCase()]: "0x6000" },
      vaultOf: { [KEEPER.toLowerCase()]: VAULT },
      allowed: { [KEEPER.toLowerCase()]: true },
      lastMove: { [KEEPER.toLowerCase()]: 1n, [STRATEGY.toLowerCase()]: 1_796_261_116n },
      onLastMove: (address) => calls.push(address),
    }), gate);
    expect(found.lastMove).toBe(1_796_261_116n);
    expect(calls.map((address) => String(address).toLowerCase())).toEqual([STRATEGY.toLowerCase()]);
    expect(calls.map((address) => String(address).toLowerCase())).not.toContain(KEEPER.toLowerCase());
  });

  it("ignores a grant that was revoked and a keeper whose role read is false", async () => {
    const revoked = await discoverKeeper(clientFor({
      logs: [
        { blockNumber: 50n, args: { who: KEEPER, ok: false } },
        { blockNumber: 40n, args: { who: KEEPER, ok: true } },
      ],
      code: { [KEEPER.toLowerCase()]: "0x6000" },
      vaultOf: { [KEEPER.toLowerCase()]: VAULT },
      allowed: { [KEEPER.toLowerCase()]: true },
    }), gate);
    expect(revoked).toEqual({ status: "none" });

    const roleOff = await discoverKeeper(clientFor({
      logs: [{ blockNumber: 40n, args: { who: KEEPER, ok: true } }],
      code: { [KEEPER.toLowerCase()]: "0x6000" },
      vaultOf: { [KEEPER.toLowerCase()]: VAULT },
      allowed: { [KEEPER.toLowerCase()]: false },
    }), gate);
    expect(roleOff).toEqual({ status: "none" });
  });

  it("does not treat a failed log read as an empty registry", async () => {
    await expect(discoverKeeper(clientFor({ failLogs: true }), gate)).rejects.toThrow(/range/);
  });

  it("reports the known v1 keeper as registered when the log window misses its grant", async () => {
    const V1_KEEPER = "0x50fbcf3d2BF63C923b8f710A82AA919714B06513";
    expect(knownKeepersFor(gate)).toEqual([V1_KEEPER]);
    let logReads = 0;
    const client = clientFor({
      logs: [], // the ~18-day window no longer reaches the grant
      code: { [V1_KEEPER.toLowerCase()]: "0x6000" },
      vaultOf: { [V1_KEEPER.toLowerCase()]: VAULT },
      allowed: { [V1_KEEPER.toLowerCase()]: true },
      lastMove: { [STRATEGY.toLowerCase()]: 0n },
      head: 77_038_095n,
    });
    const inner = client.getLogs;
    client.getLogs = async (...args) => {
      logReads += 1;
      return inner(...args);
    };
    const found = await discoverKeeper(client, gate);
    expect(found).toEqual({ status: "registered", address: V1_KEEPER, lastMove: 0n });
    expect(logReads).toBe(0);
  });

  it("does not report the known keeper when its current role read is false", async () => {
    const V1_KEEPER = "0x50fbcf3d2BF63C923b8f710A82AA919714B06513";
    const found = await discoverKeeper(clientFor({
      logs: [],
      code: { [V1_KEEPER.toLowerCase()]: "0x6000" },
      vaultOf: { [V1_KEEPER.toLowerCase()]: VAULT },
      allowed: { [V1_KEEPER.toLowerCase()]: false },
    }), gate);
    expect(found).toEqual({ status: "none" });
  });
});
