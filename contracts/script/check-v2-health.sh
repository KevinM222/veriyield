#!/usr/bin/env bash
# Read-only health check for the live Base Sepolia v2 deployment.
# Uses cast (and python3 for values that do not fit in a shell integer, and for
# the timelock admin log walk). No transactions, no signatures, and no private key.
#
# Refuses every chain id other than 84532 before any other check.
# Prints PASS, WARN, or FAIL for each item. WARN does not change the exit code.
# Exits non-zero when any item is FAIL.
#
#   BASE_SEPOLIA_RPC_URL   default https://sepolia.base.org
#   VERIYIELD_VAULT_LENS   optional VaultLens address; skipped when unset or codeless
set -uo pipefail

RPC="${BASE_SEPOLIA_RPC_URL:-https://sepolia.base.org}"

# v2, Base Sepolia 84532.
V2_VAULT=0xf12bbAFe6C26C402aF2C056080bf2bD682E040D0
V2_STRATEGY=0xF601913951B09889067BaDC2ebD582ec9366db46
V2_HOOK=0x8E9EE4FB5Df8896CAb08fef0052BAbDC9F3c18b7
V2_GUARDIAN_MODULE=0x919Fc3584D159f512279447f723e8a8Fa2d8c3FD
V2_GUARD=0xad43fbe4e03a87db6f4e741eb7a89b0b8ece2aae
V2_REPORTER=0x0d0eed81ade020a29eb483d660d73162f5ba550f
V2_ROLE_MANAGER=0x8D81219A877117A613F2Ce6aF68EF843cF1de325
TL48=0xf0039755b96FC96351C2C8e6637d0De0958fFeCa
TL72=0xCb417C1Fd988f13b82202dcA146A2f3c03a768c2
MIGRATOR=0xDe26205a831414cd11e2d94FE58daff629c1b848

# v1 vault, its keeper, and the v1 allocator guard that keeper is registered on.
V1_VAULT=0x1c324c6Ea6F5619A8f53c0C706D2035bc661d5c2
V1_KEEPER=0x50fbcf3d2BF63C923b8f710A82AA919714B06513
V1_GUARD=0xc0ce57d45B5028fA982ddd9683069F5830b711E5

FEED=0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165
SEC=0x4b7a2251F58d5f0472c144e6b4DdF6365000AbD2
CL=0x76360B6e54132e35F009BA5C9467221093b33f75
DEPLOYER=0x578edcA76bEA1d0C7a3542b003FEE8A462F813a5
GUARDIAN=0xb1d573Af3cD813530858E675a977DC9D29E51d89
ZERO=0x0000000000000000000000000000000000000000

# OracleDepositHook uses BaseConstants.STALENESS (24h heartbeat + 1h). The hook
# rejects a round only when age is greater than this limit.
HEARTBEAT=86400
STALE_LIMIT=90000
# Testnet timelocks are constructed with TestnetConstants.DELAY.
EXPECT_DELAY=60
# BaseConstants.DEPOSIT_CAP / VaultLens.LAUNCH_CAP. Report the live cap; do not
# treat a different Sepolia cap as a failure.
LAUNCH_CAP=50000000000
ADMIN_ROLE=0x0000000000000000000000000000000000000000000000000000000000000000

PASSES=0
WARNS=0
FAILS=0
NOW=0
CAST_ERR=""

pass() { PASSES=$((PASSES + 1)); printf 'PASS: %s\n' "$*"; }
warn() { WARNS=$((WARNS + 1)); printf 'WARN: %s\n' "$*"; }
fail() { FAILS=$((FAILS + 1)); printf 'FAIL: %s\n' "$*"; }
skip() { printf 'SKIP: %s\n' "$*"; }
lc() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
same_addr() { [[ "$(lc "$1")" == "$(lc "$2")" ]]; }
field() { printf '%s\n' "$1" | awk -v n="$2" 'NR == n { print $1; exit }'; }

# ncmp OP A B -> status 0 when the comparison holds. OP is GT GE LT LE EQ NE.
ncmp() {
  python3 -c 'import sys
op, a, b = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
ok = {"GT": a > b, "GE": a >= b, "LT": a < b, "LE": a <= b, "EQ": a == b, "NE": a != b}[op]
raise SystemExit(0 if ok else 1)' "$1" "$2" "$3"
}

fmt_units() {
  python3 -c 'import sys
n, d = int(sys.argv[1]), int(sys.argv[2])
sign = "-" if n < 0 else ""
n = abs(n)
scale = 10 ** d
print(f"{sign}{n // scale}.{n % scale:0{d}d}")' "$1" "$2"
}

