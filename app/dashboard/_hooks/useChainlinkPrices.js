"use client";

import { useMemo } from "react";
import { useReadContracts } from "wagmi";
import { aggregatorV3Abi } from "../_lib/aggregatorV3";
import {
  PRICE_FEEDS,
  SEQUENCER_FEEDS,
  hasAnyPriceFeed,
  pairForSymbol,
} from "../_lib/chainlinkFeeds";
import {
  STALENESS_MARGIN_SECONDS,
  formatUsd,
  scaleAnswer,
  usdNotional,
  validatePriceRound,
  validateSequencerRound,
} from "../_lib/validateRound";

const REFETCH_MS = 30_000;
const USDC_PEG_MIN = 0.98;
const USDC_PEG_MAX = 1.02;

function queryChainId(queryKey) {
  const params = queryKey?.[1];
  if (!params || typeof params !== "object") return undefined;
  return params.chainId;
}

function unpackRound(entry) {
  if (!entry || entry.status !== "success" || entry.result == null) return null;
  const result = entry.result;
  if (Array.isArray(result)) {
    return {
      roundId: result[0],
      answer: result[1],
      startedAt: result[2],
      updatedAt: result[3],
      answeredInRound: result[4],
    };
  }
  return {
    roundId: result.roundId,
    answer: result.answer,
    startedAt: result.startedAt,
    updatedAt: result.updatedAt,
    answeredInRound: result.answeredInRound,
  };
}

function unpackDecimals(entry) {
  if (!entry || entry.status !== "success" || entry.result == null) return null;
  const value = Number(entry.result);
  return Number.isInteger(value) ? value : null;
}

/**
 * Read official Chainlink Data Feeds for the active chain and return
 * validated prices. Never invents a price.
 */
export function useChainlinkPrices(chainId) {
  const feeds = chainId != null ? PRICE_FEEDS[chainId] : null;
  const pairs = useMemo(() => (feeds ? Object.keys(feeds) : []), [feeds]);
  const sequencer = chainId != null ? SEQUENCER_FEEDS[chainId] : undefined;
  const supported = Boolean(feeds && pairs.length);

  const contracts = useMemo(() => {
    if (!supported || chainId == null) return [];
    const calls = [];
    for (const pair of pairs) {
      const feed = feeds[pair];
      calls.push({
        address: feed.address,
        abi: aggregatorV3Abi,
        functionName: "latestRoundData",
        chainId,
      });
      calls.push({
        address: feed.address,
        abi: aggregatorV3Abi,
        functionName: "decimals",
        chainId,
      });
    }
    if (sequencer) {
      calls.push({
        address: sequencer,
        abi: aggregatorV3Abi,
        functionName: "latestRoundData",
        chainId,
      });
    }
    return calls;
  }, [supported, chainId, feeds, pairs, sequencer]);

  const {
    data,
    isError,
    isPlaceholderData,
    queryKey,
  } = useReadContracts({
    contracts,
    query: {
      enabled: supported && contracts.length > 0,
      refetchInterval: REFETCH_MS,
    },
  });

  const readChainId = queryChainId(queryKey);
  const settledForChain = supported
    && readChainId === chainId
    && !isPlaceholderData
    && (isError || data != null);

  return useMemo(() => {
    const empty = (status) => ({
      status: status === "loading" ? "loading" : "ready",
      reason: status === "loading" ? null : status,
      prices: {},
      ethUsd: { status, pair: "ETH/USD" },
      usdcUsd: { status, pair: "USDC/USD" },
      sequencerOk: status !== "loading",
      priceForSymbol: () => ({ status }),
    });

    if (chainId == null) return empty("unavailable");
    if (!hasAnyPriceFeed(chainId)) return empty("none");
    if (!settledForChain) return empty("loading");
    if (isError || data == null) return empty("unavailable");

    const nowSeconds = Math.floor(Date.now() / 1000);
    let sequencerOk = true;
    if (sequencer) {
      const seqEntry = data[pairs.length * 2];
      const round = unpackRound(seqEntry);
      const check = round
        ? validateSequencerRound({
          answer: round.answer,
          startedAt: round.startedAt,
          nowSeconds,
        })
        : { ok: false, reason: "unavailable" };
      sequencerOk = check.ok;
    }

    const prices = {};
    pairs.forEach((pair, index) => {
      const feed = feeds[pair];
      const round = unpackRound(data[index * 2]);
      const decimals = unpackDecimals(data[index * 2 + 1]);
      const base = { pair, address: feed.address };

      if (!sequencerOk) {
        prices[pair] = { ...base, status: "unavailable" };
        return;
      }
      if (!round || decimals == null) {
        prices[pair] = { ...base, status: "unavailable" };
        return;
      }
      const check = validatePriceRound({
        roundId: round.roundId,
        answer: round.answer,
        updatedAt: round.updatedAt,
        answeredInRound: round.answeredInRound,
        nowSeconds,
        heartbeatSeconds: feed.heartbeat,
        marginSeconds: STALENESS_MARGIN_SECONDS,
      });
      if (!check.ok) {
        prices[pair] = {
          ...base,
          status: check.reason,
          updatedAt: round.updatedAt != null ? Number(round.updatedAt) : undefined,
        };
        return;
      }
      const price = scaleAnswer(round.answer, decimals);
      if (price == null) {
        prices[pair] = { ...base, status: "unavailable" };
        return;
      }
      prices[pair] = {
        ...base,
        status: "live",
        price,
        answer: round.answer,
        decimals,
        updatedAt: Number(round.updatedAt),
        display: formatUsd(price, { compactSmall: false, maxFractionDigits: 2 }),
      };
    });

    const priceForSymbol = (symbol) => {
      const pair = pairForSymbol(symbol, chainId);
      if (!pair) return { status: "none", pair: null };
      return prices[pair] || { status: "unavailable", pair };
    };

    return {
      status: "ready",
      reason: null,
      prices,
      ethUsd: prices["ETH/USD"] || { status: feeds["ETH/USD"] ? "unavailable" : "none", pair: "ETH/USD" },
      usdcUsd: prices["USDC/USD"] || { status: feeds["USDC/USD"] ? "unavailable" : "none", pair: "USDC/USD" },
      sequencerOk,
      priceForSymbol,
    };
  }, [chainId, data, feeds, isError, pairs, sequencer, settledForChain]);
}

export function usdcPegStatus(usdcUsd) {
  if (!usdcUsd || usdcUsd.status !== "live" || usdcUsd.price == null) {
    return usdcUsd?.status === "stale"
      ? { text: "USDC/USD stale", live: false, status: "stale" }
      : usdcUsd?.status === "none"
        ? { text: "USDC/USD not available on this network", live: false, status: "none" }
        : usdcUsd?.status === "loading"
          ? { text: "USDC/USD …", live: false, status: "loading" }
          : { text: "USDC/USD unavailable", live: false, status: "unavailable" };
  }
  const display = formatUsd(usdcUsd.price, { compactSmall: false, maxFractionDigits: 6 });
  const inBand = usdcUsd.price >= USDC_PEG_MIN && usdcUsd.price <= USDC_PEG_MAX;
  return {
    text: inBand
      ? `USDC/USD ${display}`
      : `USDC/USD ${display} (outside 2% band)`,
    live: true,
    status: "live",
    inBand,
  };
}

export { formatUsd, usdNotional };
