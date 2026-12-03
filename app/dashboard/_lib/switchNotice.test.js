import { describe, expect, it } from "vitest";
import { WALLET_CHAIN_NOT_ADDED, WALLET_SWITCH_NOT_APPROVED } from "./statusCopy";
import {
  SWITCH_APPROVE_HINT,
  SWITCH_CANCELLED,
  SWITCH_CHECK_WALLET,
  SWITCH_WAIT_MS,
  isSwitchMutation,
  reduceSwitchNotice,
  switchFailureCopy,
} from "./switchNotice";

const idle = { phase: "idle", text: "", started: 0 };

describe("switch notice", () => {
  it("shows Check your wallet immediately and the approve hint after 10 seconds", () => {
    const pending = reduceSwitchNotice(idle, { type: "begin", now: 1_000 });
    expect(pending.text).toBe(SWITCH_CHECK_WALLET);
    expect(reduceSwitchNotice(pending, { type: "tick", now: 1_000 + SWITCH_WAIT_MS - 1 }).text).toBe(SWITCH_CHECK_WALLET);
    const slow = reduceSwitchNotice(pending, { type: "tick", now: 1_000 + SWITCH_WAIT_MS });
    expect(slow.text).toBe(`${SWITCH_CHECK_WALLET} ${SWITCH_APPROVE_HINT}`);
    expect(reduceSwitchNotice(slow, { type: "success" })).toEqual(idle);
  });

  it("uses a calm cancellation, the chain id for 4902, and the testnet hint otherwise", () => {
    expect(switchFailureCopy({ code: 4001, message: "User rejected the request." })).toBe(SWITCH_CANCELLED);
    expect(switchFailureCopy({
      name: "UserRejectedRequestError",
      shortMessage: "User rejected the request.",
      code: 4902,
      message: "Unrecognized chain",
    })).toBe(WALLET_CHAIN_NOT_ADDED);
    expect(switchFailureCopy({
      name: "UserRejectedRequestError",
      shortMessage: "User rejected the request.",
      details: "Missing or invalid. request() method: wallet_addEthereumChain",
    })).toBe(WALLET_SWITCH_NOT_APPROVED);
    expect(isSwitchMutation({ options: { mutationKey: ["switchChain"] } })).toBe(true);
    expect(isSwitchMutation({ options: { mutationKey: ["writeContract"] } })).toBe(false);
  });

  it("clears a stale Switch cancelled notice when the wallet changes chain itself", () => {
    const cancelled = reduceSwitchNotice(idle, { type: "error", error: { code: 4001, message: "User rejected the request." } });
    expect(cancelled.text).toBe(SWITCH_CANCELLED);
    expect(reduceSwitchNotice(cancelled, { type: "externalChain" })).toEqual(idle);
    const pending = reduceSwitchNotice(idle, { type: "begin", now: 1_000 });
    expect(reduceSwitchNotice(pending, { type: "externalChain" })).toBe(pending);
    const added = reduceSwitchNotice(idle, { type: "error", error: { code: 4902, message: "Unrecognized chain" } });
    expect(reduceSwitchNotice(added, { type: "externalChain" }).text).toBe(WALLET_CHAIN_NOT_ADDED);
  });
});