if ! command -v cast >/dev/null 2>&1; then
  echo "FAIL: cast is not on PATH" >&2
  exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
  echo "FAIL: python3 is not on PATH" >&2
  exit 1
fi

ERRF=$(mktemp)
trap 'rm -f "$ERRF"' EXIT

# Destination name must not be __var or __out. Bash dynamic scope would hide it.
run_cast() {
  local __var=$1
  shift
  local __out
  if __out=$(cast "$@" --rpc-url "$RPC" 2>"$ERRF"); then
    printf -v "$__var" '%s' "$__out"
    return 0
  fi
  CAST_ERR=$(tr '\n' ' ' <"$ERRF" | cut -c1-200)
  return 1
}

chain=""
if ! run_cast chain chain-id; then
  echo "FAIL: could not read chain id from $RPC (${CAST_ERR:-rpc error})"
  exit 1
fi
chain=$(field "$chain" 1)
if [[ "$chain" != "84532" ]]; then
  echo "FAIL: chain id $chain refused; this check runs only on Base Sepolia (84532)"
  exit 1
fi

block=""
ts=""
if ! run_cast block block-number; then
  fail "block number: ${CAST_ERR:-rpc error}"
else
  block=$(field "$block" 1)
fi
if ! run_cast ts block latest -f timestamp; then
  fail "block timestamp: ${CAST_ERR:-rpc error}"
else
  NOW=$(field "$ts" 1)
fi
if [[ -n "$block" && -n "$NOW" ]]; then
  pass "chain id 84532 block $block timestamp $NOW"
fi

check_code() {
  local name=$1 addr=$2 raw n
  if ! run_cast raw codesize "$addr"; then
    fail "code at $name $addr: ${CAST_ERR:-read failed}"
    return
  fi
  n=$(field "$raw" 1)
  if [[ -z "$n" || "$n" == "0" ]]; then
    fail "no code at $name $addr"
  else
    pass "code present at $name $addr ($n bytes)"
  fi
}

check_code "v2 vault" "$V2_VAULT"
check_code "v2 strategy" "$V2_STRATEGY"
check_code "v2 hook" "$V2_HOOK"
check_code "v2 guardian module" "$V2_GUARDIAN_MODULE"
check_code "v2 allocator guard" "$V2_GUARD"
check_code "v2 reporter" "$V2_REPORTER"
check_code "v2 role manager" "$V2_ROLE_MANAGER"
check_code "timelock 48" "$TL48"
check_code "timelock 72" "$TL72"
check_code "migrator" "$MIGRATOR"
check_code "keeper" "$V1_KEEPER"

check_feed() {
  local raw answer updated round answered age hours hook_feed
  if ! run_cast raw call "$FEED" "latestRoundData()(uint80,int256,uint256,uint256,uint80)"; then
    fail "feed latestRoundData: ${CAST_ERR:-read failed}"
    return
  fi
  round=$(field "$raw" 1)
  answer=$(field "$raw" 2)
  updated=$(field "$raw" 4)
  answered=$(field "$raw" 5)
  if [[ -z "$round" || -z "$answer" || -z "$updated" || -z "$answered" ]]; then
    fail "feed latestRoundData could not be decoded"
    return
  fi
  if ncmp GT "$answer" 0; then
    pass "feed answer $answer ($(fmt_units "$answer" 8) USD) is positive"
  else
    fail "feed answer $answer is not positive"
  fi
  if ncmp EQ "$updated" 0; then
    fail "feed updatedAt is 0"
  elif [[ -n "$NOW" ]] && ncmp GT "$updated" "$NOW"; then
    fail "feed updatedAt $updated is after block timestamp $NOW"
  elif [[ -n "$NOW" ]]; then
    age=$((NOW - updated))
    hours=$(python3 -c 'import sys; print(f"{int(sys.argv[1]) / 3600:.2f}")' "$age")
    if ncmp GT "$age" "$STALE_LIMIT"; then
      fail "feed age ${age}s (${hours}h) is above the hook stale limit ${STALE_LIMIT}s (25h); updatedAt $updated"
    elif ncmp GT "$age" "$HEARTBEAT"; then
      warn "feed age ${age}s (${hours}h) is above 24h and within the hook stale limit ${STALE_LIMIT}s (25h); updatedAt $updated"
    else
      pass "feed age ${age}s (${hours}h) is within 24h; updatedAt $updated; hook stale limit ${STALE_LIMIT}s"
    fi
  else
    fail "feed age was not computed because the block timestamp was not read"
  fi
  if ncmp EQ "$round" 0; then
    fail "feed roundId is 0"
  elif ncmp LT "$answered" "$round"; then
    fail "feed round incomplete: answeredInRound $answered < roundId $round"
  else
    pass "feed round complete: roundId $round answeredInRound $answered"
  fi
  if run_cast hook_feed call "$V2_HOOK" "priceFeed()(address)"; then
    hook_feed=$(field "$hook_feed" 1)
    if same_addr "$hook_feed" "$FEED"; then
      pass "hook price feed is $hook_feed"
    else
      fail "hook price feed is $hook_feed, expected $FEED"
    fi
  else
    fail "hook priceFeed: ${CAST_ERR:-read failed}"
  fi
}

