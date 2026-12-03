import {
  WALLET_CHAIN_NOT_ADDED,
  WALLET_REJECTED,
  WALLET_SWITCH_NOT_APPROVED,
  humanizeWalletError,
} from "./statusCopy";

export const SWITCH_CHECK_WALLET = "Check your wallet.";
export const SWITCH_APPROVE_HINT = "Approve the network switch in your wallet.";
export const SWITCH_CANCELLED = "Switch cancelled.";
export const SWITCH_WAIT_MS = 10_000;

const IDLE = { phase: "idle", text: "", started: 0 };

export function isSwitchMutation(mutation) {
  const key = mutation?.options?.mutationKey;
  return Array.isArray(key) && key[0] === "switchChain";
}

export function switchFailureCopy(error) {
  const text = humanizeWalletError(error);
  if (text === WALLET_CHAIN_NOT_ADDED || text === WALLET_SWITCH_NOT_APPROVED) return text;
  if (text === WALLET_REJECTED) return SWITCH_CANCELLED;
  return WALLET_SWITCH_NOT_APPROVED;
}

export function reduceSwitchNotice(state, event) {
  if (event.type === "begin") {
    return { phase: "pending", text: SWITCH_CHECK_WALLET, started: event.now };
  }
  if (event.type === "tick") {
    if (state.phase !== "pending") return state;
    if (event.now - state.started < SWITCH_WAIT_MS) return state;
    return {
      ...state,
      text: `${SWITCH_CHECK_WALLET} ${SWITCH_APPROVE_HINT}`,
    };
  }
  if (event.type === "success") return IDLE;
  if (event.type === "externalChain") {
    if (state.phase === "error" && state.text === SWITCH_CANCELLED) return IDLE;
    return state;
  }
  if (event.type === "error") {
    return { phase: "error", text: switchFailureCopy(event.error), started: 0 };
  }
  return state;
}

export function createSwitchNotice({
  now = () => Date.now(),
  schedule = setTimeout,
  cancel = clearTimeout,
} = {}) {
  let state = IDLE;
  let generation = 0;
  let timer = null;
  const listeners = new Set();

  function emit(next) {
    state = next;
    listeners.forEach((listener) => listener());
  }

  return {
    getState() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    begin() {
      if (timer) cancel(timer);
      const generationId = generation + 1;
      generation = generationId;
      const started = now();
      emit(reduceSwitchNotice(state, { type: "begin", now: started }));
      timer = schedule(() => {
        if (generation !== generationId) return;
        emit(reduceSwitchNotice(state, { type: "tick", now: now() }));
      }, SWITCH_WAIT_MS);
    },
    succeed() {
      generation += 1;
      if (timer) cancel(timer);
      timer = null;
      emit(reduceSwitchNotice(state, { type: "success" }));
    },
    fail(error) {
      generation += 1;
      if (timer) cancel(timer);
      timer = null;
      emit(reduceSwitchNotice(state, { type: "error", error }));
    },
    noteExternalChainChange() {
      const next = reduceSwitchNotice(state, { type: "externalChain" });
      if (next === state) return;
      generation += 1;
      if (timer) cancel(timer);
      timer = null;
      emit(next);
    },
  };
}

export const switchNotice = createSwitchNotice();
