"use client";

import { useEffect, useMemo, useState } from "react";
import { DEFAULT_EXPLORER_BY_CHAIN_ID, parseAgentCards } from "../_lib/agentCards";

const REFRESH_MS = 60_000;
const TICK_MS = 30_000;

async function fetchJson(path, signal) {
  const response = await fetch(path, {
    signal,
    headers: { accept: "application/json" },
  });
  if (!response.ok) throw new Error(`${path} returned ${response.status}`);
  return response.json();
}

export function useAgentOverview(explorerByChainId = DEFAULT_EXPLORER_BY_CHAIN_ID) {
  const [state, setState] = useState({
    loading: true,
    activity: null,
    chainlinkStatus: null,
    error: false,
    lastUpdatedMs: null,
    refreshFailed: false,
  });
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    let latest = 0;
    let controller = null;

    async function load() {
      const ticket = ++latest;
      if (controller) controller.abort();
      controller = new AbortController();
      const { signal } = controller;

      const [activityRes, statusRes] = await Promise.allSettled([
        fetchJson("/api/agent-activity", signal),
        fetchJson("/api/chainlink-status", signal),
      ]);

      if (cancelled || ticket !== latest) return;

      const receivedActivity = activityRes.status === "fulfilled" ? activityRes.value : null;
      const nextActivity = receivedActivity && receivedActivity.ok !== false ? receivedActivity : null;
      const nextStatus = statusRes.status === "fulfilled" ? statusRes.value : null;
      const loadedAt = Date.now();

      setState((prev) => ({
        loading: false,
        activity: nextActivity ?? prev.activity,
        chainlinkStatus: nextStatus ?? prev.chainlinkStatus,
        error: !nextActivity && !prev.activity,
        lastUpdatedMs: nextActivity ? loadedAt : prev.lastUpdatedMs,
        refreshFailed: !nextActivity && Boolean(prev.activity),
      }));
      setNowMs(loadedAt);
    }

    void load();
    const refresh = setInterval(() => { void load(); }, REFRESH_MS);
    const tick = setInterval(() => setNowMs(Date.now()), TICK_MS);
    return () => {
      cancelled = true;
      if (controller) controller.abort();
      clearInterval(refresh);
      clearInterval(tick);
    };
  }, []);

  const parsed = useMemo(
    () => parseAgentCards(state.activity, state.chainlinkStatus, { nowMs, explorerByChainId }),
    [state.activity, state.chainlinkStatus, nowMs, explorerByChainId],
  );

  const refreshFailed = state.refreshFailed && state.lastUpdatedMs != null;
  return {
    loading: state.loading,
    error: state.error,
    ...parsed,
    ...(refreshFailed ? {
      stale: true,
      refreshFailedMessage: "Last updated " + formatElapsed(nowMs - state.lastUpdatedMs) + " ago, refresh failed",
    } : {}),
  };
}

function formatElapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return seconds + "s";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + " min";
  const hours = Math.floor(minutes / 60);
  return hours + " hr";
}
