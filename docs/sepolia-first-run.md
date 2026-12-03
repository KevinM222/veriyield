# Base Sepolia first run

Manual checklist for the live Base Sepolia vault. The dashboard reads `contracts/deployments/base-sepolia.json` and enables the Testnet vault panel only when that file has `"broadcast": true` plus a real vault address and the mock USDC address.

The committed manifest is still a dry run (`"broadcast": false`). Its vault `0x6129b261728db5ee7af211c9ce2004e3f3800f87` and strategy `0x69b639b7b5f30f4d5bba639c9806e09779fcafe0` are simulation addresses. They are not the live contracts below. Updating that file belongs to the Vault owner. This note does not change it, and the panel will not call the live vault until that manifest is published with `"broadcast": true`.

These contracts are live on Base Sepolia (chain id 84532). The vault and strategy are not the addresses in the committed manifest:

| | Live on Base Sepolia | Committed manifest |
| --- | --- | --- |
| TestnetVault | `0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2` | `0x6129b261728db5ee7af211c9ce2004e3f3800f87` (dry run) |
| Strategy | `0x901A7B8633E3D5B90781bB80E4ed6f5eceF7EBFD` | `0x69b639b7b5f30f4d5bba639c9806e09779fcafe0` (dry run) |
| Aave mock USDC (6 decimals) | `0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f` | same token, still inactive until `broadcast` is true |

The wallet also needs a little Base Sepolia ETH for gas.

## Checklist

1. Connect a wallet and switch it to Base Sepolia. The portfolio card and the old Deposit and Withdraw buttons say "Base Sepolia testnet: use the Testnet vault panel". Those old simulated buttons stay disabled. Use the Testnet vault panel under them.
2. Get mock USDC from the Aave Base Sepolia faucet. The token is the mock USDC in the table above.
3. In the Testnet vault panel, deposit a small amount. Approve USDC if the wallet asks, then confirm the deposit. Stay on Base Sepolia and on the same account until both wallet prompts finish.
4. Check the activity log for the USDC approval and the deposit. Each line names the transaction hash.
5. Redeem. Aave rounding can revert a withdraw of the exact amount you deposited (`BadAmount`). A withdraw above the vault max is labeled with the smaller amount that will be sent. On the Redeem card, Redeem all uses every share with the max loss shown on that card (default 10 bps, cap 100 bps, never 10000). Expect slightly less USDC back than you deposited. If a withdraw reverts, raise max loss slightly, up to 100 bps, or use Redeem all.

The Base Sepolia USDC/USD feed `0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165` can go stale. If its `updatedAt` is older than 25 hours, the deposit hook treats the price as unhealthy and `maxDeposit` returns 0, so a deposit will not go through until the feed updates.
