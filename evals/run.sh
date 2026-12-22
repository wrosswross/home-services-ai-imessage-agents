#!/usr/bin/env bash
# Runs the replay harness under the shared fake clock. Arguments go to
# src/eval/replay/run.ts (--scenario ID, --no-judge, --seed-only, --runs N).
set -euo pipefail

COMMS_DIR="$(cd "$(dirname "$0")/.." && pwd)"
export EVAL_DATABASE_URL="${EVAL_DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:5432/village_eval}"
export EVAL_CLOCK_FILE="${EVAL_CLOCK_FILE:-/tmp/vinny-evals/faketime.rc}"
# The records API is served by this same app, started as a second server.
export VILLAGE_DIR="${VILLAGE_DIR:-$COMMS_DIR}"

lib="${FAKETIME_LIB:-}"
if [ -z "$lib" ]; then
  for candidate in /usr/lib/x86_64-linux-gnu/faketime/libfaketime.so.1 /usr/lib/aarch64-linux-gnu/faketime/libfaketime.so.1 /usr/local/lib/faketime/libfaketime.so.1; do
    if [ -f "$candidate" ]; then lib="$candidate"; break; fi
  done
fi
if [ -z "$lib" ]; then
  echo "run.sh: libfaketime not found. Install it (apt-get install faketime) or set FAKETIME_LIB." >&2
  exit 2
fi

mkdir -p "$(dirname "$EVAL_CLOCK_FILE")"
[ -f "$EVAL_CLOCK_FILE" ] || echo "+0s" > "$EVAL_CLOCK_FILE"
chmod 644 "$EVAL_CLOCK_FILE"

cd "$COMMS_DIR"
LD_PRELOAD="$lib" FAKETIME_TIMESTAMP_FILE="$EVAL_CLOCK_FILE" FAKETIME_NO_CACHE=1 DONT_FAKE_MONOTONIC=1 \
  exec npx tsx --tsconfig tsconfig.json src/eval/replay/run.ts "$@"
