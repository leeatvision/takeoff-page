// Builds the site into _site/: the page files, index.html with the brand's values filled in, and the brand's
// stylesheet, logo and icons. Uses brand/ when present (the private brand files, checked out by the deploy
// workflow), otherwise the neutral placeholders in brand-default/. REQUIRE_BRAND=1 refuses the fallback.
// Preview locally: node scripts/build.mjs, then serve _site/ (python3 -m http.server -d _site).
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const dir = existsSync("brand/brand.json") ? "brand" : "brand-default";
if (dir === "brand-default" && process.env.REQUIRE_BRAND) {
  console.error("brand/ is missing: the private brand files didn't check out.");
  process.exit(1);
}
const b = JSON.parse(readFileSync(`${dir}/brand.json`, "utf8"));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const values = {
  APP_NAME: esc(b.appName), SHORT_NAME: esc(b.shortName || b.appName), THEME_COLOR: esc(b.themeColor), COMPANY: esc(b.company || ""),
  HEADER_NAME: esc(b.headerName ?? b.company ?? ""), HEADER_TAG: esc(b.headerTag ?? "takeoff"), COMPANY_SHORT: esc(b.companyShort || ""),
};
const fill = (text) => text.replace(/%%([A-Z_]+)%%/g, (m, k) => {
  if (values[k] === undefined) throw new Error(`No brand value for ${m}`);
  return values[k];
});

rmSync("_site", { recursive: true, force: true });
mkdirSync("_site");
for (const f of ["css", "js", "vendor", ".nojekyll", "version.json"]) cpSync(f, `_site/${f}`, { recursive: true });
writeFileSync("_site/index.html", fill(readFileSync("index.html", "utf8")));
for (const f of ["brand.css", "logo-mark.png", "icon-192.png", "icon-512.png", "apple-touch-icon.png", ...(b.files || [])]) {
  cpSync(`${dir}/${f}`, `_site/${f}`);
}
writeFileSync("_site/manifest.webmanifest", JSON.stringify({
  name: b.appName, short_name: b.shortName || b.appName, start_url: "./", scope: "./", display: "standalone",
  background_color: "#ffffff", theme_color: b.themeColor,
  icons: [{ src: "icon-192.png", sizes: "192x192", type: "image/png" }, { src: "icon-512.png", sizes: "512x512", type: "image/png" }],
}, null, 2));
console.log(`Built _site/ with ${dir}/`);
