// Takeoff page (milestone 1: light skeleton, ADR 0047; milestone 3: review, js/review.js;
// milestone 4: learning, js/learning.js; costs, js/costs.js).
// Sign in, upload a whole plan set, untick sheets, see the estimate, press Run, save the marked PDF, then
// review and edit the marks and save the edited PDF (to the job in Drive, or as a download).
// The page holds no data and no secret: records and files are in Supabase behind sign-in and row security; the
// run happens on GitHub Actions, started by the Supabase function `start-run`.
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, COMPANY_SHORT, SCHEMA, BUCKET, PART_LIMIT_BYTES } from "./config.js?v=20261222234317";
import * as pdfjs from "../vendor/pdf-6.5.438.min.mjs";
import { icon } from "./icons.js?v=20261222234317";
import { showReview } from "./review.js?v=20261222234317";
import { showLibrary } from "./library.js?v=20261222234317";
import { estimateRun } from "./estimate.js?v=20261222234317";
import { showLearning } from "./learning.js?v=20261222234317";
import { showCosts } from "./costs.js?v=20261222234317";
import { jobNames, jobPicker, jobsFromDrive } from "./drivejobs.js?v=20261222234317";
import { pageList, pickPages, CHOICE_WORD } from "./download.js?v=20261222234317";
import { askSave, driveSaves, saveToDrive } from "./save.js?v=20261222234317";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdf.worker-6.5.438.min.mjs", import.meta.url).href;

const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { db: { schema: SCHEMA } });
const main = document.getElementById("main");
const ACTIVE = ["queued", "running"];
let pollTimer = null;
let settingsCache = null;
let openPdf = { jobId: null, doc: null }; // the plan set open for previews

// ---------- small helpers ----------
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
};
const money = (d) => "$" + Number(d || 0).toFixed(2);
const when = (t) => (t ? new Date(t).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "");
function toast(msg, ms = 3500) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), ms);
}
function statusPill(s) {
  const cls = { finished: "ok", "finished with problems": "warn", failed: "bad", queued: "run", running: "run" }[s] || "";
  return h("span", { class: "pill " + cls }, s === "ready" ? "ready to run" : s);
}
// The app page never zooms (Lee, 2026-12-21). iPhone Safari ignores the viewport's user-scalable=no, so its pinch
// gestures are stopped here too; the plan viewer and the full-screen sheet do their own pinch zoom with pointer events.
const ZOOMS_ITSELF = ".rv-viewer, .sv-stage";
for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
}
document.addEventListener("touchmove", (e) => {
  if (e.touches.length > 1 && !e.target.closest?.(ZOOMS_ITSELF)) e.preventDefault();
}, { passive: false });

function fail(where, error) {
  console.error(where, error);
  toast(`${where}: ${error?.message || error}`, 8000);
}
// Calls one of the app's Supabase functions; a refusal comes back as an Error with the function's own words.
async function invoke(name, body) {
  const { data, error } = await sb.functions.invoke(name, { body });
  if (error) {
    let text = error.message;
    try { text = (await error.context.json()).error || text; } catch {}
    throw new Error(text);
  }
  return data;
}

function reviewContext() {
  return { sb, h, toast, fail, main, planDoc, joinPdfs, fetchParts, localDate, invoke, BUCKET, savePdf,
    onLeave: (f) => leaving.push(f), reload: () => route(),
    poll: (f) => { clearInterval(pollTimer); pollTimer = setInterval(() => f().catch(console.warn), 5000); } };
}

// A marked PDF downloaded earlier (maybe changed in another PDF program) goes back in: its markups become the job's
// marks again and every difference is saved as a correction. The file carries its job's id inside.
async function jobOfMarkedPdf(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  looksLikePdf(bytes.slice(0, 1024));
  // pdf-lib, since pdf.js doesn't list the file the engine attaches (its Names tree holds the spec in place)
  const { PDFDocument, PDFName, PDFArray, PDFDict, decodePDFRawStream } = window.PDFLib;
  let entry = null;
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
    const list = doc.catalog.lookupMaybe(PDFName.of("Names"), PDFDict)?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict)
      ?.lookupMaybe(PDFName.of("Names"), PDFArray);
    for (let i = 0; list && i + 1 < list.size(); i += 2) {
      if (list.lookup(i).decodeText() !== "takeoff.json") continue;
      const file = list.lookup(i + 1, PDFDict).lookup(PDFName.of("EF"), PDFDict).lookup(PDFName.of("F"));
      entry = { content: decodePDFRawStream(file).decode() };
    }
  } catch (e) { console.warn("attachment", e); }
  if (!entry) throw new Error("This isn't a marked PDF from the takeoff app (it doesn't carry the run's data).");
  const data = JSON.parse(new TextDecoder().decode(entry.content));
  if (!/^[0-9a-f-]{36}$/.test(data.job_id || "")) throw new Error("This marked PDF doesn't say which job it belongs to.");
  return { jobId: data.job_id, bytes };
}

async function uploadMarked(jobId, bytes) {
  const path = `jobs/${jobId}/uploads/${crypto.randomUUID()}.pdf`;
  if (bytes.length > PART_LIMIT_BYTES) throw new Error("This marked PDF is over 45 MB; it can't be read back yet.");
  const { error } = await sb.storage.from(BUCKET).upload(path, new Blob([bytes], { type: "application/pdf" }),
    { contentType: "application/pdf", upsert: false });
  if (error) throw new Error("Upload failed: " + error.message);
  await invoke("review-step", { job_id: jobId, step: "upload", path });
}

async function settings() {
  if (settingsCache) return settingsCache;
  const { data, error } = await sb.from("settings").select("key,value");
  if (error) throw error;
  settingsCache = Object.fromEntries(data.map((r) => [r.key, r.value]));
  return settingsCache;
}

// ---------- new version check ----------
// A phone can keep the old page for a while after a change. If the site's version.json (never cached) names a newer
// version than this page, load the page again under that version so every file comes fresh.
(async () => {
  try {
    const mine = document.querySelector('meta[name="app-version"]')?.content;
    const { v } = await (await fetch(`version.json?t=${Date.now()}`, { cache: "no-store" })).json();
    if (v && mine && v !== mine && new URLSearchParams(location.search).get("v") !== v) {
      location.replace(`${location.pathname}?v=${v}${location.hash}`);
    }
  } catch { /* no version file: carry on */ }
})();

// ---------- routing ----------
window.addEventListener("hashchange", route);
// Supabase also says SIGNED_IN when a signed-in page opens or comes back to the front (phones): only a real sign-in
// redraws the page, or the screen loads twice and the review's live channel is set up twice (Lee's first-load error).
let showingSignedIn = false;
sb.auth.onAuthStateChange((event) => {
  if ((event === "SIGNED_IN" && !showingSignedIn) || event === "SIGNED_OUT") route();
});
document.getElementById("sign-out").addEventListener("click", async () => { await sb.auth.signOut(); location.hash = "#/"; });

