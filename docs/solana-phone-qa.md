# Solana phone QA

Manual checks for a real phone. The page is read-only. Nothing should open a signature sheet.

## Connect

1. Open `/solana` in Safari or Chrome. Confirm “No wallet was found in this browser” and the rows Open in Phantom and Open in Solflare.
2. Tap Open in Phantom. In the Phantom browser, confirm “Opened in Phantom. Connecting your wallet…” and then a Connected badge with a shortened address.
3. Reload that tab. Confirm “Back in Phantom. Reconnecting…”.
4. Disconnect, then connect again from the picker.

## Balances

1. With a funded wallet, confirm SOL and listed tokens show amounts and delayed USD prices.
2. Confirm an unverified airdrop shows initials, a short mint, and Unverified token. Extra rows stay capped.
3. Turn on airplane mode. Confirm the offline line. Turn the network back on and confirm balances refresh.
4. Leave the tab for over a minute, return, and confirm the stale line, then Refresh balances.

## Kamino

1. Confirm lend and earn rows, filters, and the stale note after two minutes.
2. With no position, confirm “No Kamino position yet”.
3. With a position, confirm amount, value, and the estimated annual yield line.

## Planner

1. Choose USDC lend. Deposit: enter an amount within the balance. The summary lists the checks. Copy summary and paste it somewhere local. It should be plain text with no seed or key.
2. Enter more than the balance. Review plan stays disabled.
3. Switch to Withdraw with no position. Confirm “No Kamino position yet” and Coming soon: Withdraw stays disabled.
4. Switch to Withdraw on a product you hold. Enter an amount inside the position. Confirm the projected position is smaller and Coming soon cannot be tapped.
5. An unverified token must not show Ready: yes.

## Errors

1. If balances fail, confirm the Retry button.
2. If prices fail, token amounts remain and USD says unavailable.
