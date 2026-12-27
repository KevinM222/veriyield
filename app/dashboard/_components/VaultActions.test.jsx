// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  writes: [],
  receipts: new Map(),
  receiptCalls: [],
  holdRefresh: false,
  holdBudget: 0,
  refreshWaiters: [],
}));

function mockRefetch() {
  if (!mocks.holdRefresh || mocks.holdBudget <= 0) return Promise.resolve();
  mocks.holdBudget -= 1;
  return new Promise((resolve) => {
    mocks.refreshWaiters.push(resolve);
  });
}

vi.mock("wagmi", () => ({
  usePublicClient: () => ({
    waitForTransactionReceipt: ({ hash }) => {
      mocks.receiptCalls.push(hash);
      return new Promise((resolve, reject) => {
        mocks.receipts.set(hash.toLowerCase(), { resolve, reject });
      });
    },
  }),
  useWriteContract: () => ({
    writeContractAsync: (request) => new Promise((resolve, reject) => {
      mocks.writes.push({ request, resolve, reject });
    }),
  }),
  useReadContracts: ({ contracts }) => {
    const list = contracts || [];
    if (list.some((c) => c.functionName === "convertToAssets")) {
      return { data: [{ status: "success", result: 2_000_000n }], refetch: mockRefetch, isError: false, isPlaceholderData: false };
    }
    if (!list.length) {
      return { data: undefined, refetch: mockRefetch, isError: false, isPlaceholderData: false };
    }
    const values = [5_000_000_000n, 10n ** 30n, 2_000_000n, 5_000_000_000n, 2_000_000n, 2_000_000n];
    return {
      data: values.map((result) => ({ status: "success", result })),
      refetch: mockRefetch,
      isError: false,
      isPlaceholderData: false,
    };
  },
}));

vi.mock("../_hooks/useDepositLimitReason", () => ({
  useDepositLimitReason: () => null,
}));

const { VaultActions } = await import("./VaultActions");

const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";
const HASH_A = "0x" + "aa".repeat(32);
const HASH_B = "0x" + "bb".repeat(32);
const HASH_OTHER = "0x" + "cc".repeat(32);
const TIMEOUT = 100_000;

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
}

async function advance(ms) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await flush();
}

function props(address = A) {
  return { chainId: 84532, address, isConnected: true };
}

function mount(address = A) {
  return render(createElement(VaultActions, props(address)));
}

function button(name) {
  return screen.getAllByRole("button").filter((b) => !b.hasAttribute("aria-pressed")).find((b) => b.textContent.trim() === name || b.textContent.trim().startsWith(name));
}

// While pending, a submit button shows its pending label instead of its name.
// Deposit and Withdraw forms sit behind the Deposit | Withdraw tabs; open the
// tab that holds the field before looking for it.
function fieldInput(placeholder) {
  if (!screen.queryByPlaceholderText(placeholder)) {
    const tab = placeholder === "USDC amount" ? "deposit" : "withdraw";
    const button = [...document.querySelectorAll('[aria-label="Vault action"] button')]
      .find((node) => node.textContent.trim() === (tab === "deposit" ? "Deposit" : "Withdraw"));
    if (button) fireEvent.click(button);
  }
  return screen.getByPlaceholderText(placeholder);
}

function submitButton(placeholder) {
  return fieldInput(placeholder).closest("div").querySelector("button[aria-busy]");
}

function retryButton() {
  return screen.queryAllByRole("button").find((b) => b.textContent.trim() === "Retry") || null;
}

async function typeInto(placeholder, value) {
  const input = fieldInput(placeholder);
  await act(async () => {
    fireEvent.change(input, { target: { value } });
  });
}

async function click(el) {
  await act(async () => {
    fireEvent.click(el);
  });
  await flush();
}

async function startWithdraw(amount = "1") {
  await typeInto("USDC assets", amount);
  await click(submitButton("USDC assets"));
}

