# takeoffs

The web page of the takeoff app, served by GitHub Pages at `<owner>.github.io/takeoffs/` (repo renamed from takeoff-page, 2026-12-20). It holds **no data and no secret**: plan
sets, records and sign-in live in Supabase behind row security and the app's sign-in list, and takeoff runs happen
in a private repo. Never put a plan set, a builder's document or a key in this repo: it is public.

- `index.html`, `css/`, `js/app.js`: the page (sign-in, upload, sheet picker with estimate, Run, download).
- `js/review.js`: review and corrections (milestone 3): marks on each sheet to click, add, delete, move and change,
  several at once; live counts; every change saved as a correction; the edited PDF.
- `js/takeofflist.js`: the Takeoffs list: search, filters (status, builder, job, date, cost, review, uploader, test copies)
  and sorting.
- `js/costs.js`: the Costs page: Claude's cost by date, by task (a run split into its steps), by builder, and by
  date and task; a CSV download. It reads the run records and learning calls in Supabase; nothing is kept here.
- `js/save.js`: saving a marked or edited PDF: which pages, then to the job's Drive folder or as a download.
- `js/drivejobs.js`: the Job picker: pick, add or rename one of the builder's job folders on Drive.
- `js/config.js`: the Supabase address and its publishable key (public by design).
- `vendor/`: copies of supabase-js 2.120.1 (MIT), pdf.js 6.5.438 (Apache 2.0) and pdf-lib 1.17.1 (MIT), so the
  page doesn't depend on a CDN.

Design and decisions: ADRs 0047, 0048 and 0051 in the private engine repo.

## Brand
The company's name, logo, colours, font and icons are not in this repo. On each push to main, `.github/workflows/deploy.yml`
fetches this app's folder from the private brand repo (secret `BRAND_TOKEN`, variables `BRAND_REPO`, `BRAND_PATH`),
`scripts/build.mjs` fills them into the page, and the result is published to GitHub Pages (Settings > Pages > Source:
GitHub Actions). Without the brand files the build uses the neutral `brand-default/` (local preview only).

## Moving to Cloudflare (2026-12-24)
`.github/workflows/deploy-cloudflare.yml` builds the same page and publishes it to Cloudflare (`wrangler.jsonc`), then
`scripts/check-live.mjs` checks that every file on the new address matches the build. It needs the secret
`CLOUDFLARE_API_TOKEN` and does nothing without it. GitHub Pages keeps publishing until the new address is tested.

## Releasing a change
Run `sh scripts/new-version.sh` before merging a page change. It stamps a new version on the page files so phones load the new code right away (the page also checks `version.json` and reloads itself when a newer version is live).
