# Solana recent activity: security review and design

This is a design only. No route, parser, or UI is included in this change. The page stays read-only. A later implementation must not sign, build a transaction, or move funds.

## Recommendation

Add a separate `GET /api/solana-activity` route. Do not add methods to `/api/solana-rpc`.

The balance proxy allowlist is only `getBalance` and `getTokenAccountsByOwner`, with strict parameter checks, a 16 KiB request cap, a 4 MiB response cap, and batches of at most 5. `getTransaction` replies are large and client-chosen. Putting them on that proxy would let a caller pick methods and addresses through a general JSON-RPC body. A dedicated route builds the two calls itself, returns a small summary, and leaves the balance proxy unchanged.

Reuse the existing server-only RPC URL and fallback already used by the balance proxy. Do not add a new environment variable that holds a URL, and do not copy those values into the client or into logs.

## 1. RPC methods

Two methods are enough:

- `getSignaturesForAddress` on the connected wallet, `commitment: confirmed`, `limit` fixed at 10. The server sets the limit. The client cannot raise it.
- `getTransaction` for each returned signature, `encoding: jsonParsed`, `maxSupportedTransactionVersion: 0`, `commitment: confirmed`.

No `getBlock`, no `searchTransactionHistory` without a cap, no unbounded `before`/`until` walk, and no client-supplied encoding. Versioned transactions need `maxSupportedTransactionVersion: 0` or the node returns an error for them. The parser must skip a transaction it cannot parse.

The route accepts one query field, `address`, and nothing else. The address must match the same base58 shape the balance proxy already checks (32–44 characters, no `0`, `O`, `I`, or `l`). The server then calls the RPC with that address only. The browser never sends a method name.

Cost shape of one page load: 1 signature call plus at most 10 transaction calls. That is why this does not belong on the balance proxy, whose response cap is 4 MiB and whose batch cap is 5.

## 2. Abuse and cost controls

`getTransaction` is the expensive call. Controls:

- Fixed limit 10. Do not accept a `limit` query. 20 is the most to consider later, and only after a phone pass at 10.
- Per IP: 10 requests per minute, 1 in flight. A tighter cap than the balance proxy (60 per minute, 4 in flight) because each activity request fans out.
- Per session: reuse the existing HttpOnly session cookie if it is present, and allow 6 activity requests per minute for that cookie. A missing or bad cookie is rejected the same way a balance POST is rejected. Do not mint a second cookie type for this route.
- Same-origin check: same rule as the balance proxy GET (matching `Origin` when present, otherwise `Sec-Fetch-Site: same-origin`). Cross-site calls get 403 with a generic body.
- Timeouts: 5 seconds per upstream call, 8 seconds for the whole handler. Cancel the rest when the budget is spent and return a partial result.
- Response caps: 256 KiB per upstream body. If a body is larger, drop that transaction and count it as unreadable. The JSON sent to the browser is a summary, capped at 32 KiB. Do not forward raw `meta.logMessages` or account key lists.
- Cache: in-memory, about 45 seconds, keyed by the address inside the process only. `Cache-Control: private, no-store` so a shared CDN cannot store it. Do not write the key to logs.
- Fallback: on HTTP 429, 5xx, or timeout, try the existing fallback RPC once. If both fail, return a generic error. Do not include the upstream body or host in the response.
- No redirects on the upstream fetch.

## 3. Untrusted chain data

`jsonParsed` still contains strings chosen by programs: memos, log lines, and names. Treat every string from a transaction as untrusted.

- Classify only from a fixed set of program ids and instruction names the server knows. Everything else is `unknown`.
- A memo, if shown at all, is plain text: strip tags and control characters, cap at 80 characters, and drop the memo if it contains a URL-like token (`http`, `https`, `//`, or a scheme followed by `:`). Do not turn it into HTML, Markdown, or a link.
- Do not render images from chain data. Activity rows use the same initials treatment as token labels, from the local name map only.
- Do not render any link whose host or path comes from the transaction.
- An explorer link, if Kevin wants one, is optional and built only as a fixed host plus the signature. The signature must already have passed a base58 check. The host is a constant in the server or client, not read from the chain and not taken from the query string. This design does not choose the host. See the open questions.
- Amounts: use integer fields (`lamports`, token `amount`) and a decimals integer from 0 to 18. If decimals are missing or out of range, show the raw integer and the word `unscaled`. Do not trust a symbol that arrives inside the transaction. Use the local mint map. Otherwise show the short mint and `Unverified token`, same as the portfolio.

