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
const key = (address, chainId) => "veriyield.betaAck." + address.toLowerCase() + ":" + chainId;
const ack = () => screen.queryByTestId("beta-deposit-ack");
const checkbox = () => screen.getByRole("checkbox");

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_BETA_DISCLAIMER", "auto");
  window.localStorage.clear();
  mocks.writes.length = 0;
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("VaultActions beta acknowledgement per chain", () => {
  it("follows the connected chain and stores a separate acknowledgement for each wallet and chain", async () => {
    const view = render(createElement(VaultActions, props()));
    await flush();
    expect(ack()).toBeNull();

    view.rerender(createElement(VaultActions, { ...props(), chainId: 8453 }));
    await flush();
    expect(ack()).toBeTruthy();
    expect(checkbox().checked).toBe(false);
    await click(checkbox());
    expect(window.localStorage.getItem(key(A, 8453))).toBe("1");
    expect(window.localStorage.getItem(key(A, 84532))).toBeNull();
    expect(checkbox().checked).toBe(true);

    view.rerender(createElement(VaultActions, { ...props(), chainId: 10 }));
    await flush();
    expect(checkbox().checked).toBe(false);

    view.rerender(createElement(VaultActions, { ...props(B), chainId: 8453 }));
    await flush();
    expect(checkbox().checked).toBe(false);

    view.rerender(createElement(VaultActions, { ...props(), chainId: 8453 }));
    await flush();
    expect(checkbox().checked).toBe(true);

    view.rerender(createElement(VaultActions, props()));
    await flush();
    expect(ack()).toBeNull();
  });

  it("uses a mainnet vault manifest and gates only deposits", async () => {
    render(createElement(VaultActions, { ...props(), vaultManifest: { chainId: 8453 } }));
    await flush();
    expect(ack()).toBeTruthy();

    await startDeposit("1");
    expect(mocks.writes.length).toBe(0);
    expect(submitButton("USDC amount").disabled).toBe(true);

    await startWithdraw("1");
    expect(mocks.writes.length).toBe(1);
    expect(mocks.writes[0].request.functionName).toBe("withdraw");
  });

  it("enables deposits after acknowledging the vault manifest chain", async () => {
    render(createElement(VaultActions, { ...props(), vaultManifest: { chainId: 8453 } }));
    await flush();
    await click(checkbox());
    expect(window.localStorage.getItem(key(A, 8453))).toBe("1");
    await startDeposit("1");
    expect(mocks.writes.length).toBe(1);
    expect(mocks.writes[0].request.functionName).toBe("deposit");
  });

  it("does not gate withdraw or redeem when the connected chain requires acknowledgement", async () => {
    vi.stubEnv("NEXT_PUBLIC_BETA_DISCLAIMER", "off");
    const first = render(createElement(VaultActions, { ...props(), chainId: 8453 }));
    await flush();
    await typeInto("USDC assets", "1");
    const withdrawBefore = submitButton("USDC assets").outerHTML;
    const redeemBefore = [...document.querySelectorAll("button")]
      .filter((b) => /redeem/i.test(b.textContent))
      .map((b) => [b.textContent, b.disabled]);
    first.unmount();

    vi.stubEnv("NEXT_PUBLIC_BETA_DISCLAIMER", "auto");
    render(createElement(VaultActions, { ...props(), chainId: 8453 }));
    await flush();
    expect(ack()).toBeTruthy();
    await typeInto("USDC amount", "1");
    expect(submitButton("USDC amount").disabled).toBe(true);
    await typeInto("USDC assets", "1");
    expect(submitButton("USDC assets").outerHTML).toBe(withdrawBefore);
    expect([...document.querySelectorAll("button")]
      .filter((b) => /redeem/i.test(b.textContent))
      .map((b) => [b.textContent, b.disabled])).toEqual(redeemBefore);
  });

  it.each([undefined, null, "0x14a34"])("requires acknowledgement when the connected chain is unloaded or invalid (%s)", async (chainId) => {
    window.localStorage.setItem(key(A, 84532), "1");
    const view = render(createElement(VaultActions, { ...props(), chainId }));
    await flush();
    expect(ack()).toBeTruthy();
    expect(checkbox().checked).toBe(false);

    await startDeposit("1");
    expect(submitButton("USDC amount").disabled).toBe(true);
    expect(mocks.writes.length).toBe(0);

    await typeInto("USDC assets", "1");
    const withdrawWithAck = submitButton("USDC assets").outerHTML;
    const redeemWithAck = [...document.querySelectorAll("button")]
      .filter((b) => /redeem/i.test(b.textContent))
      .map((b) => [b.textContent, b.disabled]);

    vi.stubEnv("NEXT_PUBLIC_BETA_DISCLAIMER", "off");
    view.rerender(createElement(VaultActions, { ...props(), chainId }));
    await flush();
    expect(ack()).toBeNull();
    expect(submitButton("USDC assets").outerHTML).toBe(withdrawWithAck);
    expect([...document.querySelectorAll("button")]
      .filter((b) => /redeem/i.test(b.textContent))
      .map((b) => [b.textContent, b.disabled])).toEqual(redeemWithAck);

    vi.stubEnv("NEXT_PUBLIC_BETA_DISCLAIMER", "auto");
    view.rerender(createElement(VaultActions, props()));
    await flush();
    expect(ack()).toBeNull();
    expect(window.localStorage.getItem("veriyield.betaAck." + A + ":84532")).toBe("1");
  });
});
