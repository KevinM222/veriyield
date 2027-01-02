# CRE keeper adapter

`VeriYieldCreKeeperAdapter` is the Chainlink CRE consumer for `TestnetKeeper.poke()`. It is a separate contract from `VeriYieldCreReceiver`. The receiver's actions 1, 2, and 3 stay the trading and allocation reports. This adapter's only action is 4. Its nonce stream is its own, so a keeper report cannot move the trading receiver's nonce, and the other way around.

Kevin's decision on 16 Dec 2026: use CRE for the keeper instead of Chainlink Automation, and the keeper trigger may report and allocate. `poke()` does both. There is no Automation upkeep in this repo.

Nothing here is a broadcast, a workflow registration, or a role grant. `script/DeployCreKeeperAdapter.s.sol` forks Base Sepolia and deploys in the simulation. `--broadcast` reverts. Registration waits for Kevin's go-ahead. The keeper address is a constructor immutable. The dry-run binds the live v1 keeper `0x50fbcf3d2BF63C923b8f710A82AA919714B06513`, because no v2 keeper is set. A later v2 keeper is a new deployment of this same contract.

The adapter holds no tokens and grants no roles. It does not need trader or allocator. `poke()` is permissionless. The keeper, not the adapter, is the allocator. On a freshly deployed guard, granting that keeper needs `proposeAllocator` from timelock 72 and `confirmAllocator` from the guardian. Deploy-time bootstrap can write an initial allocator only before `sealBootstrap`.

The JSON ABI is [contracts/abi/VeriYieldCreKeeperAdapter.json](../contracts/abi/VeriYieldCreKeeperAdapter.json). The off-chain encoder is `cre/peg-rate-verification/creKeeperReport.ts` (`npm run keeper:cre` from that directory). It builds this body, reads `preview()` to decide if a poke is due, and prints what a workflow would transmit. It does not sign, broadcast, or deploy. The command and a sample are in [agent-2-keeper.md](agent-2-keeper.md). When the adapter address is unset, that command is a labeled preview and does not invent a receiver.

## Who may call

Only an allow-listed forwarder. The dry-run allow-lists one:

| | |
| --- | --- |
| Production KeystoneForwarder | `0xF8344CFd5c43616a4366C34E3EEE75af79a74482` |

The constructor and `setForwarder` revert `SimForwarder` for the simulation forwarder `0x82300bd7c3958625581cc2F77bC6464dcEcDF3e5`. Do not point `cre workflow simulate --broadcast` at this adapter. That path belongs on `CreSimThrowaway`.

The TL72 timelock adds or removes forwarders and workflow tuples. Adding a forwarder, adding a tuple, clearing or extending a tuple expiry, raising `maxNonceGap`, and lowering `minGas` need the guardian two-key switch. On the mainnet profile they also need a one-shot arm. The guardian calls the adapter's own functions:

| Arm | Hash armed for the current generation |
| --- | --- |
| `confirmWorkflowAdd(id, plaintextName, owner, expiry)` | `keccak256(abi.encode("workflow", id, name, owner, expiry, generation))` |
| `confirmWorkflowExpiry(id, plaintextName, owner, expiry)` | `keccak256(abi.encode("workflowExpiry", id, name, owner, expiry, generation))` |
| `confirmForwarder(forwarder)` | `keccak256(abi.encode("forwarder", forwarder, generation))` |
| `confirmMaxNonceGap(gap)` | `keccak256(abi.encode("nonceGap", gap, generation))` |
| `confirmMinGas(floor)` | `keccak256(abi.encode("minGas", floor, generation))` |

`GuardianModule.confirmOperation` does not arm this contract. The adapter never reads that mapping. When the guardian is a Safe, the Safe calls `confirmWorkflowAdd`, `confirmWorkflowExpiry`, `confirmForwarder`, `confirmMaxNonceGap`, or `confirmMinGas` on the adapter directly. The module address can also call them, because the adapter treats the module as a guardian. There is no way to arm a later generation in advance. TL72 spends the arm. The same confirmation does not authorize the loosening again.

The testnet profile leaves `requiresLooseningConfirm()` false, so once `twoKeyShutdown` is on, TL72 can loosen without that arm. The mainnet profile sets `requiresLooseningConfirm()` true (`enforceSafeThreshold` true, `testnetMode` false). The constructor rejects combining those two flags. `PostDeployAssertions` reverts a mainnet launch that does not report `requiresLooseningConfirm()`.

