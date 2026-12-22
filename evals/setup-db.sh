#!/usr/bin/env bash
# Builds the replay database from scratch: the messaging schema (comms), then
# the records schema (public).
# Postgres must already run under libfaketime with the shared clock file
# (see evals/README.md). Loopback only; it refuses any other host.
set -euo pipefail
export PGOPTIONS="--client-min-messages=warning"

DB_URL="${EVAL_DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:5432/village_eval}"
COMMS_DIR="$(cd "$(dirname "$0")/.." && pwd)"

host="$(node -e 'console.log(new URL(process.argv[1]).hostname)' "$DB_URL")"
case "$host" in
  localhost|127.0.0.1|::1) ;;
  *) echo "setup-db: refusing non-loopback database host $host" >&2; exit 1 ;;
esac

db_name="$(node -e 'console.log(new URL(process.argv[1]).pathname.slice(1))' "$DB_URL")"
admin_url="${DB_URL%/*}/postgres"
psql "$admin_url" -v ON_ERROR_STOP=1 -q -c "DROP DATABASE IF EXISTS \"$db_name\"" -c "CREATE DATABASE \"$db_name\""

echo "setup-db: messaging schema (comms)"
(cd "$COMMS_DIR" && DATABASE_URL="$DB_URL" DIRECT_URL="$DB_URL" npx prisma migrate deploy >/dev/null)

echo "setup-db: records schema (public)"
(cd "$COMMS_DIR" && DATABASE_URL="$DB_URL" DIRECT_URL="$DB_URL" \
  npx prisma db push --schema prisma/records.prisma --skip-generate >/dev/null)

echo "setup-db: ready at $(node -e 'const u=new URL(process.argv[1]); console.log(u.host+u.pathname)' "$DB_URL")"
