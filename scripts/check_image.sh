#!/usr/bin/env bash
# Starts the built image against a Postgres and checks what has to hold online. Everything here is made up.
#   scripts/check_image.sh IMAGE POSTGRES_CONTAINER
# POSTGRES_CONTAINER is a throwaway official postgres container: it's switched to TLS and gets a database and users.
set -euo pipefail
IMAGE="${1:?Usage: check_image.sh IMAGE POSTGRES_CONTAINER}"
PG="${2:?Usage: check_image.sh IMAGE POSTGRES_CONTAINER}"
HERE="$(cd "$(dirname "$0")" && pwd)"
NET="control-check-$$"
APP="control-check-app-$$"
INTAKE="control-check-intake-$$"
TRY="control-check-try-$$"
CERTS="$(mktemp -d)"

cleanup() {
  docker rm -f "$APP" "$INTAKE" "$TRY" >/dev/null 2>&1 || true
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
KEY="$(openssl rand -base64 32)"
run=(--network "$NET" -v "$CERTS/ca.crt:/certs/ca.crt:ro")

# Its own step, with the owner's user. The app never gets that one
docker run --rm "${run[@]}" -e CONTROL_OWNER_DATABASE_URL="$OWNER_URL" "$IMAGE" node dist/server/cli.js migrate
ok "migrated with the owner's user"
# The owner gives the app's two users passwords, as online: by the command line, into files
OUT="$CERTS/out"
mkdir "$OUT"
chmod 777 "$OUT"
docker run --rm "${run[@]}" -v "$OUT:/out" -e CONTROL_OWNER_DATABASE_URL="$OWNER_URL" "$IMAGE" node dist/server/cli.js set-role-passwords db:5432 --app-out /out/app --intake-out /out/intake >/dev/null
# The files are the container user's, with mode 600. Read them as that user
read_out() { docker run --rm -v "$OUT:/out:ro" "$IMAGE" cat "/out/$1"; }
[ "$(docker run --rm -v "$OUT:/out:ro" "$IMAGE" stat -c %a /out/app /out/intake | tr '\n' ' ')" = "600 600 " ] || fail "the files with the addresses can be read by others"
# This check's own authority has to be named: a hosted database needs no such thing
APP_URL="$(read_out app)&sslrootcert=/certs/ca.crt"
INTAKE_URL="$(read_out intake)&sslrootcert=/certs/ca.crt"
ok "set the two passwords, into files"
LINK="$(docker run --rm "${run[@]}" -e CONTROL_OWNER_DATABASE_URL="$OWNER_URL" -e CONTROL_ORIGIN="$ORIGIN" "$IMAGE" node dist/server/cli.js setup-link)"
case "$LINK" in "$ORIGIN/setup"*) ok "made the first owner's link" ;; *) fail "no link for the first owner" ;; esac

# One image, two services, each with only its own settings
settings=(
  "CONTROL_PART=app"
  "CONTROL_ORIGIN=$ORIGIN"
  "CONTROL_DATABASE_URL=$APP_URL"
  "CONTROL_KEY_ENCRYPTION_KEY=$KEY"
  "CONTROL_TRUSTED_PROXIES=1"
)
intake_settings=(
  "CONTROL_PART=intake"
  "CONTROL_INTAKE_DATABASE_URL=$INTAKE_URL"
  "CONTROL_TRUSTED_PROXIES=1"
)
env_args=()
for s in "${settings[@]}"; do env_args+=(-e "$s"); done
intake_args=()
for s in "${intake_settings[@]}"; do intake_args+=(-e "$s"); done

start() { # container, its settings
  local name="$1"
  shift
  docker run -d --name "$name" "${run[@]}" "$@" -p 127.0.0.1::8080 --memory 512m "$IMAGE" >/dev/null
}
start "$APP" "${env_args[@]}"
start "$INTAKE" "${intake_args[@]}"
# The same checks as on the live addresses: each answers only its own. FRONT stands for what Cloud Run's front end adds
for part in "app $APP" "intake $INTAKE"; do
  read -r what name <<<"$part"
  url="http://$(docker port "$name" 8080/tcp | head -n 1)"
  FRONT=198.51.100.7 "$HERE/check_live.sh" "$what" "$url" "$ORIGIN" || { docker logs "$name"; exit 1; }
  [ "$(docker exec "$name" id -u)" != "0" ] || fail "$what runs as root"
  docker exec "$name" sh -c '! test -e src && ! test -e node_modules/tsx && ! test -e node_modules/vite && ! test -e node_modules/typescript' || fail "sources or dev tools are in the image"
  ok "$what: not root, no sources or dev tools"
  docker stop -t 20 "$name" >/dev/null
  [ "$(docker inspect -f '{{.State.ExitCode}}' "$name")" = "0" ] || fail "$what didn't stop cleanly"
  ok "$what stops cleanly"
done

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
for left_out in CONTROL_PART CONTROL_ORIGIN CONTROL_DATABASE_URL CONTROL_KEY_ENCRYPTION_KEY CONTROL_TRUSTED_PROXIES; do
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
refuses "when the app is given the intake's database" "CONTROL_INTAKE_DATABASE_URL" "${env_args[@]}" -e CONTROL_INTAKE_DATABASE_URL="$INTAKE_URL"

for left_out in CONTROL_INTAKE_DATABASE_URL CONTROL_TRUSTED_PROXIES; do
  others=()
  for s in "${intake_settings[@]}"; do [ "${s%%=*}" = "$left_out" ] || others+=(-e "$s"); done
  refuses "as the intake without $left_out" "$left_out" "${others[@]}"
done
refuses "as the intake with the app's database" "CONTROL_DATABASE_URL" "${intake_args[@]}" -e CONTROL_DATABASE_URL="$APP_URL"
refuses "as the intake with the encryption key" "CONTROL_KEY_ENCRYPTION_KEY" "${intake_args[@]}" -e CONTROL_KEY_ENCRYPTION_KEY="$KEY"
refuses "as the intake with the owner's address" "CONTROL_OWNER_DATABASE_URL" "${intake_args[@]}" -e CONTROL_OWNER_DATABASE_URL="$OWNER_URL"
refuses "as the intake with the app's user" "may do too much" "${intake_args[@]}" -e CONTROL_INTAKE_DATABASE_URL="$APP_URL"
refuses "as the intake with a connection that isn't verified" "CONTROL_INTAKE_DATABASE_URL" "${intake_args[@]}" -e CONTROL_INTAKE_DATABASE_URL="${INTAKE_URL%%\?*}"
