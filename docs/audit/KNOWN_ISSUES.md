# Known issues

Baseline `96a32cb`. V2-1 is fixed in this pull request for newly deployed bytecode. The live shut vault still runs the old bytecode until a redeploy.

## V2-1. Shut v2 vault books 1 unit more than Aave can return

**Status:** Fixed in source on this pull request. `TestnetDirectAaveStrategy.deposit` returns the recoverable increase, `withdraw` returns USDC actually paid, and `TestnetVault` books those amounts and then caps strategy debt at `estimatedAssets()`. A fresh deploy that supplies 15 USDC no longer books more debt than the strategy can return. The live vault `0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0` is unchanged until redeploy.

**Severity:** Low (1–2 base units of faucet USDC on this vault). The same booking rule would scale with every Aave supply and withdraw.

**Where:** Live Base Sepolia v2 vault `0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0`, strategy `0xF601913951B09889067BaDC2ebD582ec9366db46`. First shut block 72,539,597.

**What the monitor sees.** Idle 45 USDC, booked debt 15 USDC, total assets 60 USDC. Strategy `estimatedAssets()` and aUSDC balance were 14,999,999. Idle plus recoverable = 59,999,999. The withdraw-liquidity check asks whether `totalAssets` can be paid and warns that it is 1 unit short.

**Cause (verified on chain and on a fork of block 72,539,597).** This is Aave index rounding, then vault booking, not a missing transfer.

1. At block 72,539,495 the vault supplied 15,000,000 units to Aave. `TestnetVault.update_debt` books the amount sent. `TestnetDirectAaveStrategy.deposit` returns that same amount. aUSDC credited **14,999,999**.
2. `Reporter._impaired` ignores a 1-unit gap, so the loss is not booked at once.
3. Shutdown followed at 72,539,597 with debt still 15,000,000 and recoverable 14,999,999.
4. After the last user exit, a second 1-unit Aave withdraw rounding showed up: booked debt 10,000,000 vs strategy 9,999,998.

The unverified guess that "strategy rounding on deposit/withdraw" is the cause is therefore correct, with the vault booking the requested amount rather than the aToken delta.

**Can the last redeemer get stuck or shorted?** On this holder set, no.

- Shares: deployer `0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5` holds 50 USDC; 10 USDC is locked at `0xdead`.
- `maxWithdraw(holder)` is 50 USDC. Idle 45 plus a 5 USDC pull from the strategy paid **50 USDC in full** on a 0 bps withdraw and on a default redeem.
- After that exit the holder has 0 shares. The remaining 10 USDC claim belongs to the locked seed. Nobody can redeem those shares. The 1–2 unit gap sits on that locked claim and on the booked totals.

A last **user** can still be shorted in a different holder set: if idle is already 0 and that user is owed more than the strategy can pull, a 0 bps withdraw reverts `TooMuchLoss` (or fails the cash transfer if the strategy over-reports the pull), and a redeem with the default 10,000 bps max loss pays what Aave returns. They are not stuck if they redeem; they can be 1 unit short.

**Fix landed.** Allocate books the credited recoverable amount. Deallocate and user pulls book USDC actually received, then snap debt down if Aave's remaining balance is lower. Access control is unchanged. Evidence for the old live vault: `contracts/test/V2ShutdownLiquidity.t.sol`. Evidence for the fix: `contracts/test/AaveRounding.t.sol`.

## Other open items already recorded

- Live v2 `OWNER_SAFE` is still the temporary Security EOA. A Safe owner needs a fresh module (this redeploy) because `OWNER_SAFE` is immutable and the role manager pins the live module.
- `setAllocator` does not consult two-key. Decision left to Kevin: [SETALLOCATOR_TWO_KEY.md](../SETALLOCATOR_TWO_KEY.md).
- K-1: adapter dry-run used a placeholder workflow id. The fresh redeploy script reads the real tuple from env. The adapter contract itself is unchanged in this package.
- Idle can be taken first when Aave cannot pay the rest of a withdraw. A withdraw-limit role is forbidden.
- Testnet vault is a stand-in, not Yearn VaultV3.
