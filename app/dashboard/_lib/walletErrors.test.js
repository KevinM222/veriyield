import { describe, expect, it } from "vitest";
import {
  WALLET_BAD_AMOUNT,
  WALLET_CHAIN_MISMATCH,
  WALLET_CHAIN_NOT_ADDED,
  WALLET_FAILED,
  WALLET_SWITCH_NOT_APPROVED,
  WALLET_FUNDS,
  WALLET_PAUSED,
  WALLET_REJECTED,
  WALLET_RPC,
  WALLET_TOO_MUCH_LOSS,
  humanizeWalletError,
} from "./statusCopy";
import {
  CHAIN_ACCOUNT_MISMATCH_MESSAGE,
  WITHDRAW_REVERT_HINT,
  txFailureMessage,
  withdrawFailureMessage,
} from "./vaultActions";

describe("humanizeWalletError", () => {
  it("maps rejection, gas, chain mismatch, timeout, BadAmount, and pause without raw hex", () => {
    const rejected = humanizeWalletError({
      name: "UserRejectedRequestError",
      shortMessage: "User rejected the request.",
      cause: { code: 4001, message: "0xdead" },
    });
    expect(rejected).toBe(WALLET_REJECTED);
    expect(rejected).not.toMatch(/0x|User rejected/i);

    const gas = humanizeWalletError({ message: "insufficient funds for gas * price + value" });
    expect(gas).toBe(WALLET_FUNDS);
    expect(gas).not.toMatch(/gas \*|0x/);

    expect(humanizeWalletError({ name: "ConnectorChainMismatchError", message: "chain mismatch" }))
      .toBe(WALLET_CHAIN_MISMATCH);
    expect(WALLET_CHAIN_MISMATCH).toBe(CHAIN_ACCOUNT_MISMATCH_MESSAGE);

    const timeout = humanizeWalletError({ message: "request timed out", details: "https://rpc.example/0xabc" });
    expect(timeout).toBe(WALLET_RPC);
    expect(timeout).not.toMatch(/https:|0x|timed out/i);

    const rounded = humanizeWalletError({ message: "execution reverted: BadAmount()" });
    expect(rounded).toBe(WALLET_BAD_AMOUNT);
    expect(rounded).toMatch(/rounding/);
    expect(rounded).toMatch(/100 bps/);
    expect(rounded).not.toMatch(/0x/);

    expect(humanizeWalletError({ message: "execution reverted: EnforcedPause()" })).toBe(WALLET_PAUSED);
    expect(humanizeWalletError({ shortMessage: "execution reverted", message: "0x08c379a0" })).toBe(WALLET_FAILED);
  });

  it("does not treat an unrecognized chain as a user rejection", () => {
    const unrecognized = humanizeWalletError({
      name: "UserRejectedRequestError",
      shortMessage: "User rejected the request.",
      message: "Unrecognized chain ID",
      code: 4902,
    });
    expect(unrecognized).toBe(WALLET_CHAIN_NOT_ADDED);
    expect(unrecognized).not.toBe(WALLET_REJECTED);
    expect(unrecognized).toMatch(/84532/);

    const added = humanizeWalletError({
      name: "UserRejectedRequestError",
      shortMessage: "User rejected the request.",
      details: "Missing or invalid. request() method: wallet_addEthereumChain",
    });
    expect(added).toBe(WALLET_SWITCH_NOT_APPROVED);
    expect(added).not.toBe(WALLET_REJECTED);

    expect(humanizeWalletError({ code: 4001, message: "User rejected the request." })).toBe(WALLET_REJECTED);
  });

  it("does not treat an unrelated 4902 as an unrecognized chain", () => {
    expect(humanizeWalletError({ message: "budget code 4902 was unrelated" })).toBe(WALLET_FAILED);
    expect(humanizeWalletError({ code: 14902, message: "numeric 14902" })).toBe(WALLET_FAILED);
    expect(humanizeWalletError({ message: "overflow 49021" })).toBe(WALLET_FAILED);
    expect(humanizeWalletError({
      code: 4902,
      message: "User rejected the request.",
    })).toBe(WALLET_CHAIN_NOT_ADDED);
    expect(humanizeWalletError({
      message: "Unrecognized chain id",
      cause: { details: "see note 4902" },
    })).toBe(WALLET_CHAIN_NOT_ADDED);
  });

  it("names TooMuchLoss the way it names BadAmount", () => {
    const named = humanizeWalletError({ message: "execution reverted: TooMuchLoss()" });
    expect(named).toBe(WALLET_TOO_MUCH_LOSS);
    expect(named).toMatch(/TooMuchLoss/);
    expect(named).toMatch(/0 bps/);
    expect(named).toMatch(/10 bps/);
    expect(named).not.toMatch(/0x/);
    expect(txFailureMessage({ message: "execution reverted: TooMuchLoss()" })).toBe(WALLET_TOO_MUCH_LOSS);
    expect(withdrawFailureMessage({ message: "execution reverted: TooMuchLoss()" })).toBe(WALLET_TOO_MUCH_LOSS);
  });

  it("stays the source for flow errors, with unnamed reverts on the existing flow string", () => {
    expect(txFailureMessage({ message: "execution reverted" })).toBe("Transaction failed.");
    expect(txFailureMessage({ code: 4001 })).toBe(WALLET_REJECTED);
    expect(txFailureMessage({ message: "chain mismatch" })).toBe(CHAIN_ACCOUNT_MISMATCH_MESSAGE);
    expect(txFailureMessage({ message: "execution reverted: BadAmount()" })).toBe(WALLET_BAD_AMOUNT);
    expect(txFailureMessage({ message: "insufficient funds for gas * price + value" })).toBe(WALLET_FUNDS);
    expect(txFailureMessage({ message: "request timed out" })).toBe(WALLET_RPC);
    expect(withdrawFailureMessage({ message: "execution reverted" }))
      .toBe(`Transaction failed. ${WITHDRAW_REVERT_HINT}`);
    expect(withdrawFailureMessage({ message: "execution reverted: BadAmount()" })).toBe(WALLET_BAD_AMOUNT);
    expect(withdrawFailureMessage({ code: 4001 })).toBe(WALLET_REJECTED);
    expect(withdrawFailureMessage({ message: "insufficient funds for gas" })).toBe(WALLET_FUNDS);
  });
});
