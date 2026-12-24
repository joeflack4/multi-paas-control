#!/usr/bin/env bash
# Starts the built image against a Postgres and checks what has to hold online. Everything here is made up.
#   scripts/check_image.sh IMAGE POSTGRES_CONTAINER
# POSTGRES_CONTAINER is a throwaway official postgres container: it's switched to TLS and gets a database and users.
set -euo pipefail
IMAGE="${1:?Usage: check_image.sh IMAGE POSTGRES_CONTAINER}"
PG="${2:?Usage: check_image.sh IMAGE POSTGRES_CONTAINER}"
NET="control-check-$$"
APP="control-check-app-$$"
TRY="control-check-try-$$"
CERTS="$(mktemp -d)"

cleanup() {
  docker rm -f "$APP" "$TRY" >/dev/null 2>&1 || true
  docker network disconnect "$NET" "$PG" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  rm -rf "$CERTS"
}
trap cleanup EXIT
fail() { echo "FAILED: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }

docker network create "$NET" >/dev/null
docker network connect --alias db "$NET" "$PG"
for _ in $(seq 1 30); do docker exec "$PG" pg_isready -h 127.0.0.1 -q && break; sleep 1; done

# The app's database connection has to be verified TLS online, so it is here too: an own authority and a certificate for "db"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=made-up authority" -keyout "$CERTS/ca.key" -out "$CERTS/ca.crt" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=db" -keyout "$CERTS/server.key" -out "$CERTS/server.csr" 2>/dev/null
echo "subjectAltName=DNS:db" > "$CERTS/names"
openssl x509 -req -in "$CERTS/server.csr" -CA "$CERTS/ca.crt" -CAkey "$CERTS/ca.key" -CAcreateserial -days 1 -extfile "$CERTS/names" -out "$CERTS/server.crt" 2>/dev/null
chmod 755 "$CERTS"
chmod 644 "$CERTS/ca.crt"
docker cp "$CERTS/server.crt" "$PG:/var/lib/postgresql/server.crt"
docker cp "$CERTS/server.key" "$PG:/var/lib/postgresql/server.key"
docker exec -u root "$PG" sh -c 'cd /var/lib/postgresql && chown postgres server.crt server.key && chmod 600 server.key'

sql() { docker exec -i "$PG" psql -U postgres -q -v ON_ERROR_STOP=1 "$@"; }
OWNER_PASSWORD="$(openssl rand -hex 16)"
APP_PASSWORD="$(openssl rand -hex 16)"
sql <<SQL
ALTER SYSTEM SET ssl_cert_file = '/var/lib/postgresql/server.crt';
ALTER SYSTEM SET ssl_key_file = '/var/lib/postgresql/server.key';
ALTER SYSTEM SET ssl = 'on';
SELECT pg_reload_conf() \gset
-- Not a superuser, like the owner at a hosted database
CREATE ROLE control_owner LOGIN CREATEROLE PASSWORD '$OWNER_PASSWORD';
CREATE DATABASE control OWNER control_owner;
SQL

TLS="sslmode=verify-full&sslrootcert=/certs/ca.crt"
ORIGIN="https://control.example.test"
OWNER_URL="postgresql://control_owner:$OWNER_PASSWORD@db:5432/control?$TLS"
APP_URL="postgresql://control_app:$APP_PASSWORD@db:5432/control?$TLS"
INTAKE_URL="postgresql://control_intake:$APP_PASSWORD@db:5432/control?$TLS"
KEY="$(openssl rand -base64 32)"
run=(--network "$NET" -v "$CERTS/ca.crt:/certs/ca.crt:ro")

# Its own step, with the owner's user. The app never gets that one
docker run --rm "${run[@]}" -e CONTROL_OWNER_DATABASE_URL="$OWNER_URL" "$IMAGE" node dist/server/cli.js migrate
ok "migrated with the owner's user"
# The owner gives the app's two users their passwords
docker exec -i -e PGPASSWORD="$OWNER_PASSWORD" "$PG" psql -h 127.0.0.1 -U control_owner -d control -q -v ON_ERROR_STOP=1 <<SQL
ALTER ROLE control_app PASSWORD '$APP_PASSWORD';
ALTER ROLE control_intake PASSWORD '$APP_PASSWORD';
SQL
LINK="$(docker run --rm "${run[@]}" -e CONTROL_OWNER_DATABASE_URL="$OWNER_URL" -e CONTROL_ORIGIN="$ORIGIN" "$IMAGE" node dist/server/cli.js setup-link)"
case "$LINK" in "$ORIGIN/setup"*) ok "made the first owner's link" ;; *) fail "no link for the first owner" ;; esac

settings=(
  "CONTROL_ORIGIN=$ORIGIN"
  "CONTROL_DATABASE_URL=$APP_URL"
  "CONTROL_KEY_ENCRYPTION_KEY=$KEY"
  "CONTROL_TRUSTED_PROXIES=1"
)
env_args=()
for s in "${settings[@]}"; do env_args+=(-e "$s"); done

