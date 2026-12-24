#!/bin/bash
# Makes the one-time link for the first owner of the online Control (or, with a name, a recovery link) and opens it in your browser.
# The link is never printed: whoever opens it first becomes the owner. It works once, for 30 minutes.
#   scripts/open-owner-link.sh              # The first owner
#   scripts/open-owner-link.sh "Joe Flack"  # A new passkey for an owner who lost theirs. The old ones end when it's used
set -euo pipefail
cd "$(dirname "$0")/.."
REPO=joeflack4/multi-paas-control
OWNER="$(security find-generic-password -s multipaas-control-neon-url -w)"
OWNER="${OWNER%%\?*}?sslmode=verify-full"
OWNER="${OWNER/-pooler./.}"
ORIGIN="$(gh variable get CONTROL_ORIGIN --repo "$REPO")"
if [ $# -gt 0 ]; then set -- recovery-link "$1"; else set -- setup-link; fi
out="$(CONTROL_OWNER_DATABASE_URL="$OWNER" CONTROL_ORIGIN="$ORIGIN" npm run -s control -- "$@" 2>&1)" || { echo "It didn't work: ${out//$ORIGIN*/}" | head -3; exit 1; }
link="$(grep -oE "${ORIGIN}/[^[:space:]]+" <<< "$out" | head -1)"
[ -n "$link" ] || { echo "No link was made. Is there an owner already? Then give your name: scripts/open-owner-link.sh \"Your name\""; exit 1; }
open "$link"
echo "Opened in your browser. Make a passkey there within 30 minutes. The link works once."
