#!/usr/bin/env bash
# Checks a running service from outside. The deploy workflow runs it on the live addresses, and the image checks on a container.
#   scripts/check_live.sh app|intake|demo-nodes ADDRESS [ORIGIN]
# app and intake say which part of Control the server is (CONTROL_PART). ORIGIN is the address people open, if it
# differs from ADDRESS. FRONT is only for a container with nothing in front: the address that the host's front end would
# add to X-Forwarded-For.
set -euo pipefail
USAGE="Usage: check_live.sh app|intake|demo-nodes ADDRESS [ORIGIN]"
WHAT="${1:?$USAGE}"
URL="${2:?$USAGE}"
URL="${URL%/}"
ORIGIN="${3:-$URL}"
case "$WHAT" in app | intake | demo-nodes) ;; *) echo "$USAGE" >&2; exit 2 ;; esac
fail() { echo "FAILED: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }
# A new or sleeping service needs a moment
get() { curl -fsS --max-time 60 --retry 5 --retry-delay 3 --retry-all-errors "$@"; }
status() { curl -sS --max-time 60 -o /dev/null -w '%{http_code}' "$@"; }

if [ "$WHAT" = demo-nodes ]; then
  grep -q '^Made-up data' <<<"$(get "$URL/")" || fail "GET / doesn't say that this is made-up data"
  ok "says that it is made-up data"
  [ "$(status -X POST "$URL/_test/demo-shop-test/reset")" = 404 ] || fail "the test helpers answer"
  ok "no test helpers"
  # 401 says that it has a key for this node and refuses a request without a pass. 404 would mean that it has none
  [ "$(status "$URL/demo-shop-test/control/v1/status")" = 401 ] || fail "a node doesn't ask for a pass"
  ok "a node asks for a pass"
  exit 0
fi
# The headers that every answer of Control has
headers_of() {
  local path="$1" headers want
  headers="$(curl -sS --max-time 60 --retry 5 --retry-delay 3 --retry-all-errors -D - -o /dev/null "$URL$path" | tr -d '\r')"
  for want in '^content-security-policy: default-src .none.' '^strict-transport-security: max-age=' '^x-content-type-options: nosniff' \
    '^x-frame-options: DENY' '^referrer-policy: no-referrer' '^x-robots-tag: noindex'; do
    grep -qi "$want" <<<"$headers" || fail "$path lacks the header $want"
  done
  if grep -qi '^x-powered-by:' <<<"$headers"; then fail "$path says x-powered-by"; fi
}
intake_refuses() {
  grep -q '"code":"wrong_pass"' <<<"$(get_any -X POST "$URL/intake/v1/node-events")" || fail "the intake doesn't refuse a request without a pass"
  ok "the intake answers, and refuses a request without a pass"
}
get_any() { curl -sS --max-time 60 --retry 5 --retry-delay 3 --retry-all-errors "$@"; }

if [ "$WHAT" = intake ]; then
  grep -q '"ok":true' <<<"$(get "$URL/api/health")" || fail "health doesn't answer"
  ok "health answers"
  for path in /api/health /intake/v1/node-events /nothing; do headers_of "$path"; done
  ok "security headers"
  intake_refuses
  # The part for people isn't here: no page, no sign-in, no list
  for path in / /api/nodes /api/session; do
    [ "$(status "$URL$path")" = 404 ] || fail "$path answers on the intake's address"
  done
  ok "nothing for people on this address"
  exit 0
fi

grep -q '"ok":true' <<<"$(get "$URL/api/health")" || fail "health doesn't answer"
ok "health answers"
for path in /api/health / /robots.txt /api/nothing /assets/nothing.js /api/nodes; do headers_of "$path"; done
ok "security headers on every answer"
[ "$(get "$URL/robots.txt")" = $'User-agent: *\nDisallow: /' ] || fail "robots.txt doesn't disallow everything"
grep -q '<div id="root">' <<<"$(get "$URL/")" || fail "the built page isn't served"
ok "robots.txt and the page"
[ "$(status -X POST "$URL/intake/v1/node-events")" = 404 ] || fail "the intake answers on the app's address"
ok "no intake on this address"

# The server has to count the address that a request really comes from. It says which one it counted, as a hash. This
# request also claims another address: a server that believes it has CONTROL_TRUSTED_PROXIES too high, and one that
# counts a proxy of the host's has it too low
MINE="${FRONT:-}"
if [ -z "$MINE" ]; then
  # What others see as this computer's address. These services are only asked, and told nothing
  MINE="$(get -4 https://checkip.amazonaws.com || get -4 https://api.ipify.org)"
  MINE="${MINE//[[:space:]]/}"
fi
[ -n "$MINE" ] || fail "couldn't find out this computer's own address"
want="$(printf '%s' "$MINE" | { sha256sum 2>/dev/null || shasum -a 256; } | cut -d' ' -f1)"
counted="$(get -4 -D - -o /dev/null -H "x-forwarded-for: 203.0.113.200${FRONT:+, $FRONT}" "$URL/api/health" | tr -d '\r' | awk 'tolower($1) == "x-counted-as:" { print $2 }')"
[ "$counted" = "$want" ] || fail "the server counts another address than the one this request came from. Look at CONTROL_TRUSTED_PROXIES"
ok "the server counts the sender's real address"

# The limit on sign-in tries has to count the real sender. Every try here names another address of its own: if the server
# believed it (CONTROL_TRUSTED_PROXIES too high), none would ever be refused. The limit is 20 a minute, so 45 tries pass it
refused=0
for i in $(seq 1 45); do
  code="$(status -X POST -H "origin: $ORIGIN" -H 'x-control: 1' -H 'content-type: application/json' \
    -H "x-forwarded-for: 203.0.113.$i${FRONT:+, $FRONT}" --data '{}' "$URL/api/auth/login/options")"
  case "$code" in
    429) refused=$((refused + 1)) ;;
    200) ;;
    *) fail "a sign-in try answered $code" ;;
  esac
done
[ "$refused" -gt 0 ] || fail "the limit on sign-in tries believes what the sender says about its address. Look at CONTROL_TRUSTED_PROXIES"
ok "a made-up sender address doesn't get around the limit on sign-in tries"
