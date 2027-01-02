-- The parts of a Supabase database that the migrations expect, for running
-- them on a plain Postgres (tests/sql/run.sh): the API roles and auth.users.
create role anon;
create role authenticated;
-- Supabase's service_role bypasses row level security.
create role service_role bypassrls;
create schema auth;
create table auth.users (
  id uuid primary key,
  email text,
  created_at timestamptz not null default now()
);
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public
  grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public
  grant usage, select on sequences to service_role;