let leaving = [];
async function route() {
  clearInterval(pollTimer);
  leaving.splice(0).forEach((f) => { try { f(); } catch (e) { console.warn(e); } });
  const { data: { session } } = await sb.auth.getSession();
  showingSignedIn = !!session;
  document.getElementById("nav").hidden = !session;
  if (!session) return showSignIn();
  document.getElementById("who").textContent = session.user.email;
  const here = location.hash === "#/library" ? "library" : location.hash === "#/learning" ? "learning"
    : location.hash === "#/costs" ? "costs" : "jobs";
  document.querySelectorAll("#nav a[data-route]").forEach((a) => a.classList.toggle("active", a.dataset.route === here));
  const m = location.hash.match(/^#\/job\/([0-9a-f-]{36})$/);
  const r = location.hash.match(/^#\/job\/([0-9a-f-]{36})\/review(?:\/(\d+))?$/);
  try {
    if (location.hash === "#/library") await showLibrary(reviewContext());
    else if (location.hash === "#/learning") await showLearning(reviewContext());
    else if (location.hash === "#/costs") await showCosts(reviewContext());
    else if (r) await showReview(reviewContext(), r[1], r[2] ? Number(r[2]) : null);
    else if (m) await showJob(m[1]);
    else await showHome();
  } catch (e) { fail("Couldn't load the page", e); }
}

// ---------- sign in ----------
function showSignIn() {
  // The same email and 6-digit PIN as the planning app: its existing sign-in function (pin-auth) checks the PIN
  // and hands back a session. Nobody has a separate password, and no email is sent. Takeoff jobs stay visible
  // only to the people on takeoff.allowed_emails.
  const email = h("input", { type: "email", autocomplete: "username", required: true });
  const pin = h("input", { type: "password", inputmode: "numeric", autocomplete: "current-password", maxlength: "6",
    pattern: "[0-9]{6}", required: true });
  const msg = h("div");
  const go = h("button", { class: "primary", type: "submit" }, "Sign in");
  const form = h("form", { class: "card", style: "max-width:460px;margin:40px auto" },
    h("h1", {}, "Sign in"),
    h("p", { class: "muted small" }, `Use your email and the same 6-digit PIN as ${COMPANY_SHORT ? COMPANY_SHORT + "'s" : "the"} planning app. Only listed people can use the takeoff app.`),
    h("label", {}, "Email"), email, h("label", {}, "6-digit PIN"), pin,
    h("div", { style: "margin-top:16px" }, go), msg);
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    msg.replaceChildren();
    go.disabled = true;
    try {
      const { data, error } = await sb.functions.invoke("pin-auth",
        { body: { action: "login", email: email.value.trim().toLowerCase(), pin: pin.value.trim() } });
      if (error) {
        let text = error.message;
        try { text = (await error.context.json()).error || text; } catch {}
        throw new Error(text);
      }
      const { error: se } = await sb.auth.setSession({ access_token: data.access_token, refresh_token: data.refresh_token });
      if (se) throw se;
    } catch (e) {
      msg.replaceChildren(h("div", { class: "error" }, "Sign-in failed: " + (e.message || e)));
      go.disabled = false;
    }
  });
  main.replaceChildren(form);
}

// ---------- home: new job + jobs list ----------
async function showHome() {
  const allowed = await sb.from("allowed_emails").select("email").limit(1);
  if (allowed.error || !allowed.data.length) {
    main.replaceChildren(h("div", { class: "card" }, h("h1", {}, "Not on the list"),
      h("p", {}, "You're signed in, but this account isn't on the takeoff app's list. Ask Lee to add it.")));
    return;
  }
  const [{ data: builders, error: be }, { data: jobs, error: je }, driveJobs] = await Promise.all([
    sb.from("builders").select("name,source,active").order("name"),
    sb.from("jobs").select("id,created_at,created_by,builder,plan_name,pages,status,drive_job_id").order("created_at", { ascending: false }).limit(50),
    jobsFromDrive(sb),
  ]);
  if (be || je) throw be || je;
  const names = await jobNames(sb, jobs.map((j) => j.drive_job_id));

  // Builders come from the folder names in a Drive folder, every 15 minutes (Lee, 2026-12-20). Until the first Drive
  // list arrives, people can still add one here.
  const fromDrive = builders.some((b) => b.source === "drive");
  const builderSel = h("select", {}, h("option", { value: "" }, "Pick the builder…"),
    builders.filter((b) => b.active !== false).map((b) => h("option", { value: b.name }, b.name)),
    fromDrive ? null : h("option", { value: "__new" }, "Add a builder…"));
  const newBuilder = h("input", { type: "text", placeholder: "Builder's name", hidden: true });
  builderSel.addEventListener("change", () => { newBuilder.hidden = builderSel.value !== "__new"; });
  const picker = driveJobs ? jobPicker({ sb, h, toast }) : null;
  builderSel.addEventListener("change", () => picker?.setBuilder(builderSel.value === "__new" ? "" : builderSel.value));
  const file = h("input", { type: "file", accept: "application/pdf,.pdf", class: "drop-input" });
  const fileName = h("span", { class: "drop-text" }, "Choose the whole plan set (PDF)");
  file.addEventListener("change", () => { fileName.textContent = file.files[0]?.name || "Choose the whole plan set (PDF)"; });
  const drop = h("label", { class: "drop" }, icon("upload", 22), fileName, file);
  const status = h("div", { class: "small muted", style: "margin-top:10px" });
  const go = h("button", { class: "primary", type: "submit" }, "Upload");
  const form = h("form", { class: "card" },
    h("div", { class: "card-head" }, h("h2", {}, icon("plus", 16), "New takeoff")),
    h("label", {}, "Builder"), builderSel, newBuilder,
    fromDrive ? h("div", { class: "small muted", style: "margin-top:4px" }, "Missing a builder? Add a folder for them in the builders folder on Drive; it shows here within 15 minutes.") : null,
    picker ? [h("label", {}, "Job"), picker.el] : null,
    h("label", {}, "Plan set"), drop,
    h("div", { style: "margin-top:14px" }, go), status);
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    let builder = builderSel.value === "__new" ? newBuilder.value.trim() : builderSel.value;
    if (!builder) return toast("Pick the builder first. The app never guesses one.");
    if (!file.files[0]) return toast("Choose the plan set PDF.");
    go.disabled = true;
    try {
      if (builderSel.value === "__new") {
        const { error } = await sb.from("builders").insert({ name: builder });
        if (error && error.code !== "23505") throw error;
      }
      const driveJob = picker ? await picker.settle() : null;
      const jobId = await uploadPlanSet(file.files[0], builder, driveJob, (t) => (status.textContent = t));
      location.hash = `#/job/${jobId}`;
    } catch (e) {
      status.replaceChildren(h("div", { class: "error" }, e.message || String(e)));
      go.disabled = false;
    }
  });

  // Jobs as a list of rows that read on a phone too (Lee, 2026-12-20): plan set, builder and date, status on the right.
  const list = h("div", { class: "card card-flush" }, h("div", { class: "card-head pad" }, h("h2", {}, icon("file", 16), "Recent takeoffs"),
      h("span", { class: "count-badge" }, String(jobs.length))),
    jobs.length ? h("ul", { class: "job-list" }, jobs.map((j) => h("li", {},
      h("a", { href: `#/job/${j.id}` },
        h("span", { class: "job-icon" }, icon("file", 20)),
        h("span", { class: "job-main" }, h("span", { class: "job-name" }, (j.plan_name || "Plan set").replace(/\.pdf$/i, "")),
          h("span", { class: "job-meta" }, `${j.builder || "No builder"} · ${names.has(j.drive_job_id) ? names.get(j.drive_job_id) + " · " : ""}${when(j.created_at)} · ${j.pages || "?"} sheets`)),
        statusPill(j.status), icon("next", 18)))))
      : h("p", { class: "muted pad" }, "No takeoffs yet."));
  const marked = h("input", { type: "file", accept: "application/pdf,.pdf" });
  const markedMsg = h("div", { class: "small muted", style: "margin-top:8px" });
  marked.addEventListener("change", async () => {
    if (!marked.files[0]) return;
    markedMsg.textContent = "Reading the file…";
    try {
      const { jobId, bytes } = await jobOfMarkedPdf(marked.files[0]);
      const { data: known } = await sb.from("jobs").select("id").eq("id", jobId).maybeSingle();
      if (!known) throw new Error("This marked PDF's job isn't in the app any more.");
      markedMsg.textContent = "Uploading…";
      await uploadMarked(jobId, bytes);
      location.hash = `#/job/${jobId}/review`;
    } catch (e) { markedMsg.replaceChildren(h("div", { class: "error" }, e.message || String(e))); }
  });
  const reopen = h("div", { class: "card" }, h("div", { class: "card-head" }, h("h2", {}, icon("download", 16), "Keep editing a marked PDF")),
    h("p", { class: "small muted" }, "Upload a marked or edited PDF you saved earlier. Its marks become the job's marks again; any changes made to it in another program are saved as corrections."),
    marked, markedMsg);
  main.classList.remove("wide");
  main.replaceChildren(h("div", { class: "page-head" }, h("h1", {}, "Takeoffs"),
      h("p", { class: "muted" }, "Upload a plan set, let the takeoff run, then review and correct the marks.")),
    h("div", { class: "home-grid" }, list, h("div", { class: "home-side" }, form, reopen)));
}

