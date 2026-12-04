# Solana rate alerts

Not built. `/solana` only keeps a watchlist and the last-seen supply APY in `localStorage` on this device, under `veriyield.solana.watchlist`. That record stores product ids, not the wallet address. It does not create an account, send a notification, or talk to a push service.

## What the page does now

- A star adds or removes a Kamino product, capped at 10.
- A watched product can show how many percentage points the supply APY moved since the last reading, with a relative time. The line says the rate is delayed and variable.
- A previous reading older than 30 days, or a missing one, shows no change.
- If any watched product moved by at least 0.25 percentage points, a What changed line appears. Dismiss hides that line on this device.
- No new network request is added for this.

## What a later alert would need

A server push, email, or phone notification needs all of the following, and none of them exist here:

- A signed-in account, or some other opt-in that survives a cleared browser.
- A server that re-reads the public Kamino rates on a schedule.
- A delivery channel the user can stop.
- The same 0.25 point threshold, or a threshold the user picks, and the same 30-day cutoff for a stale previous reading.
- Copy that calls the rate delayed and variable. An alert must not call a rate safe or guaranteed.
- No signature, no transaction, and no movement of funds. An alert is a message, not a deposit.

## Open questions for Kevin

- Is 0.25 percentage points the right threshold?
- Should a future alert be email, a phone notification, or only this page?
- Should an alert require a connected wallet, or stay tied to the device?
