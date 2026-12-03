# CRE deploy access: how to check it, how to request it

**Rule: nothing gets deployed until Kevin says so.** The VeriYield CRE workflow in `cre/` is for local simulation only. Nothing in this repo deploys, activates, uploads, or registers a workflow, and nobody should run `cre workflow deploy` or `cre workflow activate` for it without Kevin's explicit go-ahead.

This guide uses only what the CRE CLI prints in its own `--help` output and Chainlink's CRE docs (https://docs.chain.link/cre). If a step here ever disagrees with `cre <command> --help`, trust the CLI.

## The short version

| Goal | Command | Does it change anything? |
| --- | --- | --- |
| Install the CLI and confirm it works | `cre version` | No |
| Sign in | `cre login` | Saves your sign-in on this machine |
| See who you are signed in as, and whether Deploy Access is on | `cre whoami` | No |
| Try the workflow safely on your own machine | `cre workflow simulate ...` (see below) | No, it never deploys |
| Check deploy access, or ask for it | `cre account access` | **Can submit a request.** Only run it when you are ready to deploy. |

## Step by step

### 1. Sign in (`cre login`)

`cre login` opens a browser window where you sign in (password, plus 2FA if your account uses it) and then saves your credentials. The browser has to be opened on the **same computer that runs the CLI**, because the sign-in finishes by sending a message back to the CLI on that machine.

If you cannot use a browser (CI, automation), the CLI also accepts an API key through the `CRE_API_KEY` environment variable instead. Create keys at https://app.chain.link (Account Settings). Never commit an API key or a `.env` file.

`cre logout` signs out and deletes the stored credentials.

### 2. Check your account (`cre whoami`)

```bash
cre whoami
```

It prints your email, organization ID and organization name, and a **Deploy Access** line. For VeriYield at the time of writing it reads:

```
Organization Name: VeriYield
Deploy Access:     Not enabled
```

"Not enabled" is expected and fine. You can still simulate. You just cannot deploy yet.

### 3. Simulate locally (no deploy access needed)

Simulation needs you to be logged in, but not Deploy Access. From the `cre/` directory (the one containing `project.yaml`):

```bash
cd cre/peg-rate-verification && bun install && cd ..
cre workflow simulate peg-rate-verification \
  --target simulation-settings \
  --non-interactive \
  --trigger-index 0
```

- `--target simulation-settings` picks the target defined in `project.yaml` and the workflow's `workflow.yaml`.
- `--trigger-index 0` runs the first (and only) trigger, the cron trigger, once.
- Do **not** add `--broadcast`. That flag sends real transactions to a test network. This workflow only reads data.
- `simulation-settings` is the mainnet monitor: 39 read-only checks (including two cross-chain divergence checks) on Ethereum, Base, Arbitrum, OP Mainnet, Polygon and Avalanche, using the public RPCs listed in `project.yaml`. No private key or secret is needed.
- A healthy run ends with `PASS: 39/39 checks passed (severity ok)`. Anything else prints the failed checks and an `ALERT [CRITICAL]` or `ALERT [WARNING]` line.

To check the live Base Sepolia testnet vault instead (also read-only, public RPC `https://sepolia.base.org`), use the other target:

```bash
cre workflow simulate peg-rate-verification \
  --target sepolia-settings \
  --non-interactive \
  --trigger-index 0
```

A healthy run ends with `PASS: 20/20 checks passed (severity ok)`.

Both targets are simulation-only. Neither one deploys anything. What each check means is in [cre/README.md](../cre/README.md), what to do when one fails is in [cre-alert-runbook.md](cre-alert-runbook.md), and every address with its source is in [cre-feeds.md](cre-feeds.md).

### 4. Deploy access is gated by CRE Early Access

Deploying a workflow requires **CRE Early Access**. It is granted per organization, and `cre whoami` shows the current state in its Deploy Access line. Besides Early Access, the CRE docs list these prerequisites for deploying, depending on the registry you target:

