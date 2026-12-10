#!/usr/bin/env bash
# Stage A smoke test for the A2A agent fleet (no gateway / Postgres needed).
#
# Covers:
#   1. runners register with the registry (heartbeat leases, dry-run route push)
#   2. discovery API (capability / site / status filters, route hints)
#   3. A2A dispatch straight to a runner: message/send -> tasks/get -> completed
#   4. runner crash (kill -9): lease expiry -> draining -> offline -> route removed
#   5. runner graceful stop (SIGTERM): immediate deregister -> route removed
#
# Requires: go, python3, curl. Runtime ~40s. Exits non-zero on any failure.
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
REPO_ROOT=$(cd "$SCRIPT_DIR/../.." && pwd)

for tool in go python3 curl; do
  command -v "$tool" >/dev/null 2>&1 || { echo "missing required tool: $tool" >&2; exit 1; }
done

WORKDIR=$(mktemp -d "${TMPDIR:-/tmp}/a2a-fleet-smoke.XXXXXX")
BIN="$WORKDIR/bin"
LOGS="$WORKDIR/logs"
mkdir -p "$BIN" "$LOGS"

REG_ADDR=127.0.0.1:18700
REG_BASE="http://$REG_ADDR"
RUNNER_A_PORT=19101
RUNNER_B_PORT=19102

REG_PID=""
RUNNER_A_PID=""
RUNNER_B_PID=""
PASS=0
FAIL=0

cleanup() {
  for pid in "$REG_PID" "$RUNNER_A_PID" "$RUNNER_B_PID"; do
    [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
  done
  rm -rf "$WORKDIR"
}
trap cleanup EXIT

ok()  { PASS=$((PASS+1)); echo "  ✓ $1"; }
bad() { FAIL=$((FAIL+1)); echo "  ✗ $1"; }

# wait_for <desc> <timeout_s> <interval_s> <cmd...>
wait_for() {
  local desc=$1 deadline=$((SECONDS + $2)) ivl=$3
  shift 3
  while [ "$SECONDS" -lt "$deadline" ]; do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep "$ivl"
  done
  echo "  (timeout waiting for: $desc)" >&2
  return 1
}

pyj() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }

# poll_agents <expect_count> <timeout_s>
poll_agents() {
  local want=$1 deadline=$((SECONDS + $2)) n
  while [ "$SECONDS" -lt "$deadline" ]; do
    n=$(curl -sf "$REG_BASE/v1/agents" | pyj 'd["count"]' 2>/dev/null) || n="-1"
    [ "$n" = "$want" ] && return 0
    sleep 0.5
  done
  return 1
}

echo "== build =="
(cd "$REPO_ROOT/registry" && go build -o "$BIN/registry" .)
(cd "$REPO_ROOT/runner" && go build -o "$BIN/runner" .)
ok "binaries built"

echo "== start registry (dry-run push, TTL=6s grace=6s) =="
(
  cd "$WORKDIR"
  REGISTRY_ADDR=$REG_ADDR \
  REGISTRY_TOKEN=smoke-token \
  REGISTRY_STATE_FILE="$WORKDIR/registry-state.json" \
  REGISTRY_LEASE_TTL=6s \
  REGISTRY_GRACE_PERIOD=6s \
  REGISTRY_SWEEP_INTERVAL=2s \
  REGISTRY_RECONCILE_INTERVAL=2s \
  "$BIN/registry" > "$LOGS/registry.log" 2>&1 &
  echo $! > "$WORKDIR/reg.pid"
)
REG_PID=$(cat "$WORKDIR/reg.pid")
if wait_for "registry healthz" 10 0.3 curl -sf "$REG_BASE/v1/healthz"; then
  ok "registry up"
else
  bad "registry did not come up"; cat "$LOGS/registry.log"; exit 1
fi

echo "== start runners (mock adapters) =="
start_runner() { # start_runner <cfg> <endpoint-port> <logfile> -> echoes pid
  local cfg=$1 port=$2 logf=$3
  (
    cd "$WORKDIR"
    REGISTRY_URL=$REG_BASE \
    REGISTRY_TOKEN=smoke-token \
    RUNNER_ENDPOINT="127.0.0.1:$port" \
    "$BIN/runner" -config "$cfg" > "$logf" 2>&1 &
    echo $!
  )
}
RUNNER_A_PID=$(start_runner "$SCRIPT_DIR/configs/runner-site-a.json" "$RUNNER_A_PORT" "$LOGS/runner-a.log")
RUNNER_B_PID=$(start_runner "$SCRIPT_DIR/configs/runner-site-b.json" "$RUNNER_B_PORT" "$LOGS/runner-b.log")

echo "== check 1: registration + discovery =="
if poll_agents 2 15; then ok "2 agents online"; else bad "expected 2 online agents"; fi

CAP_N=$(curl -sf "$REG_BASE/v1/agents?capability=mock-coding" | pyj 'd["count"]')
[ "$CAP_N" = "2" ] && ok "capability filter (mock-coding -> 2)" || bad "capability filter returned $CAP_N"