// ---------- upload ----------
export function looksLikePdf(head) {
  const s = new TextDecoder("latin1").decode(head);
  if (s.startsWith("PK")) throw new Error("This file is a zip archive, not a PDF. Unzip it and upload the PDF inside.");
  if (!s.includes("%PDF-")) throw new Error("This file isn't a PDF.");
}

async function uploadPlanSet(file, builder, driveJob, say) {
  say("Checking the file…");
  const bytes = new Uint8Array(await file.arrayBuffer());
  looksLikePdf(bytes.slice(0, 1024));
  let doc;
  try {
    doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  } catch (e) {
    if (e?.name === "PasswordException") throw new Error("The PDF is password-protected. Upload an unlocked copy.");
    throw new Error("The PDF couldn't be opened; it may be damaged.");
  }
  const pages = doc.numPages;
  say(`Reading sheet numbers from ${pages} pages…`);
  const guesses = await guessSheets(doc, say);
  const rules = (await settings()).sheet_suggestions || { skip_disciplines: [] };
  const skip = new Set((rules.skip_disciplines || []).map((d) => d.toUpperCase()));

  const jobId = crypto.randomUUID();
  const parts = await splitForUpload(bytes, pages, say);
  const planParts = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    say(`Uploading${parts.length > 1 ? ` part ${i + 1} of ${parts.length}` : ""} (${(p.bytes.length / 1048576).toFixed(1)} MB)…`);
    const path = `jobs/${jobId}/plan-part-${i + 1}.pdf`;
    const { error } = await sb.storage.from(BUCKET).upload(path, new Blob([p.bytes], { type: "application/pdf" }),
      { contentType: "application/pdf", upsert: false });
    if (error) throw new Error("Upload failed: " + error.message);
    planParts.push({ path, first_page: p.first, last_page: p.last });
  }
  say("Saving the job…");
  const { error: je } = await sb.from("jobs").insert({ id: jobId, builder, plan_name: file.name, plan_bytes: file.size,
    plan_parts: planParts, pages, ...(driveJob ? { drive_job_id: driveJob } : {}) });
  if (je) throw je;
  const rows = guesses.map((g, i) => {
    const discipline = (g.number.match(/^[A-Z]+/) || [""])[0];
    const suggested = !(discipline && (skip.has(discipline) || skip.has(discipline[0])));
    return { job_id: jobId, page: i + 1, guess_number: g.number, guess_name: g.name, suggested, chosen: suggested };
  });
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await sb.from("sheets").insert(rows.slice(i, i + 500));
    if (error) throw error;
  }
  openPdf = { jobId, doc };
  return jobId;
}

// Splits a big plan set into parts under the storage limit, by page ranges, keeping page order.
export async function splitForUpload(bytes, pages, say) {
  if (bytes.length <= PART_LIMIT_BYTES) return [{ bytes, first: 1, last: pages }];
  say("The file is over 45 MB; splitting it into parts…");
  const { PDFDocument } = window.PDFLib;
  const src = await PDFDocument.load(bytes, { updateMetadata: false });
  const out = [];
  async function build(first, last) {
    const part = await PDFDocument.create({ updateMetadata: false });
    const idx = []; for (let p = first; p <= last; p++) idx.push(p - 1);
    (await part.copyPages(src, idx)).forEach((pg) => part.addPage(pg));
    const b = await part.save({ useObjectStreams: true });
    if (b.length <= PART_LIMIT_BYTES) return out.push({ bytes: b, first, last });
    if (first === last) throw new Error(`Page ${first} alone is over 45 MB, too big to upload. Ask for a lighter PDF.`);
    const mid = Math.floor((first + last) / 2);
    await build(first, mid); await build(mid + 1, last);
  }
  const per = Math.max(1, Math.floor(pages * (PART_LIMIT_BYTES * 0.8) / bytes.length));
  for (let first = 1; first <= pages; first += per) await build(first, Math.min(pages, first + per - 1));
  return out;
}