The guardian, or the guardian module, can `pause()`. A paused adapter discards the report and does not call `poke`. The timelock can `unpause()` as well. Every mainnet chain id (1, 8453, 42161, 10, 137, 43114) reverts `MainnetBlocked` in the constructor and at the start of `onReport`. Testnet deploys take the chain selector and production KeystoneForwarder from `ChainConfig`. The simulation forwarder `0x82300bd7c3958625581cc2F77bC6464dcEcDF3e5` stays rejected.

The rebalancer adapter takes an explicit `sequencerMode`. `REAL` requires a live codeful uptime feed and a grace period strictly longer than one hour after recovery. `NONE` is allowed only on Ethereum, Polygon, and Avalanche, and those chains still apply the USDC/USD staleness check. A testnet sequencer bypass is never valid on a mainnet chain id.

## Launch order

1. Deploy the adapter with the workflow id, name, and owner. Do not broadcast a mainnet deploy without that chain's own approval.
2. Write the per-chain CRE config from the deployment manifest. Do not invent addresses.
3. Register the workflow on the public onchain registry owned by the Safe.
4. Any workflow update changes its id. That change needs the 72h timelock and the guardian on every chain.

CCIP 2.0 chain selectors stay the values in `ChainConfig` and the manifests. A selector mismatch discards the report. Solana stays peg-monitor-only and has no CRE writes.

## Deploy checklist

Before any contract is granted trader or allocator:

- `isForwarder(0x82300bd7c3958625581cc2F77bC6464dcEcDF3e5)` must succeed, return exactly 32 bytes, and decode to false.
- That call must finish inside the 50,000 gas `CreSimGuard` probe. A proxy whose `isForwarder` is a fallback plus a delegatecall is often refused, even when the answer would have been false. Give that contract its own cheap `isForwarder` that returns false.
- A revert, a short or long return, or true is refused. An EOA is still allowed.

On a fresh guard, `setAllocator(who, true)` reverts `TwoKeyRequired`. The add path is `proposeAllocator` plus `confirmAllocator`. The probe is still a guardrail on that add.

The live v1 keeper was deployed before `isForwarder` existed. A call to `isForwarder` on `0x50fbcf3d2BF63C923b8f710A82AA919714B06513` hits the fallback and reverts `NoCustody` (`0x8ff99c6e`). A new `setAllocator(keeper, true)` would fail that probe. The keeper is already an allocator on the v1 guard, and this adapter does not grant the role again. A replacement keeper compiled from the current `TestnetKeeper` returns false from `isForwarder`.

## Security

**K-1.** The adapter is constructible only with a real workflow tuple. The constructor signature is unchanged:

```solidity
constructor(Init memory init, address[] memory forwarders)

struct Init {
    address keeper;
    address guardianModule;
    address timelock;
    uint64 chainSelector;
    bytes32 workflowId;
    string workflowName;
    address workflowOwner;
}
```

The constructor reverts `BadParams` for a zero `workflowId`, a zero `workflowOwner`, an empty or whitespace-only `workflowName`, a zero `chainSelector`, or a zero / codeless keeper, guardian module, or timelock. It reverts `SimForwarder` for the simulation forwarder `0x82300bd7c3958625581cc2F77bC6464dcEcDF3e5` in `forwarders` or as `workflowOwner`. It reverts `PlaceholderWorkflow` for the dry-run placeholders already named in this repo:

| Placeholder | Value |
| --- | --- |
| Keeper workflow id | `keccak256("veriyield.cre.keeper.placeholder")` = `0x2388e24843619304ea20dd1173a5ff6847de77149d274e2035046dffb837fbd5` |
| Receiver workflow id | `keccak256("veriyield.cre.workflow.placeholder")` = `0x500458b7d0296adb61feb026e083bcaf242063d3621c1b9d7966cc978f7f3c01` |
| Owner A | `0x278153327E62d01aa0702a1941b58942ABf08f2F` |
| Owner B | `0xa31Cf7629D1c9409fCE0Ed25E9260D0FAeC60249` |

`setWorkflow` uses the same checks. `contracts/script/DeployCreKeeperAdapter.s.sol` still holds the keeper placeholder tuple as the unset default, and the constructor rejects that tuple. The no-broadcast go-ahead dry-run sets `CRE_KEEPER_WORKFLOW_ID`, `CRE_KEEPER_WORKFLOW_NAME`, and `CRE_KEEPER_WORKFLOW_OWNER` to an obviously fake test-only tuple so the simulation can deploy. Those values are not a live CRE workflow. A real deploy still waits for the tuple `cre workflow deploy` prints. The v2 redeploy script must pass that real tuple. Adding a workflow later with `setWorkflow` still needs `twoKeyShutdown`.

