import { BASE_SEPOLIA_CHAIN_ID, readTestnetVaultDeployment } from "./vaultDeployments";

export const VAULT_SHARE_SYMBOL = "vyUSDC-test";

const NO_TOKENS = [];
let cachedLiveTokens = null;

/**
 * Native ETH plus the live manifest's USDC and vault-share token.
 * A disabled gate contributes no token address, so those rows are not read.
 */
export function baseSepoliaPortfolioTokens(gate = readTestnetVaultDeployment()) {
  const tokens = [{ symbol: "ETH", address: null, decimals: 18 }];
  if (gate && gate.enabled === true && typeof gate.usdc === "string") {
    tokens.push({ symbol: "USDC", address: gate.usdc, decimals: 6 });
  }
  if (gate && gate.enabled === true && typeof gate.vault === "string") {
    tokens.push({ symbol: VAULT_SHARE_SYMBOL, address: gate.vault, decimals: 6 });
  }
  return tokens;
}

export function portfolioTokensForChain(chainId, listedTokens) {
  if (Array.isArray(listedTokens) && listedTokens.length > 0) return listedTokens;
  if (Number(chainId) === BASE_SEPOLIA_CHAIN_ID) {
    if (!cachedLiveTokens) cachedLiveTokens = baseSepoliaPortfolioTokens();
    return cachedLiveTokens;
  }
  return NO_TOKENS;
}
