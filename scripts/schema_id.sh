#!/usr/bin/env bash
# A number for what `npm run control -- migrate` writes into the database: the tables, and the limits of caps.ts.
# After migrate, it goes into the repository variable CONTROL_MIGRATED, and the deploy workflow compares it.
set -euo pipefail
cd "$(dirname "$0")/.."
export LC_ALL=C
cat migrations/*.sql src/server/caps.ts | { sha256sum 2>/dev/null || shasum -a 256; } | cut -c1-16