check_feed

# Prints one word on stdout. Status 1 and a FAIL when the call does not return.
read_word() {
  local raw
  if ! run_cast raw "$@"; then
    return 1
  fi
  field "$raw" 1
}

report_vault() {
  local label=$1 vault=$2 assets supply pps maxd shutdown hook paused_until unpaused paused=0
  assets=$(read_word call "$vault" "totalAssets()(uint256)") || {
    fail "$label totalAssets: ${CAST_ERR:-read failed}"
    return
  }
  supply=$(read_word call "$vault" "totalSupply()(uint256)") || {
    fail "$label totalSupply: ${CAST_ERR:-read failed}"
    return
  }
  pps=$(read_word call "$vault" "pricePerShare()(uint256)") || {
    fail "$label pricePerShare: ${CAST_ERR:-read failed}"
    return
  }
  maxd=$(read_word call "$vault" "maxDeposit(address)(uint256)" "$ZERO") || {
    fail "$label maxDeposit: ${CAST_ERR:-read failed}"
    return
  }
  pass "$label totalAssets $assets ($(fmt_units "$assets" 6) USDC), totalSupply $supply ($(fmt_units "$supply" 6) shares), pricePerShare $pps ($(fmt_units "$pps" 6)), maxDeposit $maxd ($(fmt_units "$maxd" 6) USDC)"

  if shutdown=$(read_word call "$vault" "isShutdown()(bool)"); then
    :
  elif shutdown=$(read_word call "$vault" "shutdown()(bool)"); then
    :
  else
    shutdown=""
    warn "$label shutdown state is not exposed"
  fi

  hook=$(read_word call "$vault" "deposit_hook()(address)") || hook=""
  if [[ -z "$hook" || "$(lc "$hook")" == "$(lc "$ZERO")" ]]; then
    warn "$label deposit hook is not set; pause state was not read"
  else
    unpaused=$(read_word call "$hook" "launchUnpaused()(bool)") || {
      fail "$label launchUnpaused: ${CAST_ERR:-read failed}"
      unpaused=""
    }
    paused_until=$(read_word call "$hook" "pausedUntil()(uint256)") || {
      fail "$label pausedUntil: ${CAST_ERR:-read failed}"
      paused_until=""
    }
    if [[ -n "$unpaused" && -n "$paused_until" ]]; then
      if [[ "$unpaused" != "true" ]]; then
        paused=1
      elif [[ "$paused_until" != "0" && -n "$NOW" ]] && ncmp GT "$paused_until" "$NOW"; then
        paused=1
      fi
      if [[ "$paused" == "1" ]]; then
        warn "$label deposits paused (launchUnpaused $unpaused, pausedUntil $paused_until, hook $hook)"
      else
        pass "$label deposits are not paused (launchUnpaused $unpaused, pausedUntil $paused_until, hook $hook)"
      fi
    fi
  fi

  if [[ "$shutdown" == "true" ]]; then
    fail "$label is shut down"
  elif [[ "$shutdown" == "false" ]]; then
    pass "$label is not shut down"
  fi
}

report_vault "v2" "$V2_VAULT"
report_vault "v1" "$V1_VAULT"

check_cap() {
  local cap limit
  cap=$(read_word call "$V2_HOOK" "cap()(uint256)") || {
    fail "v2 hook cap: ${CAST_ERR:-read failed}"
    return
  }
  if ncmp EQ "$cap" "$LAUNCH_CAP"; then
    pass "v2 hook cap $cap ($(fmt_units "$cap" 6) USDC); plan launch cap $LAUNCH_CAP (50000.000000 USDC) is configured"
  else
    pass "v2 hook cap $cap ($(fmt_units "$cap" 6) USDC); plan launch cap $LAUNCH_CAP (50000.000000 USDC) is not the configured testnet cap"
  fi
  if limit=$(read_word call "$V2_VAULT" "deposit_limit()(uint256)"); then
    pass "v2 vault deposit_limit $limit ($(fmt_units "$limit" 6) USDC)"
  else
    pass "v2 vault deposit_limit is not exposed; the hook cap is the deposit cap"
  fi
}

check_cap

