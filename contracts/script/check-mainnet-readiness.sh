#!/usr/bin/env bash
# Read-only mainnet-readiness gates. Bash and cast. No transaction, no
# signature, and no private key. PRIVATE_KEY and VERIYIELD_TESTNET_PRIVATE_KEY
# are not read.
#
# Thresholds match src/launch/MainnetReadiness.sol:
#   LAUNCH_CAP=50000000000   50_000 USDC (6 decimals)
#   DELAY_48=172800          48 hours
#   DELAY_72=259200          72 hours
#   BASE_SEPOLIA=84532
#   BASE_MAINNET=8453
#
# From contracts/:
#
#   VERIYIELD_RPC_URL=https://sepolia.base.org \
#   VERIYIELD_HOOK=0x... \
#   VERIYIELD_TIMELOCK48=0x... \
#   VERIYIELD_TIMELOCK72=0x... \
#   VERIYIELD_GUARDIAN_MODULE=0x... \
#   VERIYIELD_DEPLOYER=0x... \
#   ./script/check-mainnet-readiness.sh
#
# Or set VERIYIELD_MANIFEST to a JSON file with hook, timelock48, timelock72,
# guardianModule, and deployer. An env var overrides the same key. A chainId
# in that file must match the RPC. The default RPC is https://sepolia.base.org.
# Mainnet has to set VERIYIELD_RPC_URL.
#
# Chain 8453: a cap above 50_000 USDC, or a delay under 48h / 72h, is FAIL.
# Chain 84532: those same readings are INFO and do not change the exit code.
# An EOA owner, an extra DEFAULT_ADMIN_ROLE holder, or a deployer who still
# holds a timelock role is FAIL on both chains. Any FAIL exits non-zero.
# Any other chain id exits non-zero before the gates run.
set -euo pipefail

if [[ "$#" -ne 0 ]]; then
  echo "FAIL: this script takes no arguments. Pass the RPC and addresses as env vars." >&2
  exit 1
fi

if ! command -v cast >/dev/null 2>&1; then
  echo "FAIL: cast is not on PATH" >&2
  exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
  echo "FAIL: python3 is not on PATH" >&2
  exit 1
fi

LAUNCH_CAP=50000000000
DELAY_48=172800
DELAY_72=259200
BASE_SEPOLIA=84532
BASE_MAINNET=8453
ADMIN_ROLE=0x0000000000000000000000000000000000000000000000000000000000000000
ZERO_ADDR=0x0000000000000000000000000000000000000000