SITE_N=$(curl -sf "$REG_BASE/v1/agents?site=site-b" | pyj 'd["count"]')
[ "$SITE_N" = "1" ] && ok "site filter (site-b -> 1)" || bad "site filter returned $SITE_N"

RP=$(curl -sf "$REG_BASE/v1/agents/runner-site-a-01" | pyj 'd["routePath"]')
[ "$RP" = "/a2a/agents/runner-site-a-01/" ] && ok "routePath hint" || bad "routePath=$RP"

if wait_for "dry-run route push site-a" 10 0.5 grep -q "would PUT route a2a-runner-site-a-01" "$LOGS/registry.log"; then
  ok "registry rendered route for site-a (dry-run)"
else
  bad "no dry-run route push for site-a"
fi
if wait_for "dry-run route push site-b" 5 0.5 grep -q "would PUT route a2a-runner-site-b-01" "$LOGS/registry.log"; then
  ok "registry rendered route for site-b (dry-run)"
else
  bad "no dry-run route push for site-b"
fi

echo "== check 2: A2A dispatch (message/send -> tasks/get) =="
CARD=$(curl -sf "http://127.0.0.1:$RUNNER_A_PORT/a2a/agents/runner-site-a-01/.well-known/agent-card.json")
SKILLS=$(echo "$CARD" | pyj '",".join(s["id"] for s in d["skills"])')
[ "$SKILLS" = "mock-coding" ] && ok "agent card lists skill mock-coding" || bad "card skills=$SKILLS"

SEND=$(curl -sf -X POST "http://127.0.0.1:$RUNNER_A_PORT/a2a/agents/runner-site-a-01/" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"message/send","params":{"message":{"role":"user","kind":"message","messageId":"m-smoke-1","parts":[{"kind":"text","text":"smoke task hello fleet"}],"contextId":"ctx-smoke"},"metadata":{"skill":"mock-coding"}}}')
TASK_ID=$(echo "$SEND" | pyj 'd["result"]["id"]')
STATE0=$(echo "$SEND" | pyj 'd["result"]["status"]["state"]')
if [ "$STATE0" = "submitted" ] || [ "$STATE0" = "working" ]; then
  ok "message/send accepted (task $TASK_ID state=$STATE0)"
else
  bad "unexpected initial state $STATE0"
fi

TASK_STATE=""
GET=""
deadline=$((SECONDS + 20))
while [ "$SECONDS" -lt "$deadline" ]; do
  GET=$(curl -sf -X POST "http://127.0.0.1:$RUNNER_A_PORT/" -H 'Content-Type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tasks/get\",\"params\":{\"id\":\"$TASK_ID\"}}")
  TASK_STATE=$(echo "$GET" | pyj 'd["result"]["status"]["state"]')
  if [ "$TASK_STATE" = "completed" ] || [ "$TASK_STATE" = "failed" ] || [ "$TASK_STATE" = "canceled" ]; then break; fi
  sleep 0.5
done
[ "$TASK_STATE" = "completed" ] && ok "task completed" || bad "task ended in state=$TASK_STATE"

ART=$(echo "$GET" | pyj 'd["result"]["artifacts"][0]["parts"][0]["text"]')
case "$ART" in
  *"smoke task hello fleet"*) ok "artifact carries prompt text" ;;
  *) bad "artifact=$ART" ;;
esac

echo "== check 3: runner B crash (kill -9) -> lease expiry -> route removed =="
kill -9 "$RUNNER_B_PID"
if wait_for "draining transition" 20 0.5 grep -q "lease expired" "$LOGS/registry.log"; then
  ok "lease expiry -> draining"
else
  bad "no draining transition"
fi
if wait_for "offline transition" 25 0.5 grep -q "grace elapsed -> offline" "$LOGS/registry.log"; then
  ok "grace elapsed -> offline"
else
  bad "no offline transition"
fi
if wait_for "route b removal (dry-run)" 10 0.5 grep -q "would DELETE route a2a-runner-site-b-01" "$LOGS/registry.log"; then
  ok "route a2a-runner-site-b-01 removed"
else
  bad "route b not removed"
fi
if poll_agents 1 5; then ok "discovery now returns only site-a"; else bad "discovery count wrong after crash"; fi

echo "== check 4: runner A graceful stop (SIGTERM) -> immediate deregister =="
kill -TERM "$RUNNER_A_PID"
if wait_for "registry saw deregister" 10 0.5 grep -q "deregistered runner-site-a-01" "$LOGS/registry.log"; then
  ok "SIGTERM -> immediate deregister"
else
  bad "no deregister log in registry"
fi
if wait_for "route a removal (dry-run)" 10 0.5 grep -q "would DELETE route a2a-runner-site-a-01" "$LOGS/registry.log"; then
  ok "route a2a-runner-site-a-01 removed"
else
  bad "route a not removed"
fi
if wait_for "runner A exited cleanly" 10 0.5 grep -q "bye" "$LOGS/runner-a.log"; then
  ok "runner A exited cleanly"
else
  bad "runner A did not exit cleanly"
fi

echo
echo "== smoke summary: $PASS passed, $FAIL failed =="
[ "$FAIL" = "0" ] || exit 1
echo "PASS"