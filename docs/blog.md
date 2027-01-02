# Blog and landing pages

Added 2027-01-02 for the launch. Static marketing pages next to the app:
plain HTML in `dist/`, no scripts, no cookies, no analytics, no Vercel function.

## Files and addresses

| Address | File | Notes |
| --- | --- | --- |
| `/blog`, `/blog/` | `dist/blog/index.html` | List of posts. Canonical `https://unemployedgpt.com/blog/` |
| `/blog/<slug>` | `dist/blog/<slug>.html` | One file per post |
| `/useless-ai` | `dist/useless-ai.html` | Landing page |
| `/robots.txt` | `dist/robots.txt` | Disallows `/api/`, `/auth/`, `/owner`; names the sitemap |
| `/sitemap.xml` | `dist/sitemap.xml` | `/`, `/useless-ai`, `/blog/` and every post |

- `build-web.mjs` already copies all of `dist/` to `web-dist/`, so the build is unchanged.
- `vercel.json` rewrites the extensionless addresses to the files, like `/privacy`.
- `dev.mjs` serves the same addresses. It only serves listed files, so each post's
  slug is in `blogPosts` there.
- Each page has a title, description, canonical address, Open Graph and Twitter tags,
  and Article (or WebApplication) JSON-LD. The preview image is `/og.png`, the one
  brand image of docs/sharing.md.
- The home page (`dist/index.html`) also got a description, a canonical address and
  the same preview tags, as plain tags before the theme script. Campaign links point
  at the app, so this is the preview people see when a link to it is posted.

## Links to the app

Every link from these pages to the app carries its own `utm_source`: `blog_<post>` for
posts and the blog index, `seo_useless_ai` for the landing page. `/owner` groups new
visitors by first-touch source, so each page shows as its own row.

These pages never link to `/s/<id>`: a visitor arriving through a share link counts as
brought by a share (docs/sharing.md), which would inflate K.

## Adding or changing a post

The HTML is generated outside this repository from the marketing team's markdown, so
edit the generated file or regenerate it there. To add a post:

1. Add `dist/blog/<slug>.html` with the same head tags as the others.
2. Add the slug to `blogPosts` in `dev.mjs`.
3. Add `https://unemployedgpt.com/blog/<slug>` to `dist/sitemap.xml` and a link on
   `dist/blog/index.html`.

`tests/blog.test.mjs` fails when any of these is missing. It also fails when a page
loses its metadata, links to a page that does not exist, runs a script, or links to the
app without a page-specific source or through a share link.

## Not measured

Visits to these pages themselves are not counted: the pages have no analytics. Only the
click-through to the app is, as a `landing_viewed` with the page's `utm_source`.
Counting page views would mean loading the analytics client here, with its opt-out and
Global Privacy Control rules.

## Release

- No migration, no environment variable, no Railway change is needed. Vercel serves the
  files. `dev.mjs` changes only what the local and Railway servers serve directly.
- The branch is based on `feature/share-links` (PR #13), because it uses `/og.png` and
  the reformatted `vercel.json` from there. Merge it after PR #13. Then a Vercel
  production deploy from `main` publishes it.
- Rollback: redeploy the previous Vercel production deployment.
- If PR #13 is held: rebase onto `main`. Expect two small conflicts, in `vercel.json` (add
  the four rewrites) and in the `types` / `pageFiles` maps of `dev.mjs`. `/og.png` then
  has to come along from PR #13.
- The global `Cache-Control: private, no-store` header also applies to these pages. It
  is fine for now. Relaxing it for `/blog/*`, `/useless-ai`, `/robots.txt` and
  `/sitemap.xml` would be a separate change.