check_strategy() {
  local bound activation debt total vault_debt shut raw
  bound=$(read_word call "$V2_VAULT" "strategy()(address)") || {
    fail "v2 vault strategy(): ${CAST_ERR:-read failed}"
    bound=""
  }
  if ! run_cast raw call "$V2_VAULT" "strategies(address)(uint256,uint256,uint256,uint256)" "$V2_STRATEGY"; then
    fail "v2 strategies($V2_STRATEGY): ${CAST_ERR:-read failed}"
    return
  fi
  activation=$(field "$raw" 1)
  debt=$(field "$raw" 3)
  if [[ -n "$bound" ]] && same_addr "$bound" "$V2_STRATEGY" && ncmp GT "$activation" 0; then
    pass "v2 strategy $V2_STRATEGY is added (vault.strategy matches, activation $activation)"
  else
    fail "v2 strategy $V2_STRATEGY is not added (vault.strategy ${bound:-unread}, activation ${activation:-unread})"
  fi
  total=$(read_word call "$V2_STRATEGY" "totalAssets()(uint256)") || {
    fail "v2 strategy totalAssets: ${CAST_ERR:-read failed}"
    total=""
  }
  vault_debt=$(read_word call "$V2_VAULT" "totalDebt()(uint256)") || vault_debt=""
  if [[ -n "$total" && -n "$debt" ]]; then
    pass "v2 strategy totalAssets $total ($(fmt_units "$total" 6) USDC); current debt $debt ($(fmt_units "$debt" 6) USDC); vault totalDebt ${vault_debt:-unread}"
  fi
  shut=$(read_word call "$V2_STRATEGY" "isShutdown()(bool)") || shut=""
  if [[ "$shut" == "true" ]]; then
    warn "v2 strategy is shut down"
  elif [[ "$shut" == "false" ]]; then
    pass "v2 strategy is not shut down"
  else
    warn "v2 strategy shutdown state was not read"
  fi
}

check_strategy

has_role() {
  local tl=$1 role=$2 who=$3 raw
  raw=$(read_word call "$tl" "hasRole(bytes32,address)(bool)" "$role" "$who") || return 1
  printf '%s' "$raw"
}

check_one_role_set() {
  local label=$1 tl=$2 who=$3 name=$4
  local p e c
  p=$(has_role "$tl" "$PROPOSER" "$who") || { fail "$label $name proposer role: ${CAST_ERR:-read failed}"; return; }
  e=$(has_role "$tl" "$EXECUTOR" "$who") || { fail "$label $name executor role: ${CAST_ERR:-read failed}"; return; }
  c=$(has_role "$tl" "$CANCELLER" "$who") || { fail "$label $name canceller role: ${CAST_ERR:-read failed}"; return; }
  if [[ "$p" == "true" && "$e" == "true" && "$c" == "true" ]]; then
    pass "$label $name holds PROPOSER_ROLE, EXECUTOR_ROLE, and CANCELLER_ROLE"
  else
    fail "$label $name roles proposer=$p executor=$e canceller=$c (each must be true)"
  fi
}

check_deployer_roles() {
  local label=$1 tl=$2
  local p e c a
  p=$(has_role "$tl" "$PROPOSER" "$DEPLOYER") || { fail "$label deployer proposer: ${CAST_ERR:-read failed}"; return; }
  e=$(has_role "$tl" "$EXECUTOR" "$DEPLOYER") || { fail "$label deployer executor: ${CAST_ERR:-read failed}"; return; }
  c=$(has_role "$tl" "$CANCELLER" "$DEPLOYER") || { fail "$label deployer canceller: ${CAST_ERR:-read failed}"; return; }
  a=$(has_role "$tl" "$ADMIN_ROLE" "$DEPLOYER") || { fail "$label deployer admin: ${CAST_ERR:-read failed}"; return; }
  if [[ "$p" == "false" && "$e" == "false" && "$c" == "false" && "$a" == "false" ]]; then
    pass "$label deployer holds none of PROPOSER_ROLE, EXECUTOR_ROLE, CANCELLER_ROLE, or DEFAULT_ADMIN_ROLE"
  else
    fail "$label deployer holds a role (proposer=$p executor=$e canceller=$c admin=$a)"
  fi
}

