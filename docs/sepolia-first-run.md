# Base Sepolia first run

Manual checklist for the live Base Sepolia vault. The dashboard does not turn the Testnet vault panel on by itself. It reads `contracts/deployments/base-sepolia.json` and enables actions only when that file has `"broadcast": true` plus a real vault address and the mock USDC address. Leave the manifest to the vault owner. Do not broadcast or send transactions from this checklist until that file is published.

Once it is broadcast, the panel uses these Base Sepolia (chain id 84532) addresses:

| | Address |
| --- | --- |
| TestnetVault | `0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2` |
| Strategy | `0x901A7B8633E3D5B90781bB80E4ed6f5eceF7EBFD` |
| Aave mock USDC (6 decimals) | `0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f` |

The wallet also needs a little Base Sepolia ETH for gas.

## Checklist

1. Connect a wallet and switch it to Base Sepolia. The portfolio card and the old Deposit and Withdraw buttons say "Base Sepolia testnet: use the Testnet vault panel". Those old simulated buttons stay disabled. Use the Testnet vault panel under them.
2. Get mock USDC from the Aave Base Sepolia faucet. The token is the mock USDC in the table above.
3. In the Testnet vault panel, deposit a small amount. Approve USDC if the wallet asks, then confirm the deposit. Stay on Base Sepolia and on the same account until both wallet prompts finish.
4. Check the activity log for the USDC approval and the deposit. Each line names the transaction hash.
5. Redeem. Aave rounding can revert a withdraw of the exact amount you deposited (`BadAmount`). The withdraw field is clamped to the vault max, and Max redeems all shares with a 4-argument redeem (default max loss 10 bps, never 10000). Expect slightly less USDC back than you deposited. If a withdraw reverts, raise max loss slightly, up to 100 bps, or use Max.