## 4. Privacy

- The route reads activity only for the address the connected wallet already selected. The page does not call it until a wallet is connected, and it does not accept a second address.
- The server cannot prove the caller owns that address without a signature. This design does not add a signature. The trust model matches balance reads: the client names an address, and rate limits stop bulk history lookups. See the open questions if that is not acceptable.
- Do not log the address, the signatures, or the transaction bodies. A log line may include the HTTP status, the duration, and a short error class such as `timeout` or `bad-address`.
- Error responses say `unavailable` or `invalid address` and do not echo the address.
- Do not send the address to analytics. Do not store the list in `localStorage`.

## 5. What a row shows, and failure states

Each row has a time, a short signature (first 4, ellipsis, last 4), a direction when known (`in` or `out`), an amount when known, and one of these labels:

- `Kamino deposit` or `Kamino withdraw`, only when the program id is on a fixed Kamino list and the parsed instruction name is one the server has mapped. If the program matches but the instruction does not, the label is `Kamino`, not a guessed deposit or withdraw.
- `Token transfer` for SPL Token or Token-2022 `transfer` or `transferChecked` where the wallet is the source or destination owner. Symbol and name come from the local map, or the row is unverified.
- `SOL transfer` for a System Program `transfer` where the wallet is the source or destination. Amount is lamports displayed as SOL.
- `Unknown` for every other program, and for a transaction whose meta says it failed. Failed rows show `Failed` and no logs.

Empty: signature list length 0 shows `No recent activity`. That is not an error.

Loading: a short skeleton, same idea as the portfolio.

Failure: `Activity could not be loaded` and a Retry button. If a previous summary is still on screen, keep it and add `Activity may be stale`.

Partial: at least one `getTransaction` failed or was over the size cap. Show the rows that parsed and the line `Some transactions could not be read`.

The list is the newest 10 signatures for the wallet address only. It will miss a transfer that appears only on a token-account address. That miss is accepted for the first version so the route does not fan out across every token account.

## 6. Test plan and rollout

Tests before any UI:

- Parser fixtures: system transfer in and out, `transferChecked`, a Kamino-shaped instruction with a known name, a Kamino program with an unknown instruction, a failed transaction, a memo containing a tag and a URL, an unknown program, missing decimals.
- The fixture for the memo must assert the URL is not present in the row and that `<` does not survive.
- Route tests: extra query keys rejected, limit cannot be passed, address shape rejected, cross-origin rejected, upstream body over 256 KiB dropped, client JSON under 32 KiB.
- A log spy asserts the address and signature do not appear.
- No live mainnet call in CI. Fixtures only.

Rollout:

1. This document. No code.
2. A later pull request with the route, parser, and tests. No page change. The balance proxy file is not edited.
3. A later pull request with a read-only list on `/solana`, skeleton, empty, error, and partial states.
4. Kevin checks it on a phone before anyone treats it as finished.

Do not start step 2 until the open questions below are answered, or until Kevin says to use the defaults in those questions.

## 7. Open questions for Kevin

- Is 10 signatures enough, or do you want 20 despite the extra `getTransaction` calls?
- Should failed transactions appear as `Unknown` / `Failed`, or be hidden?
- Do you want an explorer link at all? If yes, which single host should be the constant? It must not come from the transaction.
- Which Kamino program ids should count, and which instruction names map to deposit versus withdraw? Until that list is confirmed, those rows should stay `Kamino` or `Unknown`.
- Is it acceptable that the server trusts the connected page to send its own address, with no signature, the same way balances work?
- Is `confirmed` commitment acceptable, knowing a recent row can still be rolled back, or should the list wait for `finalized`?
- Should the first version stay on the wallet address only, and skip token-account histories, so a token transfer that does not list the wallet can be missing?