# Walk RoleGranted and RoleRevoked for DEFAULT_ADMIN_ROLE from the timelocks'
# creation block. AccessControl does not enumerate members. Events are applied
# in (block, logIndex) order. The configured RPC is the only endpoint.
scan_admin_holders() {
  local start=$1 endb=$2
  python3 - "$RPC" "$start" "$endb" "$TL48" "$TL72" "$GRANTED" "$REVOKED" "$ADMIN_ROLE" <<'PY'
import json, sys, time, urllib.error, urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed

rpc, start_s, end_s, tl48, tl72, granted, revoked, admin = sys.argv[1:9]
start, end = int(start_s), int(end_s)
addresses = [tl48, tl72]
granted = granted.lower()
revoked = revoked.lower()

class RpcError(Exception):
    def __init__(self, message, range_limited):
        super().__init__(message)
        self.range_limited = range_limited

def range_limited(msg):
    text = msg.lower()
    return "range" in text or "limited to" in text or "too many blocks" in text

def rpc_call(payload):
    body = json.dumps(payload).encode()
    last = "rpc failed"
    for attempt in range(5):
        try:
            req = urllib.request.Request(
                rpc,
                data=body,
                headers={"content-type": "application/json", "user-agent": "cast/1.10.1"},
            )
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = json.loads(resp.read().decode())
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode(errors="replace")
            if range_limited(raw) or exc.code == 413:
                raise RpcError(raw, True) from exc
            last = raw
            if exc.code in (429, 500, 502, 503, 504) and attempt < 4:
                time.sleep(0.4 * (attempt + 1))
                continue
            raise RpcError(raw, False) from exc
        except RpcError:
            raise
        except Exception as exc:
            last = str(exc)
            if attempt < 4:
                time.sleep(0.4 * (attempt + 1))
                continue
            raise RpcError(last, False) from exc
        if "error" in data:
            msg = str(data["error"].get("message", data["error"]))
            if range_limited(msg):
                raise RpcError(msg, True)
            last = msg
            if attempt < 4 and any(s in msg.lower() for s in ("timeout", "rate", "busy", "429")):
                time.sleep(0.4 * (attempt + 1))
                continue
            raise RpcError(msg, False)
        return data["result"]
    raise RpcError(last, False)

def fetch(fr, to):
    return rpc_call({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "eth_getLogs",
        "params": [{
            "address": addresses,
            "fromBlock": hex(fr),
            "toBlock": hex(to),
            "topics": [[granted, revoked], admin],
        }],
    })

def works(span):
    try:
        fetch(start, min(end, start + span))
        return True
    except RpcError as exc:
        if exc.range_limited:
            return False
        raise

def max_span():
    total = end - start
    if total <= 0 or works(total):
        return total
    lo, probe = 1, 1
    while probe < total and works(probe):
        lo = probe
        nxt = min(total, probe * 2)
        if nxt == probe:
            break
        probe = nxt
    if probe >= total and works(total):
        return total
    hi = probe
    while lo + 1 < hi:
        mid = (lo + hi) // 2
        if works(mid):
            lo = mid
        else:
            hi = mid
    return lo

try:
    if works(end - start):
        span = end - start
    else:
        span = max_span()
except RpcError as exc:
    print(f"ERROR {exc}", file=sys.stderr)
    raise SystemExit(2)

if span < 1 and end > start:
    print("ERROR could not find an eth_getLogs span the RPC accepts", file=sys.stderr)
    raise SystemExit(2)

chunks = []
fr = start
while fr <= end:
    to = min(end, fr + span)
    chunks.append((fr, to))
    fr = to + 1

logs = []
errors = []

def load(pair):
    fr, to = pair
    return fetch(fr, to)

with ThreadPoolExecutor(max_workers=8) as pool:
    futures = {pool.submit(load, pair): pair for pair in chunks}
    for fut in as_completed(futures):
        try:
            logs.extend(fut.result())
        except Exception as exc:
            errors.append(str(exc)[:300])

if errors:
    print("ERROR " + errors[0], file=sys.stderr)
    raise SystemExit(2)

events = []
for item in logs:
    if item.get("removed"):
        continue
    topics = [t.lower() for t in item["topics"]]
    if topics[1] != admin.lower():
        continue
    kind = "grant" if topics[0] == granted else "revoke" if topics[0] == revoked else ""
    if not kind:
        continue
    account = "0x" + topics[2][-40:]
    events.append((
        int(item["blockNumber"], 16),
        int(item["logIndex"], 16),
        item["address"].lower(),
        kind,
        account.lower(),
    ))
events.sort()
holders = defaultdict(set)
for _, _, addr, kind, account in events:
    if kind == "grant":
        holders[addr].add(account)
    else:
        holders[addr].discard(account)

print(f"SPAN {span}")
print(f"EVENTS {len(events)}")
print(f"CHUNKS {len(chunks)}")
for addr in (tl48.lower(), tl72.lower()):
    for account in sorted(holders.get(addr, ())):
        print(f"HOLDER {addr} {account}")
PY
}

