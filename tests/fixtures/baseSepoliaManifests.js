/** Injected Base Sepolia manifests for vault gating tests.
 * Active and inactive cases use these objects so the assertions do not
 * follow whatever `contracts/deployments/base-sepolia.json` currently says.
 * The checksummed vault and USDC match the live broadcast.
 */

export const LIVE_VAULT = "0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2";
export const LIVE_USDC = "0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f";
export const LIVE_STRATEGY = "0x901A7B8633E3D5B90781bB80E4ed6f5eceF7EBFD";
export const LIVE_HOOK = "0x0f7e0f9725e1c7f30def1b30a55a39385dce1b33";

export const DRY_RUN_VAULT = "0x6129b261728db5ee7af211c9ce2004e3f3800f87";
export const DRY_RUN_STRATEGY = "0x69b639b7b5f30f4d5bba639c9806e09779fcafe0";

export function injectedVaultManifest(overrides = {}) {
  return {
    kind: "base-sepolia-testnet",
    chainId: 84532,
    broadcast: true,
    vault: LIVE_VAULT,
    usdc: LIVE_USDC,
    strategy: LIVE_STRATEGY,
    hook: LIVE_HOOK,
    ...overrides,
  };
}

export function dryRunVaultManifest(overrides = {}) {
  return injectedVaultManifest({
    broadcast: false,
    vault: DRY_RUN_VAULT,
    strategy: DRY_RUN_STRATEGY,
    hook: LIVE_HOOK,
    ...overrides,
  });
}
