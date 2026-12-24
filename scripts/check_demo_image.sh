#!/usr/bin/env bash
# Starts the image of the demo nodes and checks what has to hold online. The keys are made here and thrown away.
#   scripts/check_demo_image.sh IMAGE
set -euo pipefail
IMAGE="${1:?Usage: check_demo_image.sh IMAGE}"
HERE="$(cd "$(dirname "$0")" && pwd)"
APP="control-check-demo-$$"
TRY="control-check-demo-try-$$"
TMP="$(mktemp -d)"
cleanup() {
  docker rm -f "$APP" "$TRY" >/dev/null 2>&1 || true
  rm -rf "$TMP"
}
trap cleanup EXIT
fail() { echo "FAILED: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }

# A key pair for each node, in the form that demo-setup and demo-event-keys write
KEYS='{}'
EVENT_KEYS='{}'
for id in harbor-books-main pine-dental-main lakeside-legal-main northwind-repairs-main tidy-homes-main old-mill-main demo-shop-test; do
  docker run --rm "$IMAGE" node -e '
    const { generateKeyPairSync } = require("node:crypto")
    const { privateKey, publicKey } = generateKeyPairSync("ed25519")
    console.log(JSON.stringify([publicKey.export({ format: "jwk" }).x, privateKey.export({ format: "pem", type: "pkcs8" })]))' > "$TMP/pair"
  KEYS="$(jq -c --arg id "$id" --slurpfile p "$TMP/pair" '.[$id] = {made_up: $p[0][0]}' <<<"$KEYS")"
  EVENT_KEYS="$(jq -c --arg id "$id" --slurpfile p "$TMP/pair" '.[$id] = {kid: "ev_made_up", pem: $p[0][1]}' <<<"$EVENT_KEYS")"
done
settings=("STANDIN_KEYS=$KEYS" "STANDIN_EVENT_KEYS=$EVENT_KEYS" "CONTROL_URL=https://control.example.test")
env_args=()
for s in "${settings[@]}"; do env_args+=(-e "$s"); done

docker run -d --name "$APP" "${env_args[@]}" -p 127.0.0.1::8080 --memory 512m "$IMAGE" >/dev/null
URL="http://$(docker port "$APP" 8080/tcp | head -n 1)"
"$HERE/check_live.sh" demo-nodes "$URL" || { docker logs "$APP"; exit 1; }
[ "$(docker exec "$APP" id -u)" != "0" ] || fail "runs as root"
docker exec "$APP" sh -c '! test -e src && ! test -e dist/server && ! test -e node_modules/tsx && ! test -e node_modules/typescript' || fail "sources, the server or dev tools are in the image"
ok "not root, no sources, server or dev tools"
docker stop -t 20 "$APP" >/dev/null
[ "$(docker inspect -f '{{.State.ExitCode}}' "$APP")" = "0" ] || fail "didn't stop cleanly"
ok "stops cleanly"

refuses() {
  local why="$1" words="$2" running logs
  shift 2
  docker run -d --name "$TRY" "$@" "$IMAGE" >/dev/null
  for _ in $(seq 1 30); do
    running="$(docker inspect -f '{{.State.Running}}' "$TRY")"
    [ "$running" = false ] && break
    sleep 1
  done
  [ "$running" = false ] || fail "started $why"
  [ "$(docker inspect -f '{{.State.ExitCode}}' "$TRY")" != "0" ] || fail "ended well $why"
  logs="$(docker logs "$TRY" 2>&1)"
  docker rm "$TRY" >/dev/null
  grep -q "$words" <<<"$logs" || { echo "$logs"; fail "didn't say $words $why"; }
  ok "refuses to start $why"
}
for left_out in STANDIN_KEYS STANDIN_EVENT_KEYS CONTROL_URL; do
  others=()
  for s in "${settings[@]}"; do [ "${s%%=*}" = "$left_out" ] || others+=(-e "$s"); done
  refuses "without $left_out" "$left_out" "${others[@]}"
done
refuses "with the test helpers asked for" "STANDIN_TEST_HELPERS" "${env_args[@]}" -e STANDIN_TEST_HELPERS=1