creation_block() {
  local addr=$1 lo=0 hi mid code try
  hi=$(cast block-number --rpc-url "$RPC" 2>/dev/null) || return 1
  hi=$(field "$hi" 1)
  while (( lo + 1 < hi )); do
    mid=$(( (lo + hi) / 2 ))
    code=""
    for try in 1 2 3; do
      if code=$(cast code "$addr" --block "$mid" --rpc-url "$RPC" 2>/dev/null); then
        break
      fi
      code=""
      sleep 0.2
    done
    if [[ -z "$code" ]]; then
      return 1
    fi
    if [[ "$code" == "0x" ]]; then
      lo=$mid
    else
      hi=$mid
    fi
  done
  printf '%s\n' "$hi"
}

holders_of() {
  local want
  want=$(lc "$1")
  printf '%s\n' "$ADMIN_SCAN" | awk -v w="$want" '$1 == "HOLDER" && $2 == w { print $3 }'
}

check_admin_only() {
  local label=$1 tl=$2 scan_ok=$3
  local -a found=()
  local h live extra name who
  if [[ "$scan_ok" != "yes" ]]; then
    fail "$label DEFAULT_ADMIN_ROLE holders were not proven from logs"
    return
  fi
  while IFS= read -r h; do
    [[ -n "$h" ]] && found+=("$h")
  done < <(holders_of "$tl")
  if [[ "${#found[@]}" == "1" ]] && same_addr "${found[0]}" "$tl"; then
    live=$(has_role "$tl" "$ADMIN_ROLE" "$tl") || {
      fail "$label DEFAULT_ADMIN_ROLE self-check: ${CAST_ERR:-read failed}"
      return
    }
    if [[ "$live" != "true" ]]; then
      fail "$label logs say the timelock holds DEFAULT_ADMIN_ROLE but hasRole is false"
      return
    fi
    pass "$label DEFAULT_ADMIN_ROLE is held only by the timelock $tl"
  elif [[ "${#found[@]}" == "0" ]]; then
    fail "$label DEFAULT_ADMIN_ROLE has no remaining holder in the logs (expected the timelock)"
  else
    fail "$label DEFAULT_ADMIN_ROLE holders:${found[*]} (expected only $tl)"
  fi
  # Backstop: known accounts other than the timelock must not hold admin,
  # including when the log walk and hasRole disagree.
  for name in SEC CL deployer guardian guardian-module zero; do
    case "$name" in
      SEC) who=$SEC ;;
      CL) who=$CL ;;
      deployer) who=$DEPLOYER ;;
      guardian) who=$GUARDIAN ;;
      guardian-module) who=$V2_GUARDIAN_MODULE ;;
      zero) who=$ZERO ;;
    esac
    extra=$(has_role "$tl" "$ADMIN_ROLE" "$who") || {
      fail "$label admin backstop $name: ${CAST_ERR:-read failed}"
      continue
    }
    if [[ "$extra" != "false" ]]; then
      fail "$label $name $who holds DEFAULT_ADMIN_ROLE"
    fi
  done
}

check_timelock() {
  local label=$1 tl=$2 delay open_exec
  delay=$(read_word call "$tl" "getMinDelay()(uint256)") || {
    fail "$label getMinDelay: ${CAST_ERR:-read failed}"
    delay=""
  }
  if [[ -n "$delay" ]]; then
    if ncmp EQ "$delay" "$EXPECT_DELAY"; then
      pass "$label getMinDelay $delay (expected ${EXPECT_DELAY}s on testnet)"
    else
      warn "$label getMinDelay $delay differs from the testnet expectation of ${EXPECT_DELAY}s"
    fi
  fi
  check_one_role_set "$label" "$tl" "$SEC" "owner"
  check_one_role_set "$label" "$tl" "$CL" "proposer2"
  check_deployer_roles "$label" "$tl"
  if ! open_exec=$(has_role "$tl" "$EXECUTOR" "$ZERO"); then
    fail "$label open executor: ${CAST_ERR:-read failed}"
  elif [[ "$open_exec" == "true" ]]; then
    fail "$label EXECUTOR_ROLE is open (granted to the zero address)"
  else
    pass "$label EXECUTOR_ROLE is not open"
  fi
}

PROPOSER=$(cast keccak "PROPOSER_ROLE") || { echo "FAIL: cast keccak PROPOSER_ROLE"; exit 1; }
EXECUTOR=$(cast keccak "EXECUTOR_ROLE") || { echo "FAIL: cast keccak EXECUTOR_ROLE"; exit 1; }
CANCELLER=$(cast keccak "CANCELLER_ROLE") || { echo "FAIL: cast keccak CANCELLER_ROLE"; exit 1; }
GRANTED=$(cast keccak "RoleGranted(bytes32,address,address)") || { echo "FAIL: cast keccak RoleGranted"; exit 1; }
REVOKED=$(cast keccak "RoleRevoked(bytes32,address,address)") || { echo "FAIL: cast keccak RoleRevoked"; exit 1; }

