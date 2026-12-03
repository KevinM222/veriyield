import { getAddress, isAddress } from "viem";
import baseSepoliaManifest from "../../../contracts/deployments/base-sepolia.json";
import { BASE_SEPOLIA_CHAIN_ID } from "./vaultDeployments";

/**
 * Aave V3 Base Sepolia reserves other than USDC. Symbols and decimals were
 * read from the manifest pool's getReservesList on 2026-12-03. USDC comes
 * from the manifest. Vault-share rows are not added here.
 */
const AAVE_FAUCET_RESERVES = [
  { symbol: "USDT", address: "0x0a215d8ba66387dca84b284d18c3b4ec3de6e54a", decimals: 6 },
  { symbol: "WBTC", address: "0x54114591963cf60ef3aa63befd6ec263d98145a4", decimals: 8 },
  { symbol: "WETH", address: "0x4200000000000000000000000000000000000006", decimals: 18 },
  { symbol: "cbETH", address: "0xd171b9694f7a2597ed006d41f7509aad4b485c4b", decimals: 18 },
  { symbol: "LINK", address: "0x810d46f9a9027e28f9b01f75e2bdde839da61115", decimals: 18 },
];

function manifestUsdc() {
  if (baseSepoliaManifest?.broadcast !== true) return null;
  if (Number(baseSepoliaManifest.chainId) !== BASE_SEPOLIA_CHAIN_ID) return null;
  const raw = baseSepoliaManifest.usdc;
  if (typeof raw !== "string" || !isAddress(raw)) return null;
  return { symbol: "USDC", address: getAddress(raw), decimals: 6 };
}

function checksumReserve(token) {
  return { symbol: token.symbol, address: getAddress(token.address), decimals: token.decimals };
}

/**
 * Append Aave faucet reserves that portfolioTokensForChain does not already
 * list. ETH, manifest USDC, and the vault-share row are left as they are.
 */
export function withBaseSepoliaAaveTokens(chainId, tokens) {
  const list = Array.isArray(tokens) ? [...tokens] : [];
  if (Number(chainId) !== BASE_SEPOLIA_CHAIN_ID) return list;
  if (!list.some((token) => token && token.address == null)) {
    list.unshift({ symbol: "ETH", address: null, decimals: 18 });
  }
  const usdc = manifestUsdc();
  if (usdc && !list.some((token) => token?.symbol === "USDC")) list.push(usdc);
  for (const token of AAVE_FAUCET_RESERVES) {
    if (list.some((item) => item?.symbol === token.symbol)) continue;
    list.push(checksumReserve(token));
  }
  return list;
}
