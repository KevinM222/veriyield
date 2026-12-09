import { describe, expect, it } from "vitest";
import { discoverKeeper } from "./readKeeper";

const GUARD = "0xc0ce57d45b5028fa982ddd9683069f5830b711e5";
const VAULT = "0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2";
const KEEPER = "0x1111111111111111111111111111111111111111";
const EOA = "0x269ff19bf193af132ce31f906c94febb25383a4c";
const OTHER = "0x2222222222222222222222222222222222222222";

function clientFor({ logs = [], code = {}, vaultOf = {}, allowed = {}, lastMove = {}, head = 100n, failLogs = false } = {}) {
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
      if (functionName === "lastMove") return lastMove[who] ?? 0n;
      throw new Error(`unexpected ${functionName}`);
    },
  };
}

const gate = { allocatorGuard: GUARD, vault: VAULT };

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
      lastMove: { [KEEPER.toLowerCase()]: 0n },
    }), gate);
    expect(idle).toEqual({ status: "registered", address: KEEPER, lastMove: 0n });

    const moved = await discoverKeeper(clientFor({
      logs: [{ blockNumber: 40n, args: { who: KEEPER, ok: true } }],
      code: { [KEEPER.toLowerCase()]: "0x6000" },
      vaultOf: { [KEEPER.toLowerCase()]: VAULT },
      allowed: { [KEEPER.toLowerCase()]: true },
      lastMove: { [KEEPER.toLowerCase()]: 1_700_000_000n },
    }), gate);
    expect(moved.lastMove).toBe(1_700_000_000n);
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
});
