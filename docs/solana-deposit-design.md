# Solana deposit signing design

This describes a future signing phase. It is not implemented. The current `/solana` page only reads balances, Kamino figures, and prices. It does not build, sign, or send a transaction.

## User-approved preview

1. The user picks a listed lend or earn product and an amount. The page shows the readiness checklist, the estimate, and the projected position.
2. Review repeats the product, amount, token, estimated yield, and the SOL fee reserve in plain language.
3. A separate confirm step asks the wallet to approve one specific supply. The button stays disabled until a signing release exists. Nothing in the current page calls a wallet sign method.

The user must see the amount and destination before any prompt. Changing the product or the amount clears the review.

## Simulation before sign

Before a wallet prompt, the server would simulate the exact supply and show success or the program error. A failed simulation does not open the wallet. The simulation uses the same amount the user reviewed. If the balance or price moves after review, the page returns to the amount step instead of signing the stale preview.

## Amount limits

- The amount cannot exceed the wallet balance of that token.
- The amount must be greater than zero and must fit the token decimals.
- SOL left after a future fee must stay at or above 0.01 SOL, or the user must see a warning and confirm they understand the fee may fail.
- A per-action ceiling can be added later. It is not a custody limit. The wallet still holds the tokens.

## Slippage and price checks

A plain Kamino supply of the token the user already holds does not swap assets, so a swap slippage setting does not apply. The page still shows the delayed USD price and the supply APY as estimates. If the displayed price is missing or older than the stale window, the confirm step stays closed until the user refreshes. A later signing release can refuse to continue when the price read fails.

## Confirmation copy

The confirm step should say, in this order:

- You are supplying [amount] [symbol] to [product name] on Kamino.
- This leaves your wallet. It is not a transfer to VeriYield.
- The APY is an estimate and can change.
- Your wallet must approve this. VeriYield cannot approve it for you.

## What is never done

- No auto-signing and no queued signature.
- No private keys, seed phrases, or session keys stored by VeriYield.
- No custody. Tokens stay in the user's wallet until the user approves a supply.
- No transaction is built or sent by the current read-only page.
- The app does not ask for a signature to refresh a balance or a price.

## Failure and recovery

- User rejects the prompt: stay on review, balances unchanged, no retry loop.
- Simulation fails: show the error in plain language and keep the wallet closed.
- Wallet disconnects mid-flow: clear the review and ask the user to connect again.
- Submitted transaction expires or lands in an error: show the signature if one exists, leave the balances as the last read, and offer Refresh. Do not submit a replacement unless the user starts again.
- Price or RPC timeout: keep token amounts on screen and mark USD as unavailable.

## Test plan for a future signing release

- Unit tests for the amount ceiling, the 0.01 SOL reserve, and the stale-price block.
- A devnet or local fixture wallet with a mock wallet that records the exact instruction and rejects a second prompt.
- Cases: reject, simulation failure, insufficient SOL, disconnect, and a successful supply followed by a refreshed position.
- Confirm the production route list still has no sign or send method.

## Phase 2 signing, still not built

A later release would sign both a supply and a withdraw. It still must not auto-sign, hold keys, or take custody. Before either prompt:

- The combined readiness list is all pass: wallet connected, the token or position covers the amount, at least 0.01 SOL remains for the fee, Kamino data is under 2 minutes old, a USD price is present, and the mint is verified. An unverified token keeps confirm closed.
- The user has reviewed the plain-language summary and can copy it. Changing the amount or the product clears that review.
- A simulation of that exact amount succeeds. A failed simulation does not open the wallet.
- Deposit amount cannot exceed the wallet balance. Withdraw amount cannot exceed the matched Kamino position.
- The confirm button is the only control that may ask the wallet to sign, and only after the checks above.

Withdraw copy, in order: you are withdrawing [amount] [symbol] from [product] on Kamino; the tokens return to your wallet; the value is an estimate; your wallet must approve this.

## Open questions for Kevin

- Should the first signing release be Kamino Earn only, or main-market lend as well?
- Is 0.01 SOL the right fee reserve, or should it be higher on mainnet?
- Should a missing price block confirm, or only show a warning?
- Do you want a per-deposit USD ceiling in addition to the token balance check?
- Which wallet prompt copy should name Kamino versus VeriYield as the actor?
