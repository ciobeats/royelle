#!/usr/bin/env bash
# Never use a connection string or an existing database with these fixtures.
set -euo pipefail
repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
bin=${PG_BIN:-$(pg_config --bindir)}
share=${PG_SHAREDIR:-$(pg_config --sharedir)}
scratch=$(mktemp -d "${TMPDIR:-/tmp}/royelle-rls.XXXXXX")
port=$((50000 + RANDOM % 10000))
cleanup() {
  if [ -f "$scratch/pg/postmaster.pid" ]; then
    "$bin/pg_ctl" -D "$scratch/pg" -w stop
  fi
  rm -rf "$scratch"
}
trap cleanup EXIT

"$bin/initdb" -L "$share" -D "$scratch/pg" -A trust -U postgres --no-locale > "$scratch/init.log" 2>&1 ||
  { cat "$scratch/init.log"; exit 1; }
"$bin/pg_ctl" -D "$scratch/pg" -l "$scratch/postgres.log" \
  -o "-c unix_socket_directories='' -c listen_addresses=127.0.0.1 -p $port" -w start ||
  { cat "$scratch/postgres.log"; exit 1; }
"$bin/psql" -X -h 127.0.0.1 -p "$port" -d postgres -U postgres -v ON_ERROR_STOP=1 \
  -f "$repo/tests/sql/feature-permissions-fixture.sql" \
  -f "$repo/supabase/migrations/20261218080000_royelle_feature_permissions.sql" \
  -f "$repo/tests/sql/feature-permissions-assertions.sql"