# With the setting that may be left out, too
docker run -d --name "$APP" "${run[@]}" "${env_args[@]}" -e CONTROL_INTAKE_DATABASE_URL="$INTAKE_URL" -p 127.0.0.1::8080 --memory 512m "$IMAGE" >/dev/null
URL="http://$(docker port "$APP" 8080/tcp | head -n 1)"
for _ in $(seq 1 30); do curl -fsS "$URL/api/health" >/dev/null 2>&1 && break; sleep 1; done
curl -fsS "$URL/api/health" | grep -q '"ok":true' || { docker logs "$APP"; fail "health doesn't answer"; }
ok "health answers"

for path in /api/health / /robots.txt /api/nothing /assets/nothing.js /api/nodes; do
  headers="$(curl -sS -D - -o /dev/null "$URL$path" | tr -d '\r')"
  for want in '^content-security-policy: default-src .none.' '^strict-transport-security: max-age=' '^x-content-type-options: nosniff' \
    '^x-frame-options: DENY' '^referrer-policy: no-referrer' '^x-robots-tag: noindex'; do
    grep -qi "$want" <<<"$headers" || fail "$path lacks the header $want"
  done
  if grep -qi '^x-powered-by:' <<<"$headers"; then fail "$path says x-powered-by"; fi
done
ok "security headers on every answer"
[ "$(curl -fsS "$URL/robots.txt")" = $'User-agent: *\nDisallow: /' ] || fail "robots.txt doesn't disallow everything"
page="$(curl -fsS "$URL/")"
grep -q '<div id="root">' <<<"$page" || fail "the built page isn't served"
ok "robots.txt and the page"

grep -q '"code":"wrong_pass"' <<<"$(curl -sS -X POST "$URL/intake/v1/node-events")" || fail "the intake doesn't refuse a request without a pass"
ok "the intake answers, and refuses a request without a pass"

[ "$(docker exec "$APP" id -u)" != "0" ] || fail "runs as root"
docker exec "$APP" sh -c '! test -e src && ! test -e node_modules/tsx && ! test -e node_modules/vite && ! test -e node_modules/typescript' || fail "sources or dev tools are in the image"
ok "not root, no sources or dev tools"
docker stop -t 20 "$APP" >/dev/null
[ "$(docker inspect -f '{{.State.ExitCode}}' "$APP")" = "0" ] || fail "didn't stop cleanly"
ok "stops cleanly"

# It has to stop on its own, and say which setting is the reason
refuses() {
  local why="$1" words="$2" code logs running
  shift 2
  docker run -d --name "$TRY" "${run[@]}" "$@" "$IMAGE" >/dev/null
  for _ in $(seq 1 30); do
    running="$(docker inspect -f '{{.State.Running}}' "$TRY")"
    [ "$running" = false ] && break
    sleep 1
  done
  [ "$running" = false ] || fail "started $why"
  code="$(docker inspect -f '{{.State.ExitCode}}' "$TRY")"
  logs="$(docker logs "$TRY" 2>&1)"
  docker rm "$TRY" >/dev/null
  [ "$code" != "0" ] || fail "ended well $why"
  grep -q "$words" <<<"$logs" || { echo "$logs"; fail "didn't say $words $why"; }
  ok "refuses to start $why"
}
for left_out in CONTROL_ORIGIN CONTROL_DATABASE_URL CONTROL_KEY_ENCRYPTION_KEY CONTROL_TRUSTED_PROXIES; do
  others=()
  for s in "${settings[@]}"; do [ "${s%%=*}" = "$left_out" ] || others+=(-e "$s"); done
  refuses "without $left_out" "$left_out" "${others[@]}"
done
refuses "with CONTROL_DEV=1" "CONTROL_DEV" "${env_args[@]}" -e CONTROL_DEV=1
# Also with settings that would be fine in development
refuses "with development settings" "CONTROL_DEV" "${env_args[@]}" -e CONTROL_DEV=1 -e CONTROL_ORIGIN=http://localhost:4300 -e CONTROL_OWNER_DATABASE_URL="$OWNER_URL"
refuses "with an http address" "CONTROL_ORIGIN" "${env_args[@]}" -e CONTROL_ORIGIN=http://control.example.test
refuses "with the owner's user for the app" "can change the record" "${env_args[@]}" -e CONTROL_DATABASE_URL="$OWNER_URL"
refuses "when it is given the owner's address too" "CONTROL_OWNER_DATABASE_URL" "${env_args[@]}" -e CONTROL_OWNER_DATABASE_URL="$OWNER_URL"
refuses "with a database connection that isn't verified" "CONTROL_DATABASE_URL" "${env_args[@]}" -e CONTROL_DATABASE_URL="${APP_URL%%\?*}"
refuses "with the app's user for the intake" "may do too much" "${env_args[@]}" -e CONTROL_INTAKE_DATABASE_URL="$APP_URL"
refuses "with an intake connection that isn't verified" "CONTROL_INTAKE_DATABASE_URL" "${env_args[@]}" -e CONTROL_INTAKE_DATABASE_URL="${INTAKE_URL%%\?*}"