// ---------- sheet number and name guesses, from the PDF's own text (code, no Claude) ----------
const SHEET_NO = /^[A-Z]{1,3}[-.\s]?\d{1,3}(?:\.\d{1,2})?[A-Z]?$/;

export async function guessSheets(doc, say) {
  const byPage = Array.from({ length: doc.numPages }, () => ({ number: "", name: "" }));
  // 1. Bookmarks, when the architect made them, often read "A2.1 MAIN LEVEL FLOOR PLAN".
  try {
    const outline = (await doc.getOutline()) || [];
    const flat = []; const walk = (items) => items.forEach((it) => { flat.push(it); walk(it.items || []); });
    walk(outline);
    for (const it of flat) {
      let dest = it.dest;
      if (typeof dest === "string") dest = await doc.getDestination(dest);
      if (!Array.isArray(dest) || !dest[0]) continue;
      const idx = typeof dest[0] === "number" ? dest[0] : await doc.getPageIndex(dest[0]);
      const title = (it.title || "").trim().replace(/\s+/g, " ");
      const m = title.match(/^([A-Z]{1,3}[-.]?\d{1,3}(?:\.\d{1,2})?[A-Z]?)\b[\s:\-–—]*(.*)$/);
      if (byPage[idx] && !byPage[idx].number && m) byPage[idx] = { number: m[1], name: m[2] };
      else if (byPage[idx] && !byPage[idx].name && !m) byPage[idx].name = title;
    }
  } catch (e) { console.warn("outline", e); }
  // 2. The title block: the biggest sheet-number text near the right or bottom edge, as seen. A number drawn as
  //    linework has no text: it stays blank, and Claude reads it in the run.
  for (let n = 1; n <= doc.numPages; n++) {
    if (byPage[n - 1].number) continue;
    if (n % 10 === 1) say(`Reading sheet numbers: page ${n} of ${doc.numPages}…`);
    try {
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: 1 });
      const text = await page.getTextContent();
      let best = null;
      for (const it of text.items) {
        const s = (it.str || "").trim();
        if (!SHEET_NO.test(s)) continue;
        const [x, y] = vp.convertToViewportPoint(it.transform[4], it.transform[5]);
        const size = Math.hypot(it.transform[2], it.transform[3]) || it.height || 0;
        // Same rule as the old engine's sheet list: at least 18 pt, in the outer fifth on the right or bottom.
        if (size < 18 || !(x > vp.width * 0.8 || y > vp.height * 0.8)) continue;
        const score = size;
        if (!best || score > best.score) best = { s, score };
      }
      if (best) byPage[n - 1].number = best.s.replace(/\s+/g, "");
      page.cleanup();
    } catch (e) { console.warn("page text", n, e); }
  }
  return byPage;
}

// ---------- one job ----------
async function loadJob(id) {
  const [j, s, r] = await Promise.all([
    sb.from("jobs").select("*").eq("id", id).maybeSingle(),
    sb.from("sheets").select("*").eq("job_id", id).order("page"),
    sb.from("runs").select("*").eq("job_id", id).order("started_at", { ascending: false }).limit(1),
  ]);
  if (j.error || s.error || r.error) throw j.error || s.error || r.error;
  return { job: j.data, sheets: s.data, run: r.data[0] || null };
}

