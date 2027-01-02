#!/bin/sh
# Applies every migration to an empty Postgres and runs the SQL tests.
# Uses psql with the usual PGHOST, PGUSER and PGPASSWORD settings.
# Each *.test.sql file runs in its own transaction that is rolled back, and
# fails by raising an exception.
set -eu
cd "$(dirname "$0")/../.."
run() { psql -v ON_ERROR_STOP=1 -q -X "$@"; }
run -f tests/sql/supabase-stubs.sql
for migration in supabase/migrations/*.sql; do
  run -f "$migration"
done
run -c 'grant all on all tables in schema public to service_role'
for test_file in tests/sql/*.test.sql; do
  echo "== $test_file"
  run -o /dev/null -f "$test_file"
done
echo "SQL tests passed"
