# Who should be allowed to add an allocator

This note is for Kevin. It does not change any contract. Two-key is not turned on.

## What `setAllocator` does

The vault lets only a short list of contracts move money into or out of the Aave strategy. An **allocator** is an address on that list. The keeper is meant to be one. A person or a bot that is not on the list cannot move that money.

`setAllocator` is the switch that adds or removes an address from the list. Today only the 72-hour timelock can flip it. After the timelock delay, one authorized executor can finish the call. The guardian does not have to agree a second time.

Adding an allocator does not by itself move funds. It gives that address the right to ask the guard to move funds, still inside the caps, the idle floor, the daily budget, and the cooldown.

## Option A — keep one key (today)

The owner path (the timelock, driven by the proposer and the executor) can add or remove an allocator alone.

**What this is good at.** Replacing a keeper, or turning a keeper off, can finish after the timelock delay without waiting for a second person. Testnet drills stay short. The live v2 keeper grant was designed this way.

**What can go wrong.** If the proposer and executor keys are stolen, or if one person holds both, that person can add a bad allocator after the delay. The delay is the only pause. On testnet the delay is 60 seconds, so the pause is short. A bad allocator still cannot ignore the guard's caps, but it can move funds inside those caps.

## Option B — require two keys

Adding an allocator would also need the guardian (or Kevin's Safe) to confirm, the same idea as shutdown after two-key is latched.

**What this is good at.** A stolen timelock key is not enough to add a new allocator. Someone else has to agree. That matches the rule already used when a limit is loosened.

**What can go wrong.** A lost or busy second key can block a needed keeper swap, including an emergency removal if removal is put behind the same rule. The extra step is easy to skip in a hurry, or to rubber-stamp. Testnet delay plus a second signature makes every drill slower. Removing an allocator is a safety action; putting removal behind two keys can slow a response.

## Neutral comparison

| | One key (timelock alone) | Two keys (timelock plus guardian) |
| --- | --- | --- |
| Speed to add or replace a keeper | Faster after the delay | Slower; needs a second confirmation |
| Stolen timelock key | Can add an allocator after the delay | Cannot add one without the second key |
| Lost guardian / Safe | Does not block allocator changes | Can block allocator changes |
| Matches current code | Yes | Needs a contract change and a new deploy |
| Testnet 60-second delay | Short pause only | Short pause plus a second party |

Neither option moves funds by itself. Neither option replaces the caps on the guard. The choice is how many people must agree before a new address is trusted to use those caps.

This repository leaves the one-key path in place. Kevin decides whether a later change should require two keys, and whether that rule should cover adding an allocator, removing one, or both.
