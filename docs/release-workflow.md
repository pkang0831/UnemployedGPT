# Branches, releases and rollback

## Branches

- `main` is production: what is on unemployedgpt.com must be on `main`.
  Vercel and Railway deploy `main` (since 2027-01-02). Railway is pinned to one
  commit, so pushing to `main` deploys nothing by itself.
- Work happens on `feature/*` branches cut from `main`. Experiments that must
  never ship (evaluation runs, results) stay on `experiment/*`.
- Every change reaches `main` through a pull request. CI
  (`.github/workflows/ci.yml`) must pass:
  - `npm test`
  - the Vercel build output
  - every migration applied to an empty Postgres, plus the SQL tests
  - the Railway image starting with the production flags
- Codex reviews each pull request. Read its comments before merging.
- Nobody force-pushes `main` or a shared branch, and branches are not deleted
  as part of a release.

## Releasing

Neither host deploys on push; releasing is a separate, deliberate step after
the merge.

1. Apply any new migration in `supabase/migrations/` to the Supabase project,
   before the merge.
   - Supabase gives it its own version number. Rename the file to that number
     and push the rename on the same branch.
   - Migrations only add tables, columns and functions, so the running version
     keeps working until the new one is live.
2. Merge the pull request into `main` once CI passes on the renamed file.
3. Set any new Railway variables as staged changes. As of 2027-01-02 these are:
   - `OWNER_USER_IDS`
   - the budget variables in docs/cost-accounting.md
4. Railway first:
   - connect the service to `main` at the new commit, staged, then accept-deploy
   - wait for the log lines `Claude chat: ready` and `Budgets (…)`
   - server changes must stay compatible with the page that is live, because the
     page updates only in the next step
5. Vercel second: deploy production from `main` at the same commit.
6. Check the live site:
   - the page loads and `/api/me` answers
   - after one real chat, `usage_records` has a row and `reply_reservations` is
     empty
   - after a page visit with usage stats on, `analytics_events` has rows
   - the owner can open `/owner`

## Rollback

Undo in the reverse order of the release.

1. Vercel: Deployments → the previous production deployment → Instant
   Rollback. Production domains then stop moving to new deployments until a
   deployment is promoted (`vercel promote`).
2. Railway: Deployments → the previous deployment → Rollback. This restores
   its image and its variables. Deployments older than the plan's retention
   cannot be rolled back; then deploy the older commit instead.
3. Git: revert the change on a branch (`git revert -m 1 <merge commit>` for a
   merge) and open a pull request into `main`. Never reset `main`.
4. Database: leave added tables and functions in place; old code ignores
   them. If one must go, remove it with a new migration, never by hand.
   - The older functions `take_free_call` and `spend_credits` are kept, so a
     server rolled back to before cost accounting still works.
   - The kill switch (`cost_controls`) is the fastest way to stop Claude spending
     without any rollback. Use the owner dashboard or the SQL in
     docs/cost-accounting.md.

Stripe, Supabase and Google settings are not part of a deploy and are not
changed by a rollback.