- a logged-in CLI (`cre login`) or a `CRE_API_KEY`;
- a successful non-broadcast simulation (step 3);
- for the **onchain** registry only: a linked funded wallet (`cre account link-key`) and an RPC URL for each chain in `project.yaml`;
- for the **private** registry (Chainlink-hosted): no wallet, RPC URL or gas, but it is a beta feature that the organization must have enabled.

Which registry VeriYield would use is a decision for later, and it is Kevin's call.

### 5. Check or request access (`cre account access`)

```bash
cre account access
```

From the CLI's own help: *"Check your deployment access status or request access to deploy workflows."* It takes no flags of its own.

In plain words: if your organization already has access it tells you so. If it does not, it can walk you through submitting a request for access, which includes describing what you want to use CRE for. That is a real request sent to Chainlink, so **run it only when VeriYield is actually ready to deploy and Kevin has said go.** Do not run it just to "see what happens."

After the request, wait for Chainlink's approval, then run `cre whoami` again. When Deploy Access shows as enabled, the prerequisites in step 4 are the next things to line up.

### 6. What deploy would look like (for later, not now)

For reference only. These commands are listed in `cre workflow --help`. **Do not run them for the VeriYield workflow until Kevin says so:**

- `cre workflow deploy` deploys to the registry,
- `cre workflow activate` / `cre workflow pause` start and stop a deployed workflow,
- `cre workflow delete` removes a deployed workflow.

The current workflow's `workflow.yaml` carries the note "Do not deploy this workflow." Before any deployment the team would also need to decide what the workflow should do on a real schedule, because today it only reads and reports.

## Remaining steps for Kevin, when he is ready to deploy

Nothing below has been done, and none of it should be done until Kevin says go.

1. **Confirm the plan.** Decide that a deployed workflow is worth having. Today the workflow only reads and reports; a deployed one would run on a schedule (`config.*.json` says every 15 minutes) and nothing in this repo consumes its output yet. Decide where alerts should go. The workflow already has an alert hook, off by default (`alerting` in both configs, see [cre/README.md](../cre/README.md#alert-delivery-off-by-default)); turning it on needs a relay you own that authenticates, rate-limits and drops repeated `dedupeKey`s, and its `https://` URL in the config. Keep the relay URL out of git if it embeds a token.
2. **Run `cre whoami`** and confirm you are signed in as the VeriYield organization (`cre login` if not). Deploy Access currently reads "Not enabled".
3. **Run `cre account access` yourself** (an interactive prompt). It submits the Early Access request, which asks you to describe your use case. Suggested description: a read-only workflow that monitors Chainlink USDC/USD, ETH/USD and native-token feeds on six chains (including cross-chain divergence), the Base/Arbitrum/OP sequencer uptime feeds, Aave V3 USDC supply rates and the VeriYield Base Sepolia testnet vault's backing, and reports pass/fail with alert severity to a team-owned alert relay.
4. **Wait for Chainlink to approve**, then run `cre whoami` again. Deploy Access should show as enabled.
5. **Choose a registry** (Kevin's call): the Chainlink-hosted *private* registry needs no wallet, RPC URL or gas but is beta and must be enabled for the organization; the *onchain* registry needs a linked funded wallet (`cre account link-key`) and an RPC URL for each chain.
6. **Run `npm run predeploy`** in `cre/peg-rate-verification`. It runs every gate in one command (static checks, tsc, unit and handler tests, address re-verification against Chainlink/Aave sources, `cre whoami`, and both real simulations) and must end with `ALL 13 GATES PASSED`. See [cre-predeploy.md](cre-predeploy.md). It never deploys. `npm run monitor:report` gives the human-readable status.
7. **Add a real deploy target.** Today's `workflow.yaml` targets carry a "do not deploy" note and a registry setting marked "not used in simulation". A deploy target needs a deliberate choice of registry (step 5) and, for the Sepolia vault, the final addresses from the Vault bot's committed manifest in place of the ones taken from its report.
8. **Only then** run `cre workflow deploy`, and `cre workflow activate` if Kevin approves activation.

## Who does what

- **Anyone on the team:** run `cre whoami` and simulate as often as you like.
- **Only after Kevin says go:** `cre account access`, then any `cre workflow deploy` / `activate`.
