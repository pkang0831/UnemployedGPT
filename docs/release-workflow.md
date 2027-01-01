# Branches, releases and rollback

## Branches

- `main` is production: what is on unemployedgpt.com must be on `main`.
  Until Vercel and Railway are switched to `main`, they still build
  `web/public-access`, which then must not get commits that `main` lacks.
- Work happens on `feature/*` branches cut from `main`. Experiments that must
  never ship (evaluation runs, results) stay on `experiment/*`.
- Every change reaches `main` through a pull request. CI
  (`.github/workflows/ci.yml`) must pass: `npm test`, the Vercel build output,
  and the Railway image starting with the production flags.
- Nobody force-pushes `main` or a shared branch, and branches are not deleted
  as part of a release.

## Releasing

Neither host deploys on push; releasing is a separate, deliberate step after
the merge.

1. Merge the pull request into `main`.
2. Apply any new migration in `supabase/migrations/` to the Supabase project.
   Migrations only add tables, columns and functions, so the running version
   keeps working until the new one is live.
3. Railway first: deploy the `main` commit and wait for the log line
   `Claude chat: ready`. Server changes stay compatible with the page that is
   live, because the page updates only in the next step.
4. Vercel second: redeploy production with the same commit.
5. Check the live site: the page loads, `/api/me` answers, one chat reply.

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

Stripe, Supabase and Google settings are not part of a deploy and are not
changed by a rollback.