async function showJob(id) {
  const rules = (await settings()).run_rules || {};
  let { job, sheets, run } = await loadJob(id);
  if (!job) { main.replaceChildren(h("div", { class: "card" }, "No such job.")); return; }

  const active = ACTIVE.includes(job.status);
  // The upload's job (a folder in the builder's Drive folder): can be set, changed or renamed at any time.
  let jobPick = null;
  if (await jobsFromDrive(sb)) {
    jobPick = jobPicker({ sb, h, toast }, { onPick: async (driveJob) => {
      const { error } = await sb.from("jobs").update({ drive_job_id: driveJob }).eq("id", id);
      if (error) throw error;
      job.drive_job_id = driveJob;
      toast(driveJob ? "Job saved." : "Job cleared.");
    } });
    jobPick.setBuilder(job.builder, job.drive_job_id);
  }
  const head = h("div", { class: "card job-card" },
    h("div", { class: "job-top" },
      h("div", { class: "job-icon" }, icon("file", 24)),
      h("div", { class: "job-title" },
        h("h1", {}, job.plan_name),
        h("div", { class: "job-meta" },
          metaChip("building", job.builder), metaChip("layers", `${job.pages} pages`),
          metaChip("calendar", `Uploaded ${when(job.created_at)}`), metaChip("user", job.created_by))),
      statusPill(job.status)),
    jobPick ? h("div", { class: "job-row" }, h("span", { class: "field-label" }, icon("folder", 15), "Job"), jobPick.el)
      : null,
    resultBlock(job, run));

  // Sheet picker
  const okAt = Number(rules.estimate_ok_dollars ?? 25);
  const estimateBox = h("div", { class: "estimate" });
  const runBtn = h("button", { class: "primary" }, job.status === "ready" ? "Run" : "Run again");
  const runMsg = h("div");
  const chosenCount = () => sheets.filter((s) => s.chosen).length;
  const paintEstimate = () => {
    const n = chosenCount();
    const e = estimateRun(sheets.filter((s) => s.chosen), rules.estimate);
    const est = e.high;
    const kinds = [e.electrical && `${e.electrical} electrical`, e.other && `${e.other} other`,
      e.unknown && `${e.unknown} with no readable name`].filter(Boolean).join(", ");
    estimateBox.replaceChildren(
      h("div", {}, h("b", {}, n ? `${money(e.low)} to ${money(e.high)}` : money(0)), " estimated for ", n, " of ", sheets.length, " sheets"),
      n ? h("div", { class: "small muted" }, `${kinds}. Electrical sheets cost the most: Claude counts every mark on them.`
        + (e.unknown && !e.electrical ? " No sheet name says electrical, so the range allows for some of the unnamed ones." : "")) : null,
      h("div", { class: "small muted" }, est > okAt
        ? `The high end is over ${money(okAt)}: you'll be asked to OK it before the run starts.`
        : `Under ${money(okAt)}: it runs straight away. Hard cap ${money(rules.hard_cap_dollars ?? 30)}, 2 hours at most.`));
    runBtn.disabled = active || n === 0;
  };

  const setChosen = async (pages, value) => {
    if (active) return;
    const q = sb.from("sheets").update({ chosen: value }).eq("job_id", id);
    const { error } = await (pages === "all" ? q : pages === "suggested" ? q.eq("suggested", true) : q.in("page", pages));
    if (error) return fail("Couldn't save the choice", error);
    for (const s of sheets) if (pages === "all" || (pages === "suggested" ? s.suggested : pages.includes(s.page))) s.chosen = value;
    paintTable(); paintEstimate();
  };

  const grid = h("div", { class: "thumbs" });
  const preview = h("div", { id: "preview" }, h("p", { class: "muted small" }, "Click a sheet to see it here. Click the picture to open it full screen and zoom."));
  const openBig = (pageNo) => openSheetViewer(job, sheets.map((s) => s.page), pageNo, (p) => {
    selected = p; paintTable(); showPreview(job, p, preview, openBig);
  }, { locked: active, chosen: (p) => sheets.find((s) => s.page === p).chosen, set: (p, value) => setChosen([p], value) });
  let selected = null;
  const thumbObserver = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { thumbObserver.unobserve(e.target); queueThumb(job, Number(e.target.dataset.page), e.target); }
  }, { rootMargin: "400px" });
  function paintTable() {
    grid.replaceChildren(...sheets.map((s) => {
      const box = h("input", { type: "checkbox", checked: s.chosen, disabled: active, title: "Read this sheet",
        onclick: (ev) => ev.stopPropagation(), onchange: (ev) => setChosen([s.page], ev.target.checked) });
      const pic = h("div", { class: "pic", "data-page": s.page });
      const cached = thumbCache.get(`${job.id}:${s.page}`);
      if (cached) pic.append(h("img", { src: cached, alt: `Page ${s.page}` })); else thumbObserver.observe(pic);
      const read = [s.sheet_number, s.sheet_name].filter(Boolean).join(" ");
      return h("div", { class: "thumb " + (s.chosen ? "" : "skip ") + (selected === s.page ? "sel" : ""),
        onclick: () => { selected = s.page; paintTable(); showPreview(job, s.page, preview, openBig); },
        ondblclick: () => openBig(s.page) },
        pic,
        h("div", { class: "cap" }, h("label", { class: "tick", onclick: (ev) => ev.stopPropagation() }, box,
          ` Page ${s.page}`), h("span", { class: "muted" }, s.guess_number || "")),
        !s.suggested ? h("div", { class: "small muted" }, "suggested: skip") : null,
        read ? h("div", { class: "small" }, read) : null,
        s.status ? h("div", { class: "small" }, statusPill(s.status)) : null);
    }));
  }
  runBtn.addEventListener("click", () => {
    if (job.marks_status === "ready" && !confirmAgain.shown) {
      confirmAgain.shown = true;
      runMsg.replaceChildren(h("div", { class: "notice" }, "Running again replaces the marks with the new run's marks. Changes already made are kept as corrections. Press Run again to go ahead."));
      return;
    }
    startRun(id, false, runBtn, runMsg);
  });
  const confirmAgain = { shown: false };

  const picker = h("div", { class: "card" },
    h("div", { class: "row", style: "justify-content:space-between" },
      h("h2", { style: "margin:0" }, "Sheets"),
      h("div", { class: "row small" },
        h("button", { disabled: active, onclick: () => setChosen("suggested", true) }, "Tick suggested"),
        h("button", { disabled: active, onclick: () => setChosen("all", true) }, "Tick all"),
        h("button", { disabled: active, onclick: () => setChosen("all", false) }, "Untick all"))),
    h("p", { class: "small muted" }, "Untick the sheets to skip; they're listed as \"skipped by you\". Click a sheet to see it beside the list; click that picture (or double-click a sheet) to open it full screen and zoom, where you can tick or untick it too. The run reads each sheet's number and name from its title block."),
    h("div", { class: "scroll" }, grid));

  const side = h("div", { class: "sticky" },
    h("div", { class: "card" }, estimateBox, h("div", { style: "margin-top:12px" }, runBtn), runMsg),
    h("div", { class: "card" }, preview));
  paintTable(); paintEstimate();
  main.classList.remove("wide");
  main.replaceChildren(head, h("div", { class: "split" }, picker, side));

  if (!active && job.marks_status === "loading") {
    pollTimer = setInterval(async () => {
      const p = await sb.from("jobs").select("marks_status").eq("id", id).maybeSingle();
      if (p.data && p.data.marks_status !== "loading") route();
    }, 5000);
  }
  if (active) {
    pollTimer = setInterval(async () => {
      try {
        const fresh = await sb.from("jobs").select("status,progress,message").eq("id", id).maybeSingle();
        if (fresh.error) throw fresh.error;
        if (!ACTIVE.includes(fresh.data.status)) { clearInterval(pollTimer); route(); return; }
        if (fresh.data.status !== job.status) { job = { ...job, ...fresh.data }; route(); return; }
        if (fresh.data.status === "running") paintProgress(fresh.data);
      } catch (e) { console.warn(e); }
    }, 5000);
  }
}

// The run saves how far it is (percent) and what it is doing (step). A run started before it did (Dec 22, 2026) saves
// neither: the bar then only shows that it is working, with the last step it finished.
function progressView(job) {
  const p = job.progress || {};
  const spent = `${money(p.dollars || 0)} so far`;
  if (p.percent != null) return { percent: p.percent, text: `${p.step} · ${spent}` };
  return { percent: null, text: `${(job.message || "Starting").replace(/\.$/, "")} · ${spent}` };
}

function paintProgress(job) {
  const box = document.querySelector(".progress"), m = document.getElementById("run-message");
  if (!box || !m) return;
  const v = progressView(job);
  box.classList.toggle("busy", v.percent == null);
  box.firstElementChild.style.width = v.percent == null ? "" : `${v.percent}%`;
  m.textContent = v.text;
  document.getElementById("run-percent").textContent = percentText(v);
}

const percentText = (v) => (v.percent == null ? "Working…" : `${v.percent}%`);

// Time since the run started, counting up each second until the page shows something else.
function elapsedClock(startedAt) {
  const el = h("span", { class: "small muted" });
  const start = Date.parse(startedAt);
  const paint = () => {
    const s = Math.max(0, Math.floor((Date.now() - start) / 1000)), two = (n) => String(n).padStart(2, "0");
    const hours = Math.floor(s / 3600), min = Math.floor(s / 60) % 60;
    el.textContent = `Running for ${hours ? `${hours}:${two(min)}` : min}:${two(s % 60)}`;
  };
  paint();
  const timer = setInterval(() => (el.isConnected ? paint() : clearInterval(timer)), 1000);
  return el;
}

