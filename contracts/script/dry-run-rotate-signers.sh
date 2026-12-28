#!/usr/bin/env bash
# Fork dry-run of the v2 signer rotation. Never broadcasts and never reads a key.
# Impersonation happens inside the Solidity script with vm.prank. This wrapper
# does not pass --broadcast and does not export a private key.
# Uses the same BASE_SEPOLIA_RPC_URL as the Foundry fork tests. If that RPC is
# down, this command fails the same way `forge test` does.
set -euo pipefail
cd "$(dirname "$0")/.."

RPC="${BASE_SEPOLIA_RPC_URL:-https://sepolia.base.org}"
export BASE_SEPOLIA_RPC_URL="$RPC"

# makeAddr("veriyield.rotate.placeholder.proposerA") and proposerB.
# makeAddr("veriyield.rotate.placeholder.guardian") and allocator.
# Placeholders, not Kevin's wallets. Override the variables to print calldata
# for real addresses. Overriding them still does not broadcast.
PLACEHOLDER_A=0x278153327E62d01aa0702a1941b58942ABf08f2F
PLACEHOLDER_B=0xa31Cf7629D1c9409fCE0Ed25E9260D0FAeC60249
PLACEHOLDER_GUARDIAN=0xBfF6a0Aba2a3a09e3B20211D8F11f55c7D4b7FdD
PLACEHOLDER_ALLOCATOR=0x6cD52D32Cb7102D8bed2303e11b8f12e8B5D7BFe

export NEW_PROPOSERS="${NEW_PROPOSERS:-$PLACEHOLDER_A,$PLACEHOLDER_B}"
export NEW_GUARDIAN="${NEW_GUARDIAN:-$PLACEHOLDER_GUARDIAN}"
export NEW_ALLOCATOR="${NEW_ALLOCATOR:-$PLACEHOLDER_ALLOCATOR}"
# Unset so executors and cancellers default to NEW_PROPOSERS inside the script.
unset NEW_EXECUTORS || true
unset NEW_CANCELLERS || true
unset VERIYIELD_TESTNET_PRIVATE_KEY || true
unset PRIVATE_KEY || true

# Public RPC caps eth_getLogs at 200 blocks. Walk both timelocks from the
# creation block to the head here, in parallel, and require every role event
# to sit in that creation block. The Solidity script then replays that block.
ROLE_LOG_START=68038503
export VERIYIELD_ROLE_LOG_HEAD="$ROLE_LOG_START"

python3 - "$RPC" "$ROLE_LOG_START" <<'PY'
import json, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

rpc, start_s = sys.argv[1], sys.argv[2]
start = int(start_s)

granted = "0x2f8788117e7eff1d82e926ec794901d17c78024a50270940304540a733656f0d"
revoked = "0xf6391f5c32d9c69d2a47ea670b442974b53935d1edc7fd64eb21e047a839171b"
names = {
    "0xb09aa5aeb3702cfd50b6b62bc4532604938f21248a27a1d5ca736082b6819cc1": "PROPOSER_ROLE",
    "0xd8aa0f3194971a2a116679f7c2090f6939c8d4e01a2a8d7e41d55e5351469e63": "EXECUTOR_ROLE",
    "0xfd643c72710c63c0180259aba6b2d05451e3591a24e58b62239378085726f783": "CANCELLER_ROLE",
    "0x" + "0" * 64: "DEFAULT_ADMIN_ROLE",
}
timelocks = [
    "0xf0039755b96fc96351c2c8e6637d0de0958ffeca",
    "0xcb417c1fd988f13b82202dca146a2f3c03a768c2",
]
expected = {
    (timelocks[0], "DEFAULT_ADMIN_ROLE", timelocks[0]),
    (timelocks[0], "PROPOSER_ROLE", "0x4b7a2251f58d5f0472c144e6b4ddf6365000abd2"),
    (timelocks[0], "PROPOSER_ROLE", "0x76360b6e54132e35f009ba5c9467221093b33f75"),
    (timelocks[0], "EXECUTOR_ROLE", "0x4b7a2251f58d5f0472c144e6b4ddf6365000abd2"),
    (timelocks[0], "EXECUTOR_ROLE", "0x76360b6e54132e35f009ba5c9467221093b33f75"),
    (timelocks[0], "CANCELLER_ROLE", "0x4b7a2251f58d5f0472c144e6b4ddf6365000abd2"),
    (timelocks[0], "CANCELLER_ROLE", "0x76360b6e54132e35f009ba5c9467221093b33f75"),
    (timelocks[0], "CANCELLER_ROLE", "0x919fc3584d159f512279447f723e8a8fa2d8c3fd"),
    (timelocks[1], "DEFAULT_ADMIN_ROLE", timelocks[1]),
    (timelocks[1], "PROPOSER_ROLE", "0x4b7a2251f58d5f0472c144e6b4ddf6365000abd2"),
    (timelocks[1], "PROPOSER_ROLE", "0x76360b6e54132e35f009ba5c9467221093b33f75"),
    (timelocks[1], "EXECUTOR_ROLE", "0x4b7a2251f58d5f0472c144e6b4ddf6365000abd2"),
    (timelocks[1], "EXECUTOR_ROLE", "0x76360b6e54132e35f009ba5c9467221093b33f75"),
    (timelocks[1], "CANCELLER_ROLE", "0x4b7a2251f58d5f0472c144e6b4ddf6365000abd2"),
    (timelocks[1], "CANCELLER_ROLE", "0x76360b6e54132e35f009ba5c9467221093b33f75"),
    (timelocks[1], "CANCELLER_ROLE", "0x919fc3584d159f512279447f723e8a8fa2d8c3fd"),
}

