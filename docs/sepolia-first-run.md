# Base Sepolia first live test

This is a testnet walkthrough for the vault that is already live on Base Sepolia (chain id **84532**). The addresses below are the ones in `contracts/deployments/base-sepolia.json` (`"broadcast": true`).

**Mainnet is blocked.** Chain id 8453 reverts, including a mainnet fork, whether or not `VERIYIELD_ALLOW_MAINNET` is set. Do not set that variable. Nothing in this test uses real funds. The USDC is Aave's faucet token. It is not Circle USDC and it has no value.

## Live addresses

| | Address |
| --- | --- |
| TestnetVault | [`0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2`](https://sepolia.basescan.org/address/0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2) |
| Strategy (Aave lender) | [`0x901A7B8633E3D5B90781bB80E4ed6f5eceF7EBFD`](https://sepolia.basescan.org/address/0x901A7B8633E3D5B90781bB80E4ed6f5eceF7EBFD) |
| Aave test USDC (6 decimals) | [`0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f`](https://sepolia.basescan.org/address/0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f) |
| Aave v3 pool | [`0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27`](https://sepolia.basescan.org/address/0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27) |
| aBasSepUSDC | [`0x10F1A9D11CDf50041f3f8cB7191CBE2f31750ACC`](https://sepolia.basescan.org/address/0x10F1A9D11CDf50041f3f8cB7191CBE2f31750ACC) |
| Chainlink USDC/USD | [`0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165`](https://sepolia.basescan.org/address/0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165) |
| OracleDepositHook | [`0x0F7e0f9725E1c7F30dEF1b30a55A39385dCE1B33`](https://sepolia.basescan.org/address/0x0F7e0f9725E1c7F30dEF1b30a55A39385dCE1B33) |

Shares use the same 6 decimals as the test USDC. The vault symbol is `vyUSDC-test`.

## 1. Add Base Sepolia to the wallet

In MetaMask, Coinbase Wallet, or Rabby, add the network if it is not already listed:

| Field | Value |
| --- | --- |
| Network name | Base Sepolia |
| RPC URL | `https://sepolia.base.org` |
| Chain ID | `84532` |
| Currency symbol | ETH |
| Block explorer | `https://sepolia.basescan.org` |

Stay on this network for the whole test. A prompt that switches the wallet to another chain will not reach this vault.

## 2. Get Base Sepolia ETH

The wallet needs a little ETH for gas: one approval, one deposit, and one redeem. Any of these faucets works:

- https://www.alchemy.com/faucets/base-sepolia
- https://portal.cdp.coinbase.com/products/faucet
- https://www.coinbase.com/faucets/base-ethereum-sepolia-faucet

This ETH is testnet ETH. It is not mainnet ETH.

## 3. Get Aave test USDC

1. Open the Aave faucet: https://app.aave.com/faucet/
2. Switch the market to **Base Sepolia**.
3. Connect the same wallet.
4. Mint **USDC**.

The token that arrives is `0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f`. If the wallet balance stays blank, import that address with **6 decimals**. Do not send Circle USDC, and do not bridge assets from another chain. Ten to one hundred test USDC is enough for a first deposit.

## 4. Open the dashboard vault panel

Start the app and open `/dashboard`. Connect the wallet.

The panel titled **Testnet vault** is the live vault. Its line reads "Base Sepolia USDC vault. Amounts use 6 decimals. Nothing here runs on any other network."

If the wallet is on another chain, the panel shows **Switch to Base Sepolia**. Use that button and wait until the panel shows balances.

The large Deposit and Withdraw buttons under the panel are not this vault. On Base Sepolia they stay disabled, and the note says "Base Sepolia testnet: use the Testnet vault panel". Ignore them.

## 5. Deposit

The panel lists:

- Wallet USDC
- Vault shares (zero before the first deposit)
- Share value
- Deposit limit
- Withdraw limit
- Redeem limit

The deposit limit must be a USDC amount, not **Unavailable**. Unavailable means the vault will not accept a deposit. The two usual causes are below: a Chainlink round older than 25 hours, or a guardian pause. Wait for the feed to update, or try again later. Do not retry on another network.

1. On the Deposit card, enter a small amount, for example `10`.
2. Press **Approve and deposit** if the wallet has not approved the vault, or **Deposit** if it already has.
3. Confirm the approval, then the deposit. Stay on Base Sepolia and on the same account until both prompts finish.
4. Read the panel again. Vault shares are greater than zero. Share value is about the amount you deposited. The activity log has a line for the USDC approval and a line for the deposit. Each line names the transaction hash.

Open the vault on Basescan (the link in the table) and confirm the deposit transaction is on chain 84532.

A deposit is immediate. The 60-second timelocks on this deployment apply to admin changes, not to your deposit.

## 6. Check shares, then redeem

Vault shares are the claim on the test USDC. Share value is what those shares are worth right now, in test USDC, rounded down.

Use the **Redeem** card, not a withdraw of the exact amount you typed in.

1. Leave max loss at the default **10** bps (0.10%). The field accepts at most 100 bps. 10000 bps is rejected.
2. Press **Redeem all**. That uses every share, with the max loss shown on the card.
3. Confirm the transaction. Stay on Base Sepolia.

After it confirms:

- Vault shares go back to zero.
- Wallet USDC is back. It can be 1 unit short of what you deposited. One unit is 0.000001 USDC.
- The activity log has a Redeem line with the transaction hash.
- Basescan shows the redeem on the vault.

A partial redeem works the same way: type a share amount smaller than Redeem limit, press Redeem, then Redeem all for the rest.

## What to expect

**1 wei from Aave.** The strategy supplies test USDC to the Aave v3 pool. Aave's index often returns 1 base unit less than the amount supplied. The vault then prices shares one unit lower. Withdrawing the exact amount you deposited asks for more shares than you hold, and the vault reverts `BadAmount`. The Withdraw card will also label a smaller amount when the typed amount is above the withdraw limit. Withdraw's default max loss is 0 bps, so a 1-unit shortfall from Aave can still revert until max loss is raised (the cap in the panel is 100 bps). Redeem all with the default 10 bps is the path that completes.

**25% epoch cap.** An allocator can move at most 25% of vault assets into or out of Aave in a 24-hour epoch. A larger move reverts `EpochMoveExceeded`. There is also a one-hour cooldown between moves and a 20% idle floor. Your deposit and redeem do not go through that allocator call. A redeem can still pull test USDC back out of Aave, up to your shares.

**Feed staleness.** The deposit hook reads Chainlink USDC/USD at `0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165`. If `block.timestamp - updatedAt` is greater than 25 hours (90,000 seconds), the price is treated as unhealthy, `maxDeposit` returns 0, and the panel shows Deposit limit **Unavailable**. A round that is exactly 25 hours old is still accepted. Redeems keep working while deposits are off. When Chainlink publishes a new round, deposits open again. The deposit cap is 1,000,000 test USDC.

**Guardian pause.** The guardian can pause deposits for up to 14 days. The deposit limit shows Unavailable for the same reason, and a deposit reverts. Redeems stay open. A pause does not take your shares.

**Burned seed.** 10 test USDC of shares were minted to `0x000000000000000000000000000000000000dEaD` at deploy. Those shares are not yours. They do not show up in your wallet. Your own shares are the ones the panel lists after your deposit.

## How to tell it worked

All of these are true:

1. The wallet was on chain id 84532 the whole time.
2. The deposit transaction succeeded, and Vault shares were greater than zero.
3. Share value was about the deposited amount.
4. Redeem all succeeded, Vault shares returned to zero, and the test USDC came back within 1 unit.
5. The activity log, or Basescan, shows both transaction hashes on the vault `0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2`.

If the deposit limit is Unavailable, the test has not failed: the feed is stale or deposits are paused. Redeem still returns any shares you already hold. Wait for a fresh Chainlink round before depositing again.