function resultBlock(job, run) {
  if (job.status === "ready") return h("p", { class: "muted small" }, "Untick the sheets to skip, check the estimate, and press Run. The page can be closed while it runs.");
  if (job.status === "queued") return h("div", {}, h("div", { class: "notice" }, "Waiting for GitHub to start the run (usually under a minute). The page can be closed."), cancelRunBox(job));
  if (job.status === "running") {
    const v = progressView(job);
    return h("div", {},
      h("div", { class: "row", style: "justify-content:space-between;margin-top:14px" },
        h("b", { id: "run-percent" }, percentText(v)),
        run?.status === "running" ? elapsedClock(run.started_at) : null),
      h("div", { class: `progress${v.percent == null ? " busy" : ""}` }, h("div", { style: v.percent == null ? "" : `width:${v.percent}%` })),
      h("div", { id: "run-message", class: "small muted" }, v.text),
      cancelRunBox(job));
  }
  const parts = [];
  const st = runStats(job.message);
  if (st) {
    parts.push(h("div", { class: "stat-row" },
      statTile(`${st.read} / ${st.chosen}`, "Sheets read"), statTile(st.items, "Items marked"),
      statTile(st.notes, "Notes"), statTile(st.flags, "Flags", st.flags ? "warn" : ""),
      st.skipped ? statTile(st.skipped, "Skipped by you", "muted") : null));
    if (st.rest) parts.push(h("p", { class: "job-note" }, icon("bulb", 16), h("span", {}, st.rest)));
  } else if (job.message) {
    parts.push(h("p", { class: "job-note" }, h("span", {}, job.message)));
  }
  const panels = h("div", { class: "job-panels" });
  if (job.outputs && job.outputs.length) {
    const review = h("a", { class: "button primary", href: `#/job/${job.id}/review` }, icon("pencil", 17), "Review and edit marks");
    const btn = h("button", {}, icon("download", 17), "Save the run's marked PDF");
    btn.addEventListener("click", () => saveMarked(job, btn));
    const actions = h("div", { class: "job-actions" }, review, btn);
    if (job.edited_outputs?.length) {
      const ed = h("button", {}, icon("download", 17), "Save the last edited PDF");
      ed.addEventListener("click", () => saveMarked({ ...job, outputs: job.edited_outputs }, ed, "edited"));
      actions.append(ed);
    }
    parts.push(actions);
    if (job.marks_status === "loading") parts.push(h("div", { class: "notice" }, "Reading marks back for editing on GitHub (about a minute)…"));
    const left = h("div", { class: "job-panel" });
    if (job.edit_message && job.marks_status !== "loading") left.append(editPanel(job.edit_message));
    const saves = h("div");
    driveSaves({ sb, h, icon }, job.id, when).then((el) => el && saves.replaceChildren(el));
    left.append(saves);
    panels.append(left);
  }
  if (run) {
    const tokens = (run.input_tokens || 0) + (run.output_tokens || 0) + (run.cache_read_tokens || 0) + (run.cache_write_tokens || 0);
    panels.append(h("div", { class: "job-panel" },
      h("div", { class: "panel-label" }, "This run"),
      h("div", { class: "run-grid" },
        runFact("dollar", "Claude cost", money(run.dollars), `cap ${money(run.cap_dollars)}${run.stopped_at_cap ? ", reached" : ""}`),
        runFact("clock", "Time", run.seconds != null ? `${Math.round(run.seconds / 6) / 10} min` : "-", ""),
        runFact("cpu", "Tokens", tokens >= 1e6 ? `${(tokens / 1e6).toFixed(1)}M` : tokens.toLocaleString(), `${run.claude_calls} Claude calls`),
        runFact("calendar", "Run", when(run.started_at),
          job.estimate_dollars != null ? `estimate was up to ${money(job.estimate_dollars)}` : ""))));
  }
  if (panels.childElementCount) parts.push(panels);
  return h("div", {}, parts);
}

// The run's summary sentence as numbers, when it has the usual shape; anything after it stays as words.
function runStats(message) {
  const m = /^Read (\d+) of (\d+) chosen sheets: (\d+) items marked, (\d+) notes, (\d+) flags\.(?: (\d+) skipped by you\.)?\s*([\s\S]*)$/.exec(message || "");
  if (!m) return null;
  const n = (x) => Number(x || 0);
  return { read: n(m[1]), chosen: n(m[2]), items: n(m[3]), notes: n(m[4]), flags: n(m[5]), skipped: n(m[6]), rest: m[7].trim() };
}
function statTile(value, label, kind = "") {
  return h("div", { class: `stat ${kind}` }, h("div", { class: "stat-value" }, String(value)), h("div", { class: "stat-label" }, label));
}
function metaChip(name, text) {
  return text ? h("span", { class: "meta-chip" }, icon(name, 14), text) : null;
}
function runFact(name, label, value, sub) {
  return h("div", { class: "run-fact" }, h("div", { class: "run-fact-icon" }, icon(name, 16)),
    h("div", {}, h("div", { class: "run-fact-label" }, label), h("div", { class: "run-fact-value" }, value),
      sub ? h("div", { class: "run-fact-sub" }, sub) : null));
}
// "Edited in review: 649 items marked, 76 notes, 14 flags open; 46 marks changed from the run. Run: ..." as chips.
function editPanel(text) {
  const m = /^Edited in review: (\d+) items marked, (\d+) notes, (\d+) flags open; (\d+) marks changed from the run\./.exec(text);
  return h("div", { class: "edit-panel" }, h("div", { class: "panel-label" }, "Latest edit in review"),
    m ? h("div", { class: "edit-chips" },
      h("span", { class: "meta-chip" }, h("b", {}, m[1]), " items marked"),
      h("span", { class: "meta-chip" }, h("b", {}, m[4]), " changed from the run"),
      h("span", { class: `meta-chip${Number(m[3]) ? " warn" : ""}` }, h("b", {}, m[3]), " flags open"),
      h("span", { class: "meta-chip" }, h("b", {}, m[2]), " notes"))
      : h("p", { class: "small muted" }, text));
}

// Cancel run: asks once on the page (no pop-up), then the start-run function stops the GitHub job so spending stops.
function cancelRunBox(job) {
  const box = h("div", { class: "row", style: "margin-top:12px" });
  const ask = () => box.replaceChildren(
    h("span", { class: "small" }, job.status === "queued" ? "Cancel before it starts? Nothing has been spent."
      : "Stop the run now? What it has spent so far stays spent, and this run's marks aren't saved."),
    h("button", { class: "danger", onclick: go }, "Yes, cancel the run"),
    h("button", { onclick: idle }, "Keep running"));
  const idle = () => box.replaceChildren(h("button", { onclick: ask }, icon("x", 16), " Cancel run"));
  async function go(ev) {
    ev.target.disabled = true;
    try {
      const data = await invoke("start-run", { action: "cancel", job_id: job.id });
      toast(data.message || "Run cancelled.");
      route();
    } catch (e) { box.replaceChildren(h("div", { class: "error" }, e.message || String(e))); setTimeout(idle, 6000); }
  }
  idle();
  return box;
}