def head_block():
    payload = {"jsonrpc": "2.0", "id": 1, "method": "eth_blockNumber", "params": []}
    req = urllib.request.Request(
        rpc, data=json.dumps(payload).encode(),
        headers={"content-type": "application/json", "user-agent": "cast/1.10.1"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return int(json.loads(resp.read().decode())["result"], 16)

def fetch(pair):
    fr, to = pair
    payload = {
        "jsonrpc": "2.0", "id": 1, "method": "eth_getLogs",
        "params": [{
            "address": timelocks,
            "fromBlock": hex(fr),
            "toBlock": hex(to),
            "topics": [[granted, revoked]],
        }],
    }
    body = json.dumps(payload).encode()
    last = "rpc failed"
    for attempt in range(5):
        try:
            req = urllib.request.Request(
                rpc, data=body,
                headers={"content-type": "application/json", "user-agent": "cast/1.10.1"},
            )
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = json.loads(resp.read().decode())
            if "error" in data:
                raise RuntimeError(str(data["error"]))
            return data["result"]
        except Exception as exc:
            last = str(exc)
            time.sleep(0.3 * (attempt + 1))
    raise RuntimeError(last)

end = head_block()
chunks = []
fr = start
while fr <= end:
    to = min(end, fr + 199)
    chunks.append((fr, to))
    fr = to + 1

logs = []
errors = []
with ThreadPoolExecutor(max_workers=12) as pool:
    futures = [pool.submit(fetch, pair) for pair in chunks]
    for fut in as_completed(futures):
        try:
            logs.extend(fut.result())
        except Exception as exc:
            errors.append(str(exc)[:300])
if errors:
    print("role log walk failed:", errors[0], file=sys.stderr)
    sys.exit(1)

events = []
for item in logs:
    if item.get("removed"):
        continue
    topics = [t.lower() for t in item["topics"]]
    kind = "grant" if topics[0] == granted else "revoke" if topics[0] == revoked else ""
    if not kind:
        continue
    block = int(item["blockNumber"], 16)
    if block != start:
        print(f"role event outside creation block {block}", file=sys.stderr)
        sys.exit(1)
    role = names.get(topics[1], topics[1])
    account = "0x" + topics[2][-40:]
    events.append((block, int(item["logIndex"], 16), item["address"].lower(), kind, role, account))
events.sort()
state = {}
for _, _, addr, kind, role, account in events:
    state[(addr, role, account)] = kind == "grant"
active = {key for key, on in state.items() if on}
if active != expected:
    print("role table mismatch", file=sys.stderr)
    print("missing", sorted(expected - active), file=sys.stderr)
    print("extra", sorted(active - expected), file=sys.stderr)
    sys.exit(1)
print(f"role logs {len(events)} events, all in block {start}, head {end}, chunks {len(chunks)}")
print("active holders match SEC, CL, the guardian module canceller, and each timelock admin")
PY

for arg in "$@"; do
  if [[ "$arg" == "--broadcast" || "$arg" == "--private-key" || "$arg" == "--unlocked" ]]; then
    echo "refusing: this dry-run never broadcasts and never reads a key" >&2
    exit 1
  fi
done

live="deployments/base-sepolia.json"
before="$(cksum "$live")"
next="deployments/base-sepolia.next.json"
next_before=""
if [[ -f "$next" ]]; then
  next_before="$(cksum "$next")"
fi

echo "NEW_PROPOSERS=${NEW_PROPOSERS}"
echo "placeholders: default NEW_PROPOSERS are makeAddr labels, not live wallets"
echo "NEW_GUARDIAN=${NEW_GUARDIAN}"
echo "NEW_ALLOCATOR=${NEW_ALLOCATOR}"
echo "===== RotateV2Signers ====="
rotate_log="$(mktemp)"
set +e
forge script script/RotateV2Signers.s.sol --tc RotateV2Signers -vv >"$rotate_log" 2>&1
rotate_status=$?
set -e
cat "$rotate_log"
if [[ "$rotate_status" -ne 0 ]]; then
  if grep -q "VaultAlreadyShut" "$rotate_log"; then
    echo "===== RotateV2Signers vault already shut ====="
    echo "the live v2 vault is shut; rotation rehearsal stops at that gate"
  else
    rm -f "$rotate_log"
    exit "$rotate_status"
  fi
else
  echo "===== RotateV2Signers ok ====="
fi
rm -f "$rotate_log"

after="$(cksum "$live")"
if [[ "$before" != "$after" ]]; then
  echo "live manifest changed during dry-run" >&2
  exit 1
fi
if [[ -f "$next" ]]; then
  if [[ -z "$next_before" ]]; then
    echo "candidate manifest was created during dry-run" >&2
    exit 1
  fi
  next_after="$(cksum "$next")"
  if [[ "$next_before" != "$next_after" ]]; then
    echo "candidate manifest changed during dry-run" >&2
    exit 1
  fi
fi
echo "manifests unchanged"
echo "dry-run only; no broadcast"