check_timelock "timelock48" "$TL48"
check_timelock "timelock72" "$TL72"

ADMIN_SCAN=""
SCAN_OK=no
created48=$(creation_block "$TL48") || created48=""
created72=$(creation_block "$TL72") || created72=""
if [[ -z "$created48" || -z "$created72" || -z "$block" ]]; then
  fail "could not find timelock creation blocks for the DEFAULT_ADMIN_ROLE log walk"
else
  start=$created48
  if ncmp LT "$created72" "$created48"; then
    start=$created72
  fi
  if ADMIN_SCAN=$(scan_admin_holders "$start" "$block" 2>"$ERRF"); then
    SCAN_OK=yes
    span=$(printf '%s\n' "$ADMIN_SCAN" | awk '$1 == "SPAN" { print $2; exit }')
    events=$(printf '%s\n' "$ADMIN_SCAN" | awk '$1 == "EVENTS" { print $2; exit }')
    chunks=$(printf '%s\n' "$ADMIN_SCAN" | awk '$1 == "CHUNKS" { print $2; exit }')
    pass "DEFAULT_ADMIN_ROLE logs from block $start to $block ($events events, eth_getLogs span $span, $chunks requests)"
    if [[ -z "$events" ]] || ncmp LT "$events" 2; then
      fail "DEFAULT_ADMIN_ROLE log walk returned ${events:-0} events; the self-grant was not observed"
      SCAN_OK=no
    fi
  else
    fail "DEFAULT_ADMIN_ROLE log walk failed: $(tr '\n' ' ' <"$ERRF" | cut -c1-200)"
  fi
fi
check_admin_only "timelock48" "$TL48" "$SCAN_OK"
check_admin_only "timelock72" "$TL72" "$SCAN_OK"

rm_owner=$(read_word call "$V2_ROLE_MANAGER" "OWNER()(address)") || rm_owner=""
if [[ -z "$rm_owner" ]]; then
  fail "role manager OWNER: ${CAST_ERR:-read failed}"
elif same_addr "$rm_owner" "$TL72"; then
  pass "role manager owner is TL72 $rm_owner"
else
  fail "role manager owner is $rm_owner (expected TL72 $TL72)"
fi
vault_rm=$(read_word call "$V2_VAULT" "role_manager()(address)") || vault_rm=""
rm_vault=$(read_word call "$V2_ROLE_MANAGER" "vault()(address)") || rm_vault=""
if [[ -z "$vault_rm" || -z "$rm_vault" ]]; then
  fail "vault role_manager wiring: ${CAST_ERR:-read failed}"
elif same_addr "$vault_rm" "$V2_ROLE_MANAGER" && same_addr "$rm_vault" "$V2_VAULT"; then
  pass "v2 vault role_manager is $vault_rm and that manager's vault is v2"
else
  fail "role manager wiring: vault.role_manager=$vault_rm roleManager.vault=$rm_vault"
fi

owner_safe=$(read_word call "$V2_GUARDIAN_MODULE" "OWNER_SAFE()(address)") || owner_safe=""
if [[ -z "$owner_safe" ]]; then
  fail "GuardianModule OWNER_SAFE: ${CAST_ERR:-read failed}"
elif same_addr "$owner_safe" "$SEC"; then
  pass "GuardianModule OWNER_SAFE $owner_safe (temporary SEC)"
else
  fail "GuardianModule OWNER_SAFE $owner_safe (expected temporary SEC $SEC)"
fi

