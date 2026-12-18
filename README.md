# takeoff-page

The web page of Vision Electrical's takeoff app, served by GitHub Pages. It holds **no data and no secret**: plan
sets, records and sign-in live in Supabase behind row security and the app's sign-in list, and takeoff runs happen
in a private repo. Never put a plan set, a builder's document or a key in this repo: it is public.

- `index.html`, `css/`, `js/app.js`: the page (sign-in, upload, sheet picker with estimate, Run, download).
- `js/config.js`: the Supabase address and its publishable key (public by design).
- `vendor/`: copies of supabase-js 2.120.1 (MIT), pdf.js 6.5.438 (Apache 2.0) and pdf-lib 1.17.1 (MIT), so the
  page doesn't depend on a CDN.

Design and decisions: ADRs 0047 and 0048 in the private engine repo.