async function startRun(id, okOver, btn, msg) {
  btn.disabled = true;
  msg.replaceChildren(h("p", { class: "small muted" }, "Starting…"));
  try {
    const { data, error } = await sb.functions.invoke("start-run", { body: { job_id: id, ok_over_estimate: okOver } });
    if (error) {
      let text = error.message;
      try { text = (await error.context.json()).error || text; } catch {}
      throw new Error(text);
    }
    if (data.needs_ok) {
      const ok = h("button", { class: "primary" }, `OK, run for up to about ${money(data.estimate_dollars)}`);
      ok.addEventListener("click", () => startRun(id, true, ok, msg));
      msg.replaceChildren(h("div", { class: "notice" },
        `The estimate is ${data.estimate_low != null ? `${money(data.estimate_low)} to ` : ""}${money(data.estimate_dollars)}, and its high end is over ${money(data.ok_threshold)}. The run still stops at ${money(data.cap_dollars)}.`),
        ok, " ", h("button", { onclick: () => { msg.replaceChildren(); btn.disabled = false; } }, "Cancel"));
      return;
    }
    toast("Run started.");
    route();
  } catch (e) {
    msg.replaceChildren(h("div", { class: "error" }, e.message || String(e)));
    btn.disabled = false;
  }
}

// ---------- files ----------
async function fetchParts(paths) {
  const out = [];
  for (const p of paths) {
    const { data, error } = await sb.storage.from(BUCKET).download(p);
    if (error) throw error;
    out.push(new Uint8Array(await data.arrayBuffer()));
  }
  return out;
}

export async function joinPdfs(parts) {
  if (parts.length === 1) return parts[0];
  const { PDFDocument } = window.PDFLib;
  const whole = await PDFDocument.create();
  for (const b of parts) {
    const d = await PDFDocument.load(b, { updateMetadata: false });
    (await whole.copyPages(d, d.getPageIndices())).forEach((pg) => whole.addPage(pg));
  }
  return whole.save({ useObjectStreams: true });
}

// Today's date where the person is, as 2026-12-18, for the saved file's name (Lee).
function localDate(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function saveMarked(job, btn, word = "marked") {
  let changed = false;  // the page's Job field or list of saves is out of date
  // which pages, and to the job in Drive or as a download
  const ask = await askSave({ sb, h, toast }, job, () => { changed = true; }).catch((e) => fail("Save", e));
  if (!ask) return changed ? route() : undefined;
  const { choice, to } = ask;
  btn.disabled = true; const label = btn.textContent; btn.textContent = "Preparing…";
  try {
    const [parts, list] = await Promise.all([fetchParts(job.outputs), pageList(sb, BUCKET, job.id, word)]);
    const { bytes, whole } = await pickPages(parts, list, choice, joinPdfs);
    const name = `${job.plan_name.replace(/\.pdf$/i, "")} - ${word}${list ? CHOICE_WORD[choice] : ""} ${localDate()}.pdf`;
    if (to === "drive") { await saveToDrive({ sb, toast }, job, bytes, name); changed = true; }
    else savePdf(bytes, name);
    if (whole) toast("This PDF was made before page choices: it holds the ticked sheets. A new run or edit gives the choices.", 7000);
  } catch (e) { fail("Save failed", e); }
  btn.disabled = false; btn.textContent = label;
  if (changed && location.hash === `#/job/${job.id}`) route();
}
function savePdf(bytes, name) {
  const a = h("a", { href: URL.createObjectURL(new Blob([bytes], { type: "application/pdf" })), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

const thumbCache = new Map(); // "<job>:<page>" -> image, so ticking doesn't redraw
let thumbChain = Promise.resolve();
function queueThumb(job, pageNo, holder) {
  thumbChain = thumbChain.then(async () => {
    const key = `${job.id}:${pageNo}`;
    if (thumbCache.has(key)) { holder.replaceChildren(h("img", { src: thumbCache.get(key), alt: `Page ${pageNo}` })); return; }
    try {
      const doc = await planDoc(job);
      const page = await doc.getPage(pageNo);
      const vp0 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: 360 / Math.max(vp0.width, vp0.height) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
      await page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport: vp }).promise;
      page.cleanup();
      const url = canvas.toDataURL("image/jpeg", 0.8);
      thumbCache.set(`${job.id}:${pageNo}`, url);
      holder.replaceChildren(h("img", { src: url, alt: `Page ${pageNo}` }));
    } catch (e) { holder.replaceChildren(h("span", { class: "small muted" }, "No preview")); console.warn(e); }
  });
}

// The plan set as pdf.js sees it, downloaded once per job (or kept from the upload).
let planLoading = null;
async function planDoc(job) {
  if (openPdf.jobId === job.id) return openPdf.doc;
  if (!planLoading || planLoading.jobId !== job.id) {
    planLoading = { jobId: job.id, promise: (async () => {
      const parts = job.plan_parts.slice().sort((a, b) => a.first_page - b.first_page).map((p) => p.path);
      const doc = await pdfjs.getDocument({ data: await joinPdfs(await fetchParts(parts)) }).promise;
      openPdf = { jobId: job.id, doc };
      return doc;
    })() };
  }
  return planLoading.promise;
}

async function showPreview(job, pageNo, box, onOpen) {
  box.replaceChildren(h("p", { class: "muted small" }, `Loading page ${pageNo}…`));
  try {
    const doc = await planDoc(job);
    const page = await doc.getPage(pageNo);
    const vp0 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: 900 / Math.max(vp0.width, vp0.height) });
    const canvas = h("canvas", { width: Math.round(vp.width), height: Math.round(vp.height) });
    await page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport: vp }).promise;
    const open = onOpen ? () => onOpen(pageNo) : null;
    box.replaceChildren(
      h("div", { class: "row small muted", style: "justify-content:space-between;margin-bottom:6px" }, `Page ${pageNo}`,
        open ? h("button", { class: "btn-sm", onclick: open }, icon("search", 14), " Full screen") : null),
      open ? h("button", { class: "preview-open", title: "Open full screen to zoom", onclick: open }, canvas) : canvas);
  } catch (e) { box.replaceChildren(h("div", { class: "error" }, "Preview failed: " + (e.message || e))); }
}