A deploy script should read the tuple from the environment, after `cre workflow deploy` (or `cre workflow hash`) has printed it. Suggested names, matching the constructor fields:

| Env var | Constructor field |
| --- | --- |
| `CRE_KEEPER_WORKFLOW_ID` | `init.workflowId` (`bytes32`, `0x` + 64 hex chars) |
| `CRE_KEEPER_WORKFLOW_NAME` | `init.workflowName` (plaintext name; the adapter stores the encoded `bytes10`) |
| `CRE_KEEPER_WORKFLOW_OWNER` | `init.workflowOwner` (the CRE deployer address) |

Chainlink documents the workflow id as a 64-character hex string computed from the owner, the workflow name, the compiled binary, the config, and the secrets hash ([Verifying Workflows](https://docs.chain.link/cre/guides/operations/verifying-workflows-ts)). Do not invent an id. Registration and deploy wait for Kevin.

## Metadata

Same 64-byte packed layout as the receiver:

```text
abi.encodePacked(bytes32 workflowId, bytes10 workflowName, address workflowOwner, bytes2 reportId)
```

Any other length is discarded (`BadMetadata`). The allow-list key is `keccak256(abi.encode(workflowId, encodedName, workflowOwner))`. `encodedName` is the `bytes10` in the metadata. `encodeWorkflowName` does the SHA-256 / first-10-hex-characters step. The dry-run placeholder plaintext is `veriyield-keeper`, which encodes as `0x30383835353361616138`. The constructor now rejects that placeholder id. The placeholder id is

`0x2388e24843619304ea20dd1173a5ff6847de77149d274e2035046dffb837fbd5`

(`keccak256("veriyield.cre.keeper.placeholder")`). The placeholder owner is `0x278153327E62d01aa0702a1941b58942ABf08f2F`. Pass the tuple `cre workflow deploy` prints into the adapter constructor. See K-1. That deploy waits for Kevin.

An expired tuple is discarded (`WorkflowExpired`) and does not move the nonce.

## Report body

```solidity
abi.encode(
    uint8 action,       // 4
    uint64 nonce,
    uint64 expiry,      // unix seconds
    uint64 chainSelector, // 10344971235874465080 on Base Sepolia
    address receiver,   // this adapter, not the keeper
    bytes payload       // empty
)
```

| Action | Value | Payload |
| --- | --- | --- |
| keeper poke | 4 | empty `bytes` (length 0) |

Any other action, including 1, 2, and 3, reverts `UnknownAction`. A non-empty payload reverts `BadPayload`. Both reverts leave the nonce where it was, and the forwarder can retry.

`chainSelector` must equal the value stored at construction. `receiver` must equal this adapter. Either mismatch is discarded (`WrongChain` or `WrongReceiver`) and does not move `highestSeenNonce`.

## Nonce

Nonces are a small increasing counter. A report runs only when `nonce > lastNonce` and `nonce <= max(lastNonce, highestSeenNonce) + maxNonceGap`. The gap starts at 1000 and cannot be set above 1,000,000. A nonce outside the gap is discarded as `NonceGap` and does not move `highestSeenNonce`.

`highestSeenNonce` advances only after the forwarder, the workflow tuple, the chain selector, and this adapter have matched. A later discard, including a reverted `poke`, still counts, so a run of failures cannot push the next honest nonce outside the gap.

A successful `poke` sets `lastNonce`. That includes a poke that returns `(false, false)`. A second delivery of that nonce is `StaleNonce` and does not call `poke` again.

A reverted `poke` emits `ReportRejected` with `CallFailed`, leaves `lastNonce` unchanged, and returns without reverting. The forwarder stores that transmission as success and will not deliver those same bytes again. The workflow can submit the same nonce on a new transmission. `InsufficientGas` is the exception: it reverts the report, so the forwarder records a failure and can retry that transmission. The nonce is not consumed in either failure.

TL72 can `resetNonce(uint64)` with no two-key confirmation. The new value must be greater than `lastNonce` and no further than `max(lastNonce, highestSeenNonce) + maxNonceGap`.

## What poke does on the live keeper

Read-only `eth_call` against `https://sepolia.base.org` at block 72,520,493, and a Base Sepolia fork at block 72,524,124 on 16 Dec 2026. No transaction was sent.

`preview()` at the head: `canReport` false (`TOO_SOON`), `canAllocate` true, current debt 4,000,066, target debt 6,500,082. `poke()` returns `(false, true)` and does not revert. The report is skipped. The allocation runs. Measured gas for that direct call on the fork: 370,732.

Warping the fork 12 hours, so a report is also due: `poke()` returns `(true, true)`. Measured gas: 416,798.

When there is nothing to report and nothing to allocate, the keeper returns `(false, false)` and does not revert. The adapter treats that as success. It emits `KeeperPoked` with both flags false, emits `ReportAccepted`, consumes the nonce, and returns. The forwarder does not retry it. The idle delivery on the fork, the nonce after the heavy poke, used 237,222 gas through the production forwarder and did not revert. Replaying the heavy nonce after that did not call `poke` again.

## Gas

`minGas` starts at 500,000 and cannot be set under that or above 2,000,000. Lowering it needs the guardian arm on the mainnet profile. Before `poke`, `gasleft()` must be at least `minGas`. The call then gets the EIP-150 63/64 stipend, about 492,000 when the floor is 500,000. That covers the 416,798 heavy poke and a poke that burns about 423,000 (63/64 of 500,000 is the room; 423,000 needs about 430,000 at the check).

Measured through the production forwarder `report()` on the same fork:

| Path | Gas |
| --- | ---: |
| Live heavy poke (report and allocate) inside `onReport` | 540,681 |
| Idle poke inside `onReport` | 237,222 |
| `onReport` around a poke that burns 422,826 gas | 544,677 |
| Forwarder `report()` around that same 422,826-gas poke | 615,436 |

The workflow `gasLimit` to use is 950,000, inside the allowed 900,000 to 1,000,000 band. 615,436 fits under 950,000, with room of about 334,000. It also fits under 900,000. `minGas` stays 500,000.

## Interface

`onReport(bytes metadata, bytes report)` is the only CRE entry. `supportsInterface` accepts `IReceiver` (`0x805f2132` is not assumed here; use the JSON ABI) and ERC-165.

State the encoder or a runbook reads:

| | |
| --- | --- |
| `ACTION_POKE()` | `uint8` 4 |
| `BASE_SEPOLIA_FORWARDER()` | production forwarder |
| `KEEPER()` | immutable keeper |
| `GUARDIAN_MODULE()` `TIMELOCK()` `CHAIN_SELECTOR()` | wiring |
| `isForwarder(address)` | allow-list. False for the simulation forwarder |
| `allowedWorkflows(bytes32)` `workflowExpiry(bytes32)` | tuple allow-list |
| `lastNonce()` `highestSeenNonce()` `paused()` | delivery cursor |
| `minGas()` `maxNonceGap()` | floors, with the generation getters beside them |
| `encodeWorkflowName(string)` `workflowKey(bytes32,bytes10,address)` | tuple helpers |

Admin, all timelock except pause and the `confirm*` arms: `pause()`, `unpause()`, `setForwarder(address,bool)`, `setWorkflow(bytes32,string,address,bool,uint64)`, `setMaxNonceGap(uint64)`, `resetNonce(uint64)`, `setMinGas(uint256)`, `confirmWorkflowAdd`, `confirmWorkflowExpiry`, `confirmForwarder`, `confirmMaxNonceGap`, `confirmMinGas`.

Events: `ReportAccepted(bytes32,uint64,uint8,address)`, `ReportRejected(bytes32,uint64,uint8,bytes4)`, `KeeperPoked(bytes32,uint64,bool,bool)`, `ForwarderUpdated`, `WorkflowUpdated`, `MinGasUpdated`, `NonceGapUpdated`, `NonceReset`, `ReceiverPaused`, `ReceiverUnpaused`.

Errors: `NotForwarder`, `BadMetadata`, `WorkflowNotAllowed`, `WorkflowExpired`, `StaleNonce`, `NonceGap`, `ResetNotForward`, `SimForwarder`, `PlaceholderWorkflow`, `Expired`, `WrongChain`, `WrongReceiver`, `UnknownAction`, `BadPayload`, `ReportPaused`, `NotGovernor`, `NotGuardian`, `TwoKeyRequired`, `BadParams`, `CallFailed`, `InsufficientGas`, `MainnetBlocked`, `WrongDeploymentChain(uint256)`, `NoCustody`.

`receive()` reverts `NoCustody`. There is no sweep and no role setter.
