#!/bin/bash
# Start the Freenet node (auto-updating when it exits with code 42) and the attester;
# when either stops unexpectedly, the container stops and CapRover restarts it.
# Opt-in: with MATRIX_HOMESERVER and MATRIX_ACCESS_TOKEN set, also run the Matrix bridge
# (data in $DATA_DIR/bridge, log lines prefixed "[bridge] "); a bridge crash restarts the bridge only.
run_freenet() {
  while true; do
    # the node's per-callsite rate-limit notices are ~10 lines/30 s of noise; process substitution keeps freenet's own exit code in $?
    freenet > >(grep --line-buffered -v 'RATE LIMIT per-callsite') 2>&1
    code=$?
    if [ "$code" -eq 42 ]; then
      echo "freenet update detected (exit 42), running freenet update..."
      freenet update || return 1
      continue
    fi
    return "$code"
  done
}

# Never returns, so `wait -n` below only fires on freenet or attester exit.
run_bridge() {
  local delay=5 start code
  while true; do
    start=$SECONDS
    # own DATA_DIR so the bridge key/state never touch the attester's files; process substitution keeps node's exit code in $?
    DATA_DIR="${DATA_DIR:-/data}/bridge" node /app/bridge-matrix/src/main.js > >(sed -u 's/^/[bridge] /') 2>&1
    code=$?
    [ $((SECONDS - start)) -gt 300 ] && delay=5
    echo "[bridge] exited with code $code, restarting in ${delay}s"
    sleep "$delay"
    delay=$((delay * 2 > 300 ? 300 : delay * 2))
  done
}

run_freenet &
node src/main.js &
if [ -n "$MATRIX_HOMESERVER" ] && [ -n "$MATRIX_ACCESS_TOKEN" ]; then
  run_bridge &
else
  echo "matrix bridge: off (MATRIX_HOMESERVER / MATRIX_ACCESS_TOKEN not set)"
fi
wait -n
exit 1
