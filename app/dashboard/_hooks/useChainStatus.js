"use client";

import { useEffect, useMemo, useState } from "react";
import { DEFAULT_EXPLORER_BY_CHAIN_ID } from "../_lib/agentCards";

const REFRESH_MS = 60_000;

export function useChainStatus() {
  const [state, setState] = useState({
    loading: true,
    error: false,
    source: null,
    stale: false,
    chains: [],
  });

  useEffect(() => {
    let cancelled = false;
    let latest = 0;
    let controller = null;

    async function load() {
      const ticket = ++latest;
      if (controller) controller.abort();
      controller = new AbortController();
      try {
        const response = await fetch("/api/chain-status", {
          signal: controller.signal,
          headers: { accept: "application/json" },
        });
        if (!response.ok) throw new Error(`status ${response.status}`);
        const json = await response.json();
        if (cancelled || ticket !== latest) return;
        if (!json || json.ok !== true || !Array.isArray(json.chains)) {
          throw new Error("invalid shape");
        }
        setState({
          loading: false,
          error: false,
          source: json.source ?? null,
          stale: Boolean(json.stale),
          chains: json.chains,
        });
      } catch {
        if (cancelled || ticket !== latest) return;
        setState((prev) => (prev.chains.length > 0
          ? { ...prev, loading: false, stale: true }
          : { loading: false, error: true, source: null, stale: false, chains: [] }));
      }
    }

    void load();
    const refresh = setInterval(() => { void load(); }, REFRESH_MS);
    return () => {
      cancelled = true;
      if (controller) controller.abort();
      clearInterval(refresh);
    };
  }, []);

  const explorerByChainId = useMemo(() => {
    const map = { ...DEFAULT_EXPLORER_BY_CHAIN_ID };
    for (const chain of state.chains) {
      if (chain?.type === "evm" && Number.isInteger(Number(chain.chainId)) && chain.explorer) {
        map[Number(chain.chainId)] = chain.explorer;
      }
    }
    return map;
  }, [state.chains]);

  return {
    ...state,
    explorerByChainId,
  };
}