async function startDeposit(amount = "1") {
  await typeInto("USDC amount", amount);
  await click(submitButton("USDC amount"));
}

async function stallWithdraw() {
  await startWithdraw("1");
  expect(mocks.writes.length).toBe(1);
  await advance(TIMEOUT + 10);
  expect(screen.getByText("No response from your wallet.")).toBeTruthy();
  expect(retryButton()).toBeTruthy();
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.writes.length = 0;
  mocks.receipts.clear();
  mocks.receiptCalls.length = 0;
  mocks.holdRefresh = false;
  mocks.refreshWaiters.length = 0;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("VaultActions wallet timeout and Retry", () => {
  it("blocks a new action while the panel is stalled", async () => {
    mount();
    await flush();
    await stallWithdraw();
    expect(button("Withdraw").disabled).toBe(true);
    await startWithdraw("1");
    await startDeposit("1");
    expect(mocks.writes.length).toBe(1);
  });

  it("blocks a new action while stalled after a receipt timeout, when no phase is set", async () => {
    mount();
    await flush();
    await stallWithdraw();
    await act(async () => {
      mocks.writes[0].resolve(HASH_A);
    });
    await flush();
    await advance(TIMEOUT + 10);
    expect(screen.getByText("The transaction is not confirmed yet.")).toBeTruthy();
    expect(submitButton("USDC amount").disabled).toBe(true);
    // Type first, then enable the disabled buttons and click, so the
    // component's own stalled guard is what decides whether a send happens.
    await typeInto("USDC amount", "1");
    await typeInto("USDC assets", "1");
    // The buttons stay disabled while stalled; the React onClick below reaches
    // the component's own stalled guard without changing the DOM by hand.
    // React ignores clicks on a button it rendered disabled, so call the
    // button's own click handler to reach the component guard.
    for (const placeholder of ["USDC amount", "USDC assets"]) {
      const el = submitButton(placeholder);
      const key = Object.keys(el).find((k) => k.startsWith("__reactProps"));
      await act(async () => {
        el[key].onClick({ preventDefault() {}, stopPropagation() {} });
      });
      await flush();
    }
    expect(mocks.writes.length).toBe(1);
  });

  it("I-1: while stalled, the inline Retry and the no-response message stay visible on the Withdraw tab and the Deposit tab", async () => {
    mount();
    await flush();
    await stallWithdraw();
    const tabButton = (name) => [...document.querySelectorAll('[aria-label="Vault action"] button')]
      .find((node) => node.textContent.trim() === name);
    for (const name of ["Withdraw", "Deposit", "Withdraw"]) {
      await click(tabButton(name));
      expect(tabButton(name).getAttribute("aria-pressed")).toBe("true");
      const message = screen.getByText("No response from your wallet.");
      expect(message).toBeTruthy();
      expect(message.closest("details")).toBeNull();
      const retries = screen.getAllByRole("button").filter((b) => b.textContent.trim() === "Retry");
      expect(retries.length).toBeGreaterThan(0);
      expect(retries.some((b) => !b.closest("details"))).toBe(true);
    }
    expect(mocks.writes.length).toBe(1);
  });

  it("Retry keeps waiting on the open wallet request and never resends", async () => {
    mount();
    await flush();
    await stallWithdraw();
    await click(retryButton());
    await advance(TIMEOUT + 10);
    expect(mocks.writes.length).toBe(1);
    expect(screen.getByText("No response from your wallet.")).toBeTruthy();
    await click(retryButton());
    expect(mocks.writes.length).toBe(1);
  });

  it("clears the stalled flow when the account changes", async () => {
    const view = mount(A);
    await flush();
    await stallWithdraw();
    expect(submitButton("USDC assets").disabled).toBe(true);
    await act(async () => {
      view.rerender(createElement(VaultActions, props(B)));
    });
    await flush();
    expect(submitButton("USDC assets").disabled).toBe(false);
    expect(screen.queryByText("No response from your wallet.")).toBeNull();
  });

  it("M-1: A's late wallet answer after Retry does not disturb B's open deposit", async () => {
    const view = mount(A);
    await flush();
    await stallWithdraw();
    await click(retryButton());
    // Switch to B. The stalled A flow is dropped.
    await act(async () => {
      view.rerender(createElement(VaultActions, props(B)));
    });
    await flush();
    await startDeposit("1");
    expect(mocks.writes.length).toBe(2);
    expect(submitButton("USDC amount").disabled).toBe(true);

    // A's wallet finally answers with a hash.
    await act(async () => {
      mocks.writes[0].resolve(HASH_A);
    });
    await flush();
    expect(mocks.receiptCalls.map((h) => h.toLowerCase())).not.toContain(HASH_A);
    expect(screen.getByPlaceholderText("USDC amount").value).toBe("1");
    expect(submitButton("USDC amount").disabled).toBe(true);
    await startDeposit("1");
    expect(mocks.writes.length).toBe(2);
  });

  it("M-1: A's late wallet rejection after Retry does not unblock B's open deposit", async () => {
    const view = mount(A);
    await flush();
    await stallWithdraw();
    await click(retryButton());
    await act(async () => {
      view.rerender(createElement(VaultActions, props(B)));
    });
    await flush();
    await startDeposit("1");
    expect(mocks.writes.length).toBe(2);
    await act(async () => {
      mocks.writes[0].reject(Object.assign(new Error("User rejected"), { code: 4001 }));
    });
    await flush();
    expect(submitButton("USDC amount").disabled).toBe(true);
    await startDeposit("1");
    expect(mocks.writes.length).toBe(2);
  });

  it("adopts a late hash from the same flow and tracks its receipt", async () => {
    mount();
    await flush();
    await stallWithdraw();
    await act(async () => {
      mocks.writes[0].resolve(HASH_A);
    });
    await flush();
    expect(mocks.receiptCalls.map((h) => h.toLowerCase())).toContain(HASH_A);
    await act(async () => {
      mocks.receipts.get(HASH_A).resolve({ status: "success", transactionHash: HASH_A });
    });
    await flush();
    expect(screen.getByText("Withdrawal confirmed.")).toBeTruthy();
    expect(mocks.writes.length).toBe(1);
  });

  it("ignores a late hash from a flow dropped by an account change", async () => {
    const view = mount(A);
    await flush();
    await stallWithdraw();
    await act(async () => {
      view.rerender(createElement(VaultActions, props(B)));
    });
    await flush();
    await startDeposit("1");
    expect(mocks.writes.length).toBe(2);
    await act(async () => {
      mocks.writes[0].resolve(HASH_A);
    });
    await flush();
    expect(mocks.receiptCalls.map((h) => h.toLowerCase())).not.toContain(HASH_A);
    expect(screen.queryByText("Withdrawal confirmed.")).toBeNull();
    expect(submitButton("USDC amount").disabled).toBe(true);
  });

  it("does not adopt a late answer that is not a transaction hash", async () => {
    mount();
    await flush();
    await stallWithdraw();
    await act(async () => {
      mocks.writes[0].resolve("not-a-hash");
    });
    await flush();
    expect(mocks.receiptCalls.length).toBe(0);
    expect(screen.queryByText("Withdrawal confirmed.")).toBeNull();
  });

  it("shows a reverted receipt as a failure, not as stalled", async () => {
    mount();
    await flush();
    await stallWithdraw();
    await act(async () => {
      mocks.writes[0].resolve(HASH_A);
    });
    await flush();
    await act(async () => {
      mocks.receipts.get(HASH_A).resolve({ status: "reverted", transactionHash: HASH_A });
    });
    await flush();
    expect(screen.getByText("Transaction failed.")).toBeTruthy();
    expect(submitButton("USDC assets").disabled).toBe(false);
    expect(retryButton()).toBeTruthy();
  });

  it("does not confirm a receipt for a different hash", async () => {
    mount();
    await flush();
    await stallWithdraw();
    await act(async () => {
      mocks.writes[0].resolve(HASH_A);
    });
    await flush();
    await act(async () => {
      mocks.receipts.get(HASH_A).resolve({ status: "success", transactionHash: HASH_OTHER });
    });
    await flush();
    expect(screen.queryByText("Withdrawal confirmed.")).toBeNull();
    expect(screen.getByText("Transaction was replaced and was not confirmed.")).toBeTruthy();
  });

  it("Retry on a tracked receipt re-checks it without sending", async () => {
    mount();
    await flush();
    await stallWithdraw();
    await act(async () => {
      mocks.writes[0].resolve(HASH_A);
    });
    await flush();
    await advance(TIMEOUT + 10);
    expect(screen.getByText("The transaction is not confirmed yet.")).toBeTruthy();
    const before = mocks.receiptCalls.length;
    await click(retryButton());
    expect(mocks.receiptCalls.length).toBe(before + 1);
    expect(mocks.writes.length).toBe(1);
    await act(async () => {
      mocks.receipts.get(HASH_A).resolve({ status: "success", transactionHash: HASH_A });
    });
    await flush();
    expect(screen.getByText("Withdrawal confirmed.")).toBeTruthy();
  });

  it("M-1b: A settling after refreshReads does not clear B's stalled slot, so B sends once", async () => {
    const view = mount(A);
    await flush();
    // A withdraw stalls with no wallet answer, then A's hash arrives late.
    await stallWithdraw();
    await act(async () => {
      mocks.writes[0].resolve(HASH_A);
    });
    await flush();
    expect(mocks.receiptCalls.map((h) => h.toLowerCase())).toContain(HASH_A);

    // A's receipt arrives and A starts refreshing reads. Hold only that refresh.
    mocks.holdRefresh = true;
    mocks.holdBudget = 2;
    await act(async () => {
      mocks.receipts.get(HASH_A).resolve({ status: "success", transactionHash: HASH_A });
    });
    await flush();
    expect(mocks.refreshWaiters.length).toBe(2);

    // While A's refresh is open, switch to B. B withdraws and its wallet never answers.
    await act(async () => {
      view.rerender(createElement(VaultActions, props(B)));
    });
    await flush();
    await startWithdraw("1");
    expect(mocks.writes.length).toBe(2);
    expect(mocks.writes[1].request.account).toBe(B);
    await advance(TIMEOUT + 10);
    expect(screen.getByText("No response from your wallet.")).toBeTruthy();
    expect(submitButton("USDC assets").disabled).toBe(true);

    // Now let A's refresh finish. A must not touch B's stalled flow.
    mocks.holdRefresh = false;
    await act(async () => {
      for (const resolve of mocks.refreshWaiters.splice(0)) resolve();
    });
    await flush();
    expect(screen.getByText("No response from your wallet.")).toBeTruthy();
    expect(screen.queryByText("Withdrawal confirmed.")).toBeNull();
    expect(submitButton("USDC assets").disabled).toBe(true);
    expect(retryButton()).toBeTruthy();

    // Retry on B keeps waiting on B's open wallet request and never resends.
    await click(retryButton());
    expect(mocks.writes.length).toBe(2);
    await advance(TIMEOUT + 10);
    expect(mocks.writes.length).toBe(2);

    // B's wallet answers late with its own hash. It is adopted and tracked.
    await act(async () => {
      mocks.writes[1].resolve(HASH_B);
    });
    await flush();
    expect(mocks.receiptCalls.map((h) => h.toLowerCase())).toContain(HASH_B);
    await act(async () => {
      mocks.receipts.get(HASH_B).resolve({ status: "success", transactionHash: HASH_B });
    });
    await flush();
    expect(screen.getByText("Withdrawal confirmed.")).toBeTruthy();
    expect(mocks.writes.filter((w) => w.request.account === B).length).toBe(1);
  });

});
