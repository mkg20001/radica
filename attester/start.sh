#!/bin/bash
# Update Freenet (best effort), then start the Freenet node (auto-updating when it exits with code 42) and the attester;
# when either stops unexpectedly, the container stops and CapRover restarts it.
# Opt-in: with MATRIX_HOMESERVER and MATRIX_ACCESS_TOKEN set, also run the Matrix bridge
# (data in $DATA_DIR/bridge, log lines prefixed "[bridge] "); a bridge crash restarts the bridge only.
# With TELEGRAM_BOT_TOKEN set, also run the Telegram bridge (data in $DATA_DIR/telegram, prefix "[telegram] "), same rules.
# RADICA_SERVICES=attester,gardener,bridge,telegram (any subset) picks exactly which run next to the node; unset = the rules above.
# With FREENET_WS on another host (e.g. ws://srv-captain--freenet:7509/..., the shared node app), no local node runs.
run_freenet() {
  while true; do
    # the node's per-callsite rate-limit notices are ~10 lines/30 s of noise; process substitution keeps freenet's own exit code in $?
    freenet > >(grep --line-buffered -v 'RATE LIMIT per-callsite') 2>&1
    code=$?
    if [ "$code" -eq 42 ]; then
      echo "freenet update detected (exit 42), running freenet update..."
      freenet update || [ $? -eq 2 ] || return 1 # 2 = already up to date
      continue
    fi
    return "$code"
  done
}

# Never returns, so `wait -n` below only fires on freenet or attester exit (with neither, the script runs until stopped).
run_bridge() { # $1 = service name (log prefix and data subdir), $2 = script
  local name=$1 script=$2 delay=5 start code
  while true; do
    start=$SECONDS
    # own DATA_DIR so the bridge key/state never touch the attester's files; process substitution keeps node's exit code in $?
    DATA_DIR="${DATA_DIR:-/data}/$name" node "$script" > >(sed -u "s/^/[$name] /") 2>&1
    code=$?
    [ $((SECONDS - start)) -gt 300 ] && delay=5
    echo "[$name] exited with code $code, restarting in ${delay}s"
    sleep "$delay"
    delay=$((delay * 2 > 300 ? 300 : delay * 2))
  done
}

# validate before starting anything, so a bad value leaves no stray process
want_attester= want_gardener= want_bridge= want_telegram=
services=${RADICA_SERVICES//[[:space:]]/}
services=${services,,}
if [ -z "$services" ]; then
  want_attester=1
  if [ -n "$MATRIX_HOMESERVER" ] && [ -n "$MATRIX_ACCESS_TOKEN" ]; then
    want_bridge=1
  else
    echo "matrix bridge: off (MATRIX_HOMESERVER / MATRIX_ACCESS_TOKEN not set)"
  fi
  if [ -n "$TELEGRAM_BOT_TOKEN" ]; then
    want_telegram=1
  else
    echo "telegram bridge: off (TELEGRAM_BOT_TOKEN not set)"
  fi
else
  IFS=, read -ra items <<< "$services"
  for s in "${items[@]}"; do
    case "$s" in
      attester) want_attester=1 ;;
      gardener) want_gardener=1 ;;
      bridge) want_bridge=1 ;;
      telegram) want_telegram=1 ;;
      '') ;;
      *) echo "RADICA_SERVICES: unknown service '$s' (valid: attester, gardener, bridge, telegram)" >&2; exit 2 ;;
    esac
  done
  if [ -z "$want_attester$want_gardener$want_bridge$want_telegram" ]; then
    echo "RADICA_SERVICES: no service listed in '$RADICA_SERVICES' (valid: attester, gardener, bridge, telegram)" >&2
    exit 2
  fi
  if [ -n "$want_bridge" ] && { [ -z "$MATRIX_HOMESERVER" ] || [ -z "$MATRIX_ACCESS_TOKEN" ]; }; then
    echo "RADICA_SERVICES includes bridge but MATRIX_HOMESERVER / MATRIX_ACCESS_TOKEN are not set" >&2
    exit 2
  fi
  if [ -n "$want_gardener" ] && [ -z "$OPENROUTER_API_KEY" ]; then
    echo "RADICA_SERVICES includes gardener but OPENROUTER_API_KEY is not set" >&2
    exit 2
  fi
  if [ -n "$want_telegram" ] && [ -z "$TELEGRAM_BOT_TOKEN" ]; then
    echo "RADICA_SERVICES includes telegram but TELEGRAM_BOT_TOKEN is not set" >&2
    exit 2
  fi
fi
# a loopback or unset FREENET_WS means this container's own node
case "$FREENET_WS" in
  '' | *://127.0.0.1[:/]* | *://localhost[:/]* | *://\[::1\][:/]*) want_node=1 ;;
  *) want_node= ; echo "freenet node: external ($FREENET_WS)" ;;
esac
echo "services:${want_node:+ freenet}${want_attester:+ attester}${want_gardener:+ gardener}${want_bridge:+ bridge}${want_telegram:+ telegram}"

# update now, so the node does not restart ~20 s after boot; bounded and non-fatal (exit 2 = already up to date)
if [ -n "$want_node" ]; then
  timeout 300 freenet update || echo "freenet update: exit $?, starting the installed version"
  run_freenet &
fi
# `if`, not `[ ] && cmd &`: a backgrounded false test would exit at once and trip `wait -n`
# the attester runs the AI helper too when OPENROUTER_API_KEY is set; gardener alone runs only the helper
if [ -n "$want_attester" ]; then node src/main.js &
elif [ -n "$want_gardener" ]; then RADICA_ROLE=gardener node src/main.js &
fi
if [ -n "$want_bridge" ]; then run_bridge bridge /app/bridge-matrix/src/main.js & fi
if [ -n "$want_telegram" ]; then run_bridge telegram /app/bridge-telegram/src/main.js & fi
wait -n
exit 1
