// After a Cloudflare publish: every file in _site/ must come back from the live address exactly as built.
// A brand-new address or version can take a little while to answer, so each file is tried for up to two minutes.
// Usage: node scripts/check-live.mjs <wrangler output file, or an address>
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";

const arg = process.argv[2];
const url = existsSync(arg)
  ? readFileSync(arg, "utf8").trim().split("\n").map((l) => JSON.parse(l)).find((e) => e.type === "deploy")?.targets?.[0]
  : arg;
if (!url) { console.error("No address in Wrangler's output."); process.exit(1); }
const base = `${url.startsWith("http") ? url : `https://${url}`}`.replace(/\/$/, "");
const files = readdirSync("_site", { recursive: true }).map(String)
  .filter((f) => statSync(`_site/${f}`).isFile() && f !== ".nojekyll");

const deadline = Date.now() + Number(process.env.CHECK_MS || 120_000);
let bad = 0;
for (const f of files) {
  const want = readFileSync(`_site/${f}`);
  let why;
  for (;;) {
    try {
      const r = await fetch(`${base}/${f === "index.html" ? "" : f}`, { cache: "no-store" });
      const got = Buffer.from(await r.arrayBuffer());
      why = !r.ok ? `status ${r.status}` : got.equals(want) ? "" : "different content";
    } catch (e) { why = e.cause?.code || e.message; }
    if (!why || Date.now() > deadline) break;
    await new Promise((ok) => setTimeout(ok, 5000));
  }
  if (why) { bad++; console.error(`${f}: ${why}`); }
}
console.log(`${files.length - bad} of ${files.length} files are live and match.`);
process.exit(bad ? 1 : 0);