if [[ -n "${VERIYIELD_MANIFEST:-}" && "${VERIYIELD_MANIFEST}" != /* ]]; then
  VERIYIELD_MANIFEST="$(pwd)/${VERIYIELD_MANIFEST}"
fi

cd "$(dirname "$0")/.."

RPC="${VERIYIELD_RPC_URL:-${RPC_URL:-https://sepolia.base.org}}"
MANIFEST_CHAIN=""

if [[ -n "${VERIYIELD_MANIFEST:-}" ]]; then
  if [[ ! -f "$VERIYIELD_MANIFEST" ]]; then
    echo "FAIL: manifest not found: $VERIYIELD_MANIFEST" >&2
    exit 1
  fi
  eval "$(
    python3 - "$VERIYIELD_MANIFEST" <<'PY'
import json, os, re, sys
path = sys.argv[1]
manifest = json.load(open(path))
addr = re.compile(r"^0x[0-9a-fA-F]{40}$")
keys = {
    "hook": "VERIYIELD_HOOK",
    "timelock48": "VERIYIELD_TIMELOCK48",
    "timelock72": "VERIYIELD_TIMELOCK72",
    "guardianModule": "VERIYIELD_GUARDIAN_MODULE",
    "deployer": "VERIYIELD_DEPLOYER",
}
for key, env in keys.items():
    if os.environ.get(env):
        continue
    value = manifest.get(key)
    if not isinstance(value, str) or not addr.match(value):
        raise SystemExit(f"manifest missing {key}")
    print(f"{env}={value}")
if manifest.get("chainId") is not None:
    chain = int(manifest["chainId"])
    if chain <= 0:
        raise SystemExit("manifest chainId")
    print(f"MANIFEST_CHAIN={chain}")
PY
  )"
fi

HOOK="${VERIYIELD_HOOK:-}"
TL48="${VERIYIELD_TIMELOCK48:-}"
TL72="${VERIYIELD_TIMELOCK72:-}"
GMOD="${VERIYIELD_GUARDIAN_MODULE:-}"
DEPLOYER="${VERIYIELD_DEPLOYER:-}"

lc() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
word() { printf '%s' "$1" | awk '{print $1}'; }
is_addr() { [[ "$1" =~ ^0x[0-9a-fA-F]{40}$ ]]; }
is_uint() { [[ "$1" =~ ^[0-9]+$ ]]; }

require_addr() {
  if ! is_addr "$2"; then
    echo "FAIL: $1 is missing or not an address" >&2
    exit 1
  fi
  if [[ "$(lc "$2")" == "$(lc "$ZERO_ADDR")" ]]; then
    echo "FAIL: $1 is the zero address" >&2
    exit 1
  fi
}

require_addr "VERIYIELD_HOOK" "$HOOK"
require_addr "VERIYIELD_TIMELOCK48" "$TL48"
require_addr "VERIYIELD_TIMELOCK72" "$TL72"
require_addr "VERIYIELD_GUARDIAN_MODULE" "$GMOD"
require_addr "VERIYIELD_DEPLOYER" "$DEPLOYER"

passes=0
infos=0
fails=0
record() {
  local status="$1"
  shift
  printf '%s: %s\n' "$status" "$*"
  case "$status" in
    PASS) passes=$((passes + 1)) ;;
    INFO) infos=$((infos + 1)) ;;
    FAIL) fails=$((fails + 1)) ;;
    *) echo "FAIL: bad status $status" >&2; exit 1 ;;
  esac
}

cast_word() {
  local errfile out
  errfile="$(mktemp)"
  if ! out="$("$@" 2>"$errfile")"; then
    echo "FAIL: cast command failed" >&2
    cat "$errfile" >&2
    rm -f "$errfile"
    exit 1
  fi
  rm -f "$errfile"
  word "$out"
}

chain="$(cast_word cast chain-id --rpc-url "$RPC")"
if [[ "$chain" != "$BASE_SEPOLIA" && "$chain" != "$BASE_MAINNET" ]]; then
  echo "FAIL: unknown chain id $chain (want $BASE_SEPOLIA or $BASE_MAINNET)" >&2
  exit 1
fi
if [[ -n "$MANIFEST_CHAIN" && "$MANIFEST_CHAIN" != "$chain" ]]; then
  echo "FAIL: manifest chain id $MANIFEST_CHAIN does not match RPC chain id $chain" >&2
  exit 1
fi

echo "chain $chain rpc $RPC"

cap="$(cast_word cast call "$HOOK" "cap()(uint256)" --rpc-url "$RPC")"
if ! is_uint "$cap"; then
  echo "FAIL: hook cap is not a number: $cap" >&2
  exit 1
fi
if [[ "$cap" -le "$LAUNCH_CAP" ]]; then
  record PASS "hook cap $cap is within launch cap $LAUNCH_CAP"
elif [[ "$chain" == "$BASE_MAINNET" ]]; then
  record FAIL "hook cap $cap is above launch cap $LAUNCH_CAP"
else
  record INFO "hook cap $cap is above launch cap $LAUNCH_CAP; accepted on testnet"
fi

check_delay() {
  local label="$1" addr="$2" minimum="$3" hours="$4" delay
  delay="$(cast_word cast call "$addr" "getMinDelay()(uint256)" --rpc-url "$RPC")"
  if ! is_uint "$delay"; then
    echo "FAIL: $label getMinDelay is not a number: $delay" >&2
    exit 1
  fi
  if [[ "$delay" -ge "$minimum" ]]; then
    record PASS "$label getMinDelay $delay meets ${hours}h ($minimum)"
  elif [[ "$chain" == "$BASE_MAINNET" ]]; then
    record FAIL "$label getMinDelay $delay is shorter than ${hours}h ($minimum)"
  else
    record INFO "$label getMinDelay $delay is shorter than ${hours}h ($minimum); accepted on testnet"
  fi
}

check_delay "timelock48" "$TL48" "$DELAY_48" 48
check_delay "timelock72" "$TL72" "$DELAY_72" 72

owner="$(cast_word cast call "$GMOD" "OWNER_SAFE()(address)" --rpc-url "$RPC")"
if ! is_addr "$owner"; then
  echo "FAIL: OWNER_SAFE is not an address: $owner" >&2
  exit 1
fi
owner_size="$(cast_word cast codesize "$owner" --rpc-url "$RPC")"
if ! is_uint "$owner_size"; then
  echo "FAIL: OWNER_SAFE code size is not a number: $owner_size" >&2
  exit 1
fi
if [[ "$owner_size" -gt 0 ]]; then
  record PASS "OWNER_SAFE $owner code size $owner_size"
else
  record FAIL "OWNER_SAFE $owner code size 0 (EOA, not a Safe or contract)"
fi

# OpenZeppelin TimelockController is AccessControl, not enumerable. The holder
# set is the RoleGranted minus RoleRevoked log for DEFAULT_ADMIN_ROLE, from
# the block where the timelock code first appears through the latest block.
admin_holders() {
  local tl="$1"
  python3 - "$RPC" "$tl" <<'PY'
import json, subprocess, sys, time

rpc, timelock = sys.argv[1], sys.argv[2]
admin = "0x" + "00" * 32

def run(args):
    return subprocess.run(args, text=True, capture_output=True)

def must(args):
    result = run(args)
    if result.returncode != 0:
        sys.stderr.write(result.stderr)
        raise SystemExit(result.returncode or 1)
    return result.stdout

def keccak(sig):
    return must(["cast", "keccak", sig]).strip().lower()

granted_topic = keccak("RoleGranted(bytes32,address,address)")
revoked_topic = keccak("RoleRevoked(bytes32,address,address)")

def codesize(block):
    out = must(["cast", "codesize", timelock, "--rpc-url", rpc, "--block", str(block)])
    return int(out.split()[0])

def as_int(value):
    if isinstance(value, int):
        return value
    text = str(value).strip()
    return int(text, 16) if text.startswith(("0x", "0X")) else int(text)

latest = int(must(["cast", "block-number", "--rpc-url", rpc]).strip())
if codesize(latest) == 0:
    raise SystemExit("timelock has no code")

lo = 0
span = 1
while True:
    probe = latest - span
    if probe <= 0:
        lo = 0
        break
    if codesize(probe) == 0:
        lo = probe
        break
    span *= 2
hi = latest
while lo + 1 < hi:
    mid = (lo + hi) // 2
    if codesize(mid) == 0:
        lo = mid
    else:
        hi = mid
deploy = hi if codesize(lo) == 0 else lo

def fetch(start, end, query_size):
    cmd = [
        "cast", "logs", "--json", "--rpc-url", rpc, "--address", timelock,
        "--from-block", str(start), "--to-block", str(end), "-j", "4",
    ]
    if query_size:
        cmd.extend(["--query-size", str(query_size)])
    return run(cmd)

chosen = None
last_err = "log range probe failed"
for size in (100000, 50000, 49999, 10000, 2000, 500, 200, 100):
    end = min(latest, deploy + size - 1)
    result = fetch(deploy, end, None)
    if result.returncode == 0:
        chosen = size
        break
    last_err = (result.stderr or result.stdout or last_err).strip()
if chosen is None:
    raise SystemExit(last_err)

result = fetch(deploy, "latest", chosen)
if result.returncode != 0:
    time.sleep(1)
    result = fetch(deploy, "latest", chosen)
if result.returncode != 0:
    sys.stderr.write(result.stderr)
    raise SystemExit(result.returncode or 1)

raw = result.stdout.strip() or "[]"
logs = json.loads(raw)
events = []
for entry in logs:
    if entry.get("removed"):
        continue
    topics = [topic.lower() for topic in entry.get("topics", [])]
    if len(topics) < 3:
        continue
    if topics[0] not in (granted_topic, revoked_topic):
        continue
    if topics[1] != admin:
        continue
    account = "0x" + topics[2][-40:]
    events.append((
        as_int(entry["blockNumber"]),
        as_int(entry["logIndex"]),
        topics[0] == granted_topic,
        account,
    ))
events.sort()
holders = set()
for _block, _index, is_grant, account in events:
    if is_grant:
        holders.add(account)
    else:
        holders.discard(account)

print(
    f"note: {timelock} admin logs from block {deploy} query-size {chosen} "
    f"events {len(events)} holders {len(holders)}",
    file=sys.stderr,
)
for account in sorted(holders):
    print(account)
PY
}

judge_admin() {
  local label="$1" tl="$2" rc="$3" holders="$4"
  if [[ "$rc" -ne 0 ]]; then
    record FAIL "$label DEFAULT_ADMIN_ROLE could not be enumerated"
    return
  fi
  local count=0 only="" line listed=""
  while IFS= read -r line; do
    [[ -z "$line" ]] && continue
    count=$((count + 1))
    only="$line"
    listed="$listed $line"
  done <<<"$holders"
  local self zero
  self="$(cast_word cast call "$tl" "hasRole(bytes32,address)(bool)" "$ADMIN_ROLE" "$tl" --rpc-url "$RPC")"
  zero="$(cast_word cast call "$tl" "hasRole(bytes32,address)(bool)" "$ADMIN_ROLE" "$ZERO_ADDR" --rpc-url "$RPC")"
  if [[ "$count" -eq 1 && "$only" == "$(lc "$tl")" && "$self" == "true" && "$zero" == "false" ]]; then
    record PASS "$label DEFAULT_ADMIN_ROLE held only by $tl"
  else
    record FAIL "$label DEFAULT_ADMIN_ROLE holders:${listed:- <none>} hasRole(self)=$self hasRole(0)=$zero"
  fi
}

admin_dir="$(mktemp -d)"
admin_holders "$TL48" >"$admin_dir/48.out" 2>"$admin_dir/48.note" &
admin_pid48=$!
admin_holders "$TL72" >"$admin_dir/72.out" 2>"$admin_dir/72.note" &
admin_pid72=$!
admin_rc48=0
admin_rc72=0
wait "$admin_pid48" || admin_rc48=$?
wait "$admin_pid72" || admin_rc72=$?
cat "$admin_dir/48.note"
judge_admin "timelock48" "$TL48" "$admin_rc48" "$(cat "$admin_dir/48.out")"
cat "$admin_dir/72.note"
judge_admin "timelock72" "$TL72" "$admin_rc72" "$(cat "$admin_dir/72.out")"
rm -rf "$admin_dir"

PROPOSER_ROLE="$(cast keccak "PROPOSER_ROLE")"
EXECUTOR_ROLE="$(cast keccak "EXECUTOR_ROLE")"
CANCELLER_ROLE="$(cast keccak "CANCELLER_ROLE")"

check_deployer() {
  local label="$1" tl="$2" held="" name role has
  for name in DEFAULT_ADMIN PROPOSER EXECUTOR CANCELLER; do
    case "$name" in
      DEFAULT_ADMIN) role="$ADMIN_ROLE" ;;
      PROPOSER) role="$PROPOSER_ROLE" ;;
      EXECUTOR) role="$EXECUTOR_ROLE" ;;
      CANCELLER) role="$CANCELLER_ROLE" ;;
    esac
    has="$(cast_word cast call "$tl" "hasRole(bytes32,address)(bool)" "$role" "$DEPLOYER" --rpc-url "$RPC")"
    if [[ "$has" != "false" ]]; then
      held="$held $name"
    fi
  done
  if [[ -z "$held" ]]; then
    record PASS "$label deployer $DEPLOYER holds no timelock role"
  else
    record FAIL "$label deployer $DEPLOYER holds$held"
  fi
}

check_deployer "timelock48" "$TL48"
check_deployer "timelock72" "$TL72"

echo "result: $passes pass, $infos info, $fails fail"
if [[ "$fails" -gt 0 ]]; then
  exit 1
fi
exit 0
