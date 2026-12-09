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
5. Sort by USD value. Tokens without a USD price sit at the bottom. Amount and Name reorder the same rows.
6. Filter All, Verified, and Unverified. Hide small balances hides amounts under $1 and unpriced dust. An empty filter says “No tokens match”.
7. Open Details on a token. Confirm the full mint, Copy, decimals, Verified or Unverified, the token program when this page already knows it, and a share of the verified USD total when the token is priced. An unverified token stays Not priced. No token image appears.
8. At a narrow width the token list does not scroll sideways.

## Allocation

1. With no wallet, confirm the empty line that asks you to connect.
2. With a funded wallet, confirm verified tokens show a percent and a USD amount, and the bars stay inside the screen. Wallet and Kamino each have a share.
3. Confirm an unverified token is counted and is not given a percent.
4. A Kamino position with a USD value appears as its own row labeled Kamino. A position with no USD value is counted and not given a percent.

## Yield

1. With no Kamino position, confirm “No Kamino position yet”.
2. With a position, confirm the variable APY, a monthly amount, a yearly amount, and a combined rate. The card says the figure is estimated, variable, delayed, and not compounded.

## Activity

1. With no wallet, confirm the section asks you to connect and does not list transactions.
2. Connect. Confirm up to 10 rows with a time, a short signature, In or Out when known, an amount, and a label such as SOL transfer, Token transfer, Kamino, Unknown, or Failed.
3. An unverified token shows initials and Unverified token, not a remote image.
4. If the list is empty, confirm “No recent activity”.
5. If the load fails, confirm “Activity could not be loaded” and Retry. If older rows remain, confirm “Activity may be stale”.
6. If the result is partial, confirm “Some transactions could not be read”.
7. Open View on Solscan. It should leave the app, and the page must not ask for a signature.
8. Filter All, SOL, Token, and Failed. Kamino and Unknown stay on All only. A filter with no rows says “No activity matches this filter”.
9. Copy a signature. The button says Copied, and the control has a name a screen reader can use.
10. The time reads as a relative phrase, and a long press or hover shows the absolute time. A missing time says Time pending.
11. Refresh is disabled with a countdown after a load. It becomes available again before a seventh request in the same minute.
12. Open Details. Confirm the memo when one exists, the full signature, the absolute time, and the Solscan link. The line above the list counts in, out, and failed rows.

## Kamino

1. Confirm lend and earn rows, filters, and the stale note after two minutes.
2. With no position, confirm “No Kamino position yet”.
3. With a position, confirm amount, value, and the estimated annual yield line.
4. Open Details on a lend row. Confirm supply and borrow APY, and a dash where a figure is missing. The note says withdrawals depend on available liquidity, and that rates are variable and delayed.
5. Open Details on an earn row. Confirm utilization and available liquidity when those figures are present.

## Planner

1. Choose USDC lend. Deposit: enter an amount within the balance. The summary lists the checks. Copy summary and paste it somewhere local. It should be plain text with no seed or key.
2. Enter more than the balance. Review plan stays disabled.
3. Switch to Withdraw with no position. Confirm “No Kamino position yet” and Coming soon: Withdraw stays disabled.
4. Switch to Withdraw on a product you hold. Enter an amount inside the position. Confirm the projected position is smaller and Coming soon cannot be tapped.
5. An unverified token must not show Ready: yes.

## Compare

1. Use All, Lend, and Earn, then the token filter. Sort by APY, TVL, and name. Lend and earn stay in one list.
2. Add two products, then a third. Confirm the cards stack on a narrow phone and sit side by side when the screen is wider.
3. Each card shows type, token, APY, TVL, and the detail lines. A missing figure says Not provided.
4. The note says the rate is variable and delayed. It must not say safe or guaranteed.
5. A fourth product cannot be added until one is removed.
6. Reload the page. The same products stay selected. Disconnect the wallet and confirm the comparison does not change.

## Goal

1. On Deposit, enter an amount, a higher target amount, and a month count up to 36.
2. Confirm an estimated time and a month-by-month table. The table is a simple estimate and not compounded.
3. At a product whose APY shows 0.00%, the time line says there is no estimate at a 0% rate, and the balance column stays flat.

## Watchlist

1. Star two products. Confirm they appear in the strip at the top and when Watching is selected. Reload and confirm they remain. Disconnect the wallet and confirm the list does not change.
2. Star until 10. Confirm another star does not add an eleventh.
3. Tap a filled star. Confirm that product leaves the strip.
4. The page must not ask for a notification permission.

## Rate change

1. On a later visit, a watched product whose APY moved shows “APY up” or “APY down”, a point change, a relative time, and the words delayed and variable.
2. If a watched product moved by at least 0.25 points, confirm the What changed line. Dismiss it, reload, and confirm that line stays hidden.
3. A product with no earlier reading shows no change line.

## Errors

1. If balances fail, confirm the Retry button.
2. If prices fail, token amounts remain and USD says unavailable.