// Full-screen sheet viewer: wheel / pinch / buttons zoom, drag pans, arrows flip sheets, Esc closes.
// `pick` ticks and unticks the sheet on show: { locked, chosen(page), set(page, value) }.
function openSheetViewer(job, pages, startPage, onPage, pick) {
  document.querySelector(".sv")?.remove();
  let idx = Math.max(0, pages.indexOf(startPage));
  let zoom = 1, fitW = 0, natW = 0, natH = 0, token = 0;
  const canvas = h("canvas");
  const stage = h("div", { class: "sv-stage" }, canvas);
  const label = h("span", { class: "sv-label" });
  const pct = h("span", { class: "sv-pct" });
  const btn = (name, title, fn) => h("button", { class: "icon-btn", title, "aria-label": title, onclick: fn }, icon(name, 18));
  const prevB = btn("prev", "Previous sheet (←)", () => go(-1));
  const nextB = btn("next", "Next sheet (→)", () => go(1));
  const tick = h("input", { type: "checkbox", onchange: async () => {
    tick.disabled = true; // one save at a time, so quick taps can't land out of order
    await pick.set(pages[idx], tick.checked);
    paintTick(); // the sheet on show may have changed, or the save may have failed
  } });
  const tickBox = h("label", { class: "sv-tick" }, tick, "Read this sheet");
  function paintTick() {
    tick.checked = pick.chosen(pages[idx]); tick.disabled = pick.locked;
    tickBox.classList.toggle("off", !tick.checked);
  }
  const bar = h("div", { class: "sv-bar" },
    h("div", { class: "row" }, prevB, label, nextB), tickBox,
    h("div", { class: "row" }, h("button", { class: "icon-btn", title: "Zoom out", "aria-label": "Zoom out",
      onclick: () => setZoom(zoom / 1.25) }, h("span", { style: "font-size:22px;line-height:1" }, "−")), pct, btn("plus", "Zoom in", () => setZoom(zoom * 1.25)),
      btn("fit", "Fit (0)", () => setZoom(1)), btn("x", "Close (Esc)", close)));
  const root = h("div", { class: "sv", role: "dialog", "aria-label": "Sheet viewer" }, bar, stage);
  document.body.append(root);

  function fit() {
    if (!natW) return;
    const sw = stage.clientWidth - 24, sh = stage.clientHeight - 24;
    fitW = Math.min(sw, sh * natW / natH);
  }
  function setZoom(z, cx, cy) {
    if (!natW) return;
    z = Math.min(6, Math.max(1, z));
    const r = stage.getBoundingClientRect();
    cx = cx ?? r.width / 2; cy = cy ?? r.height / 2;
    const fx = (stage.scrollLeft + cx - canvas.offsetLeft) / canvas.offsetWidth;
    const fy = (stage.scrollTop + cy - canvas.offsetTop) / canvas.offsetHeight;
    zoom = z;
    canvas.style.width = `${fitW * zoom}px`;
    stage.classList.toggle("zoomed", zoom > 1);
    stage.scrollLeft = canvas.offsetLeft + fx * canvas.offsetWidth - cx;
    stage.scrollTop = canvas.offsetTop + fy * canvas.offsetHeight - cy;
    pct.textContent = `${Math.round(zoom * 100)}%`;
  }
  async function show() {
    const pageNo = pages[idx], my = ++token;
    label.textContent = `Page ${pageNo} · ${idx + 1} of ${pages.length}`;
    prevB.disabled = idx === 0; nextB.disabled = idx === pages.length - 1;
    paintTick();
    onPage?.(pageNo);
    try {
      const doc = await planDoc(job);
      const page = await doc.getPage(pageNo);
      if (my !== token) return;
      const vp0 = page.getViewport({ scale: 1 });
      // Sharp enough to read small text at high zoom; capped so phones/tablets don't run out of canvas memory.
      const vp = page.getViewport({ scale: Math.min(4096 / Math.max(vp0.width, vp0.height), 4) });
      const c = h("canvas", { width: Math.round(vp.width), height: Math.round(vp.height) });
      await page.render({ canvas: c, canvasContext: c.getContext("2d"), viewport: vp }).promise;
      if (my !== token) return;
      canvas.width = c.width; canvas.height = c.height; canvas.getContext("2d").drawImage(c, 0, 0);
      natW = c.width; natH = c.height; fit(); setZoom(1);
    } catch (e) { toast("Couldn't show page: " + (e.message || e)); }
  }
  function go(d) { const n = idx + d; if (n < 0 || n >= pages.length) return; idx = n; show(); }
  function close() {
    root.remove(); document.removeEventListener("keydown", onKey);
    removeEventListener("resize", onResize); removeEventListener("hashchange", close);
  }
  function onKey(e) {
    if (e.key === "Escape") close();
    else if (e.key === "ArrowLeft") go(-1);
    else if (e.key === "ArrowRight") go(1);
    else if (e.key === "+" || e.key === "=") setZoom(zoom * 1.25);
    else if (e.key === "-") setZoom(zoom / 1.25);
    else if (e.key === "0") setZoom(1);
    else return;
    e.preventDefault();
  }
  function onResize() { const z = zoom; fit(); setZoom(z); }
  document.addEventListener("keydown", onKey);
  addEventListener("resize", onResize);
  addEventListener("hashchange", close); // leaving the job page closes it
  stage.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    setZoom(zoom * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0025)), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  // Drag to pan (mouse) and pinch to zoom (touch).
  const pts = new Map(); let pinch = null, drag = null, moved = false;
  stage.addEventListener("pointerdown", (e) => {
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); moved = false;
    if (pts.size === 1) drag = { x: e.clientX, y: e.clientY, sl: stage.scrollLeft, st: stage.scrollTop };
    if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z: zoom }; drag = null; }
    stage.setPointerCapture(e.pointerId);
  });
  stage.addEventListener("pointermove", (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pts.size === 2) {
      const [a, b] = [...pts.values()], r = stage.getBoundingClientRect();
      setZoom(pinch.z * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
    } else if (drag) {
      if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 4) moved = true;
      stage.scrollLeft = drag.sl - (e.clientX - drag.x); stage.scrollTop = drag.st - (e.clientY - drag.y);
    }
  });
  const up = (e) => { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; if (!pts.size) drag = null; };
  stage.addEventListener("pointerup", up); stage.addEventListener("pointercancel", up);
  // A click (not a drag) on the empty area around the sheet closes it; double-click toggles zoom.
  stage.addEventListener("click", (e) => { if (!moved && e.target === stage) close(); });
  canvas.addEventListener("dblclick", (e) => {
    const r = stage.getBoundingClientRect();
    setZoom(zoom > 1 ? 1 : 3, e.clientX - r.left, e.clientY - r.top);
  });
  show();
}

route();
