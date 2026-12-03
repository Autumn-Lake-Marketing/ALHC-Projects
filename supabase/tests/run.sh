#!/usr/bin/env bash
# Applies every migration to a throwaway local Postgres (with a Supabase auth shim) and runs the
# RLS smoke test. Requires Postgres server binaries (initdb, pg_ctl) on PATH or in PG_BIN.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PG_BIN="${PG_BIN:-$(dirname "$(command -v initdb 2>/dev/null || ls -d /usr/lib/postgresql/*/bin/initdb | tail -1)")}"
DATA_DIR="$(mktemp -d)"
PORT="${PG_TEST_PORT:-54329}"

cleanup() {
  "$PG_BIN/pg_ctl" -D "$DATA_DIR" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$DATA_DIR"
}
trap cleanup EXIT

"$PG_BIN/initdb" -D "$DATA_DIR" -U postgres --auth=trust >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -o "-p $PORT -k $DATA_DIR -c listen_addresses=''" -w start >/dev/null

PSQL=("$PG_BIN/psql" -h "$DATA_DIR" -p "$PORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)

"${PSQL[@]}" -f "$ROOT/supabase/tests/auth_shim.sql"
for migration in "$ROOT"/supabase/migrations/*.sql; do
  # Optional pre-migration fixture: old-model rows a later suite checks the data migration against.
  fixture="$ROOT/supabase/tests/fixtures/before_$(basename "$migration")"
  if [ -f "$fixture" ]; then
    echo "loading fixtures/$(basename "$fixture")"
    "${PSQL[@]}" -f "$fixture"
  fi
  echo "applying $(basename "$migration")"
  "${PSQL[@]}" -f "$migration"
done
# Statements the hosted migration role can't run (storage.objects policies), applied by hand on
# the hosted project as the storage owner. The local test database owns everything.
for manual in "$ROOT"/supabase/manual/*.sql; do
  [ -f "$manual" ] || continue
  echo "applying manual/$(basename "$manual")"
  "${PSQL[@]}" -f "$manual"
done
"${PSQL[@]}" -f "$ROOT/supabase/seed.sql"
for test in "$ROOT"/supabase/tests/*_smoke.sql; do
  # DB_TEST_ONLY='zz62_*' runs only matching suites (and the 00_ harness steps) — a quick loop
  # while building one; CI and the full check run every suite.
  if [ -n "${DB_TEST_ONLY:-}" ]; then
    name="$(basename "$test")"
    # shellcheck disable=SC2053
    if [[ "$name" != 00_* && "$name" != $DB_TEST_ONLY ]]; then continue; fi
  fi
  echo "running $(basename "$test")"
  "${PSQL[@]}" -f "$test"
done
