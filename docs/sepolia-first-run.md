# Base Sepolia first run

Manual checklist for the live Base Sepolia vault. The committed file `contracts/deployments/base-sepolia.json` is the live broadcast (`"broadcast": true`, chain id 84532). The dashboard reads that file and enables the Testnet vault panel from it. Base mainnet (8453) stays off. `contracts/TESTNET_RUNBOOK.md` is the full list.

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

The wallet also needs a little Base Sepolia ETH for gas.

## Checklist

1. Set `NEXT_PUBLIC_WC_PROJECT_ID` before starting the app. README Getting Started (line 33) says to put a project ID from https://dashboard.reown.com in `.env.local`. The app reads that env var in `app/providers.js`. Do not commit the ID.
2. Connect a wallet and switch it to Base Sepolia. The portfolio card and the old Deposit and Withdraw buttons say "Base Sepolia testnet: use the Testnet vault panel". Those old simulated buttons stay disabled. Use the Testnet vault panel under them.
3. Mint Aave mock USDC to that same account. Open https://app.aave.com/faucet, turn testnet mode on, choose Base Sepolia, and mint USDC. The token is the Aave mock USDC in the table above. `mint` on that token is owner-only, so the wallet cannot mint it by calling the contract. The Aave faucet mints this same USDC.
4. In the Testnet vault panel, deposit a small amount. Approve USDC if the wallet asks, then confirm the deposit. Stay on Base Sepolia and on the same account until both wallet prompts finish.
5. Check the activity log for the USDC approval and the deposit. Each line names the transaction hash.
6. Redeem. Aave rounding can revert a withdraw of the exact amount you deposited (`BadAmount`). A withdraw above the vault max is labeled with the smaller amount that will be sent. On the Redeem card, Redeem all uses every share with the max loss shown on that card (default 10 bps, cap 100 bps, never 10000). Expect slightly less USDC back than you deposited. If a withdraw reverts, raise max loss slightly, up to 100 bps, or use Redeem all.

The Base Sepolia USDC/USD feed `0xd30e2101a97dcbaebcbc04f14c3f624e67a35165` updates about every 24 hours. If its `updatedAt` is older than 25 hours, the deposit hook treats the price as unhealthy and `maxDeposit` returns 0, so a deposit will not go through until the feed updates. The margin past the usual update is about 1 hour.
