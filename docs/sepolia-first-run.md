# Base Sepolia first run

Manual checklist for the live Base Sepolia vault. The committed file `contracts/deployments/base-sepolia.json` is the live broadcast (`"broadcast": true`, chain id 84532). The dashboard reads that file and enables the Testnet vault panel from it. Base mainnet (8453) stays off. `contracts/TESTNET_RUNBOOK.md` is the full list.

**Mainnet is blocked.** Chain id 8453 reverts, including a mainnet fork, whether or not `VERIYIELD_ALLOW_MAINNET` is set. Do not set that variable. Nothing in this test uses real funds. The USDC is Aave's faucet token. It is not Circle USDC and it has no value.

| Contract | Address |
| --- | --- |
| TestnetVault | `0x1c324c6ea6f5619a8f53c0c706d2035bc661d5c2` |
| TestnetDirectAaveStrategy | `0x901a7b8633e3d5b90781bb80e4ed6f5ecef7ebfd` |
| OracleDepositHook | `0x0f7e0f9725e1c7f30def1b30a55a39385dce1b33` |
| TestnetSequencerBypass | `0xe7b4754bb19d213437795bf3b6586d6d7d4f5989` |
| Guardian | `0xb1d573af3cd813530858e675a977dc9d29e51d89` |
| GuardianModule | `0x1f4ca4499d382624f80c6cbb8670f9ceee1b8b1c` |
| Allocator | `0x269ff19bf193af132ce31f906c94febb25383a4c` |
| AllocatorGuard | `0xc0ce57d45b5028fa982ddd9683069f5830b711e5` |
| Reporter | `0x57be0545518ea564dee1e359719e7541fd701c3a` |
| VeriYieldRoleManager | `0xe060e40be440690a3e5c75d2aaaf714740985132` |
| Timelock 48 | `0x2e4ef8b0c529e67d14ff08d324c2b3abe5fe643f` |
| Timelock 72 | `0xebfa105406cf8856a2a7147cf4e1f13350261c8e` |
| Aave mock USDC (6 decimals) | `0xba50cd2a20f6da35d788639e581bca8d0b5d4d5f` |
| Aave v3 pool | `0x8bab6d1b75f19e9ed9fce8b9bd338844ff79ae27` |
| aBasSepUSDC | `0x10f1a9d11cdf50041f3f8cb7191cbe2f31750acc` |
| USDC/USD proxy | `0xd30e2101a97dcbaebcbc04f14c3f624e67a35165` |

Shares use the same 6 decimals as the test USDC. The vault symbol is `vyUSDC-test`. Basescan pages for the same contracts:

| | Address |
| --- | --- |
| TestnetVault | [`0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2`](https://sepolia.basescan.org/address/0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2) |
| Strategy (Aave lender) | [`0x901A7B8633E3D5B90781bB80E4ed6f5eceF7EBFD`](https://sepolia.basescan.org/address/0x901A7B8633E3D5B90781bB80E4ed6f5eceF7EBFD) |
| Aave test USDC (6 decimals) | [`0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f`](https://sepolia.basescan.org/address/0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f) |
| Aave v3 pool | [`0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27`](https://sepolia.basescan.org/address/0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27) |
| aBasSepUSDC | [`0x10F1A9D11CDf50041f3f8cB7191CBE2f31750ACC`](https://sepolia.basescan.org/address/0x10F1A9D11CDf50041f3f8cB7191CBE2f31750ACC) |
| Chainlink USDC/USD | [`0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165`](https://sepolia.basescan.org/address/0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165) |
| OracleDepositHook | [`0x0F7e0f9725E1c7F30dEF1b30a55A39385dCE1B33`](https://sepolia.basescan.org/address/0x0F7e0f9725E1c7F30dEF1b30a55A39385dCE1B33) |

The wallet also needs a little Base Sepolia ETH for gas.

## Checklist

1. Set `NEXT_PUBLIC_WC_PROJECT_ID` before starting the app. README Getting Started (line 33) says to put a project ID from https://dashboard.reown.com in `.env.local`. The app reads that env var in `app/providers.js`. Do not commit the ID.
2. Connect a wallet and choose Base Sepolia in the network dropdown at the top of the page. The portfolio card and the old Deposit and Withdraw buttons say "Base Sepolia testnet: use the Testnet vault panel". Those old simulated buttons stay disabled. Use the Testnet vault panel under them.
3. Get a little Base Sepolia ETH for gas, then mint Aave mock USDC to that same account. Follow "Get Aave test USDC" below. `mint` on that token is owner-only, so the wallet cannot mint it by calling the contract. The Aave faucet, with Test Mode on, mints this same USDC. Do not use faucet.circle.com.
4. In the Testnet vault panel, deposit a small amount. Approve USDC if the wallet asks, then confirm the deposit. Stay on Base Sepolia and on the same account until both wallet prompts finish.
5. Check the activity log for the USDC approval and the deposit. Each line names the transaction hash.
6. Withdraw or redeem. Aave rounding can revert a withdraw of the exact amount you deposited (`BadAmount`). A withdraw above the vault max is labeled with the smaller amount that will be sent. On the Redeem card, Redeem all uses every share with the max loss shown on that card (default 10 bps, cap 100 bps, never 10000). Expect slightly less USDC back than you deposited. If a withdraw reverts, raise max loss slightly, up to 100 bps, or use Redeem all.

The Base Sepolia USDC/USD feed `0xd30e2101a97dcbaebcbc04f14c3f624e67a35165` updates about every 24 hours. If its `updatedAt` is older than 25 hours, the deposit hook treats the price as unhealthy and `maxDeposit` returns 0, so a deposit will not go through until the feed updates. The margin past the usual update is about 1 hour.

## Read-only verification

From `contracts/`, against `https://sepolia.base.org`. Neither command broadcasts, and neither reads a private key.

```bash
forge script script/VerifyLiveSepolia.s.sol --tc VerifyLiveSepolia -vv
./script/verify-live-sepolia.sh
```

Both must print `verification ok`. They check:

- Bytecode at every manifest contract, including the faucet USDC, the Aave pool, aBasSepUSDC, and the USDC/USD proxy. The guardian and allocator addresses are EOAs (no code). The Base mainnet sequencer feed has no code on this chain.
- Vault asset, strategy, and deposit hook, and the hook's price feed and sequencer bypass.
- Both timelocks at a 60-second delay and a 60-second floor.
- Role masks: timelock 48 holds deposit-limit (256), timelock 72 holds 3207, the allocator guard holds debt manager (64), the reporter holds reporting (32), and the guardian module holds 8384. The guardian and allocator EOAs have no vault role bits.
- The deployer has no vault role and no `DEFAULT_ADMIN_ROLE` on either timelock. Each timelock administers itself.
- At least 10 USDC of seed shares (10,000,000 base units) at the burn address `0x000000000000000000000000000000000000dEaD`.
- The USDC/USD round is inside the hook's band and not older than 25 hours (90,000 seconds). `maxDeposit` is then greater than 0.

`test/LiveSepolia.t.sol` runs the same wiring check, then the user journey, on a pinned fork of block 66,747,767 so the Aave index does not move between runs:

```bash
forge test --match-contract LiveSepoliaForkTest -vv
```

That suite deposits, moves the allocator inside the 25% / 24h epoch cap, reverts the next move with `EpochMoveExceeded`, reports, redeems part of the shares and then the rest through `maxRedeem`, and withdraws `maxWithdraw` (not the original deposit). One unit above `maxWithdraw` reverts `BadAmount`. A separate test pauses deposits from the guardian and still redeems. Another warps the feed to the 25-hour boundary: `maxDeposit` stays open at exactly 90,000 seconds and returns 0 one second later.

## Wallet walkthrough

### 1. Add Base Sepolia to the wallet

In MetaMask, Coinbase Wallet, or Rabby, add the network if it is not already listed:

| Field | Value |
| --- | --- |
| Network name | Base Sepolia |
| RPC URL | `https://sepolia.base.org` |
| Chain ID | `84532` |
| Currency symbol | ETH |
| Block explorer | `https://sepolia.basescan.org` |

Stay on this network for the whole test. A prompt that switches the wallet to another chain will not reach this vault.

### 2. Get Base Sepolia ETH

The wallet needs a little ETH for gas: one approval, one deposit, and one redeem. Any of these faucets works:

- https://www.alchemy.com/faucets/base-sepolia
- https://portal.cdp.coinbase.com/products/faucet
- https://www.coinbase.com/faucets/base-ethereum-sepolia-faucet

This ETH is testnet ETH. It is not mainnet ETH.

### 3. Get Aave test USDC

Aave's site is separate from this app, so it asks you to connect the same wallet again. That is expected.

1. Get Base Sepolia ETH for gas first (the faucets in the previous section).
2. Open https://app.aave.com and sign in with the same wallet.
3. In Aave **Settings**, turn **Test Mode** on. A link cannot turn that on. With Test Mode off, the faucet page stays on a mainnet market and its Faucet button leaves the site for https://faucet.circle.com/.
4. Then open https://app.aave.com/faucet/?marketName=proto_base_sepolia_v3 . The page title should read **Base Sepolia Faucet**. The Faucet control on the USDC row should be an in-app mint, not a link to Circle.
5. Click **Faucet** on the USDC row and confirm in the wallet. Aave mints a fixed 10,000 test USDC per click, then waits about one hour. The tokens have no cash value.

Do not use https://faucet.circle.com/ or a Circle or Coinbase "20 USDC" faucet. That mints a different test token (`0x036CbD53842c5426634e7929541eC2318f3dCF7e`). This vault will not accept it.

The token this vault accepts is Aave mock USDC `0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f` (6 decimals), the `usdc` field of `contracts/deployments/base-sepolia.json`. Check it on BaseScan: https://sepolia.basescan.org/address/0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f . If the wallet balance looks blank, import that address with **6 decimals**. Do not bridge assets from another chain.

### 4. Open the dashboard vault panel

Start the app and open `/dashboard`. Connect the wallet.

The panel titled **Testnet vault** is the live vault. Its line reads "Base Sepolia USDC vault. Amounts use 6 decimals. Nothing here runs on any other network."

If the wallet is on another chain, the panel says to choose **Base Sepolia** in the network dropdown at the top of the page. There is no separate switch button. Wait until the panel shows balances.

The large Deposit and Withdraw buttons under the panel are not this vault. On Base Sepolia they stay disabled, and the note says "Base Sepolia testnet: use the Testnet vault panel". Ignore them.

### 5. Deposit

The panel lists:

- Wallet USDC
- Vault shares (zero before the first deposit)
- Share value
- Deposit limit
- Withdraw limit
- Redeem limit

The deposit limit must be a USDC amount, not **Unavailable**. Unavailable means the vault will not accept a deposit. The two usual causes are below: a Chainlink round older than 25 hours, or a guardian pause. Wait for the feed to update, or try again later. Do not retry on another network.

1. On the Deposit card, enter a small amount, for example `10`.
2. Press **Approve USDC** if the wallet has not approved the vault, or **Deposit** if it already has.
3. Confirm the approval, then the deposit. Stay on Base Sepolia and on the same account until both prompts finish.
4. Read the panel again. Vault shares are greater than zero. Share value is about the amount you deposited. The activity log has a line for the USDC approval and a line for the deposit. Each line names the transaction hash.

Open the vault on Basescan (the link in the table) and confirm the deposit transaction is on chain 84532.

A deposit is immediate. The 60-second timelocks on this deployment apply to admin changes, not to your deposit.

### 6. Check shares, then redeem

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

**25% epoch cap.** An allocator can move at most 25% of vault assets into or out of Aave in a 24-hour epoch. A larger move reverts `EpochMoveExceeded`. There is also a one-hour cooldown between moves. The live v1 idle floor is 0%. Your deposit and redeem do not go through that allocator call. A redeem can still pull test USDC back out of Aave, up to your shares.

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