check_migrator() {
  local mv1 mv2 masset v1asset v2asset usdc s1 s2
  mv1=$(read_word call "$MIGRATOR" "v1()(address)") || { fail "migrator v1: ${CAST_ERR:-read failed}"; return; }
  mv2=$(read_word call "$MIGRATOR" "v2()(address)") || { fail "migrator v2: ${CAST_ERR:-read failed}"; return; }
  masset=$(read_word call "$MIGRATOR" "asset()(address)") || { fail "migrator asset: ${CAST_ERR:-read failed}"; return; }
  v1asset=$(read_word call "$V1_VAULT" "asset()(address)") || { fail "v1 asset: ${CAST_ERR:-read failed}"; return; }
  v2asset=$(read_word call "$V2_VAULT" "asset()(address)") || { fail "v2 asset: ${CAST_ERR:-read failed}"; return; }
  if same_addr "$mv1" "$V1_VAULT" && same_addr "$mv2" "$V2_VAULT" && same_addr "$masset" "$v1asset" && same_addr "$masset" "$v2asset"; then
    pass "migrator immutables point at v1 $mv1, v2 $mv2, and asset $masset"
  else
    fail "migrator immutables v1=$mv1 v2=$mv2 asset=$masset (v1 asset $v1asset, v2 asset $v2asset)"
  fi
  usdc=$(read_word call "$masset" "balanceOf(address)(uint256)" "$MIGRATOR") || { fail "migrator asset balance: ${CAST_ERR:-read failed}"; return; }
  s1=$(read_word call "$V1_VAULT" "balanceOf(address)(uint256)" "$MIGRATOR") || { fail "migrator v1 shares: ${CAST_ERR:-read failed}"; return; }
  s2=$(read_word call "$V2_VAULT" "balanceOf(address)(uint256)" "$MIGRATOR") || { fail "migrator v2 shares: ${CAST_ERR:-read failed}"; return; }
  if ncmp EQ "$usdc" 0 && ncmp EQ "$s1" 0 && ncmp EQ "$s2" 0; then
    pass "migrator balances are 0 (asset $usdc, v1 shares $s1, v2 shares $s2)"
  else
    fail "migrator balances are not 0 (asset $usdc, v1 shares $s1, v2 shares $s2)"
  fi
}

check_migrator

check_keeper() {
  local guard on
  guard=$(read_word call "$V1_KEEPER" "guard()(address)") || {
    fail "keeper guard(): ${CAST_ERR:-read failed}"
    return
  }
  on=$(read_word call "$V1_GUARD" "allocators(address)(bool)" "$V1_KEEPER") || {
    fail "v1 guard allocators(keeper): ${CAST_ERR:-read failed}"
    return
  }
  if [[ "$on" == "true" ]] && same_addr "$guard" "$V1_GUARD"; then
    pass "keeper $V1_KEEPER is an allocator on the v1 guard $V1_GUARD"
  else
    fail "keeper $V1_KEEPER guard=$guard (v1 guard $V1_GUARD) allocators=$on"
  fi
}

check_keeper

check_eth() {
  local name=$1 addr=$2 raw bal
  if ! run_cast raw balance "$addr"; then
    fail "$name ETH balance: ${CAST_ERR:-read failed}"
    return
  fi
  bal=$(field "$raw" 1)
  if ncmp EQ "$bal" 0; then
    pass "$name $addr ETH balance 0 (expected 0 until rotation)"
  else
    warn "$name $addr ETH balance $bal wei (expected 0 until rotation)"
  fi
}

check_eth "SEC" "$SEC"
check_eth "CL" "$CL"
check_eth "guardian" "$GUARDIAN"

check_lens() {
  local lens=${VERIYIELD_VAULT_LENS:-} n cap
  if [[ -z "$lens" ]]; then
    skip "VaultLens is not deployed (VERIYIELD_VAULT_LENS unset); snapshot, apy, and userView were not called"
    return
  fi
  n=$(read_word codesize "$lens") || {
    skip "VaultLens $lens could not be read (${CAST_ERR:-rpc error}); skipping lens calls"
    return
  }
  if [[ "$n" == "0" ]]; then
    skip "VaultLens $lens has no code; skipping snapshot, apy, and userView"
    return
  fi
  cap=$(read_word call "$lens" "LAUNCH_CAP()(uint256)") || {
    warn "VaultLens $lens is deployed but LAUNCH_CAP() failed: ${CAST_ERR:-read failed}"
    return
  }
  if ! ncmp EQ "$cap" "$LAUNCH_CAP"; then
    warn "VaultLens LAUNCH_CAP is $cap (expected $LAUNCH_CAP)"
  else
    pass "VaultLens $lens LAUNCH_CAP $cap"
  fi
  lens_call() {
    local what=$1
    shift
    if cast call "$@" --rpc-url "$RPC" >/dev/null 2>"$ERRF"; then
      pass "VaultLens $what returned"
    else
      warn "VaultLens $what failed: $(tr '\n' ' ' <"$ERRF" | cut -c1-200)"
    fi
  }
  lens_call "snapshot(v2)" "$lens" "snapshot(address)" "$V2_VAULT"
  lens_call "apy(v2)" "$lens" "apy(address)" "$V2_VAULT"
  lens_call "userView(v2, zero)" "$lens" "userView(address,address)" "$V2_VAULT" "$ZERO"
}

check_lens

printf 'result: %s pass, %s warn, %s fail\n' "$PASSES" "$WARNS" "$FAILS"
if [[ "$FAILS" != "0" ]]; then
  exit 1
fi
exit 0
