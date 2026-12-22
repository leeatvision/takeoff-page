// The Takeoffs list on the home page: search, filters and sorting (Lee, 2026-12-22). Every takeoff's record is
// loaded once behind sign-in and narrowed here, so typing answers at once. Nothing is kept in this repo.
import { icon } from "./icons.js?v=20261222234708";

const PAGE = 50;            // rows shown before "Show more"
const LIMIT = 1000;         // the database's own limit for one request
const NONE = "__none";      // the "no job picked" choice

const STATUSES = [
  ["new", "New", ["ready"]],
  ["running", "Running", ["queued", "running"]],
  ["finished", "Finished", ["finished"]],
  ["problems", "Problems", ["finished with problems", "failed"]],
];
const DATES = [["", "Any date"], ["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"], ["year", "This year"]];
const COSTS = [["", "Any cost"], ["0-2", "Under $2"], ["2-5", "$2 to $5"], ["5-10", "$5 to $10"], ["10-", "$10 or more"]];
const REVIEWS = [["", "Reviewed or not"], ["yes", "Reviewed"], ["no", "Not reviewed yet"]];
const TESTS = [["", "Real and test"], ["real", "Real takeoffs only"], ["test", "Test copies only"]];
const SORTS = [["newest", "Newest first"], ["oldest", "Oldest first"], ["run", "Last run first"], ["cost", "Highest cost first"],
  ["builder", "Builder, A to Z"], ["name", "Plan set, A to Z"]];
const BLANK = { text: "", status: [], builder: "", job: "", date: "", cost: "", review: "", by: "", test: "" };
const MORE = ["date", "cost", "review", "by", "test"];   // the ones behind "More filters"

// Kept while the page stays open, so Back from a takeoff returns to the same narrowed list.
let picked = { ...BLANK }, sort = "newest", moreOpen = false;

const day = (d) => d.toLocaleDateString([], { dateStyle: "medium" });
const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
const plain = (s) => String(s || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** One record per takeoff, newest first, with its last run's cost and whether that run was reviewed. */
export async function loadTakeoffs(sb) {
  const [jobs, driveJobs, runs, reviews] = await Promise.all([
    sb.from("jobs").select("id,created_at,created_by,builder,plan_name,pages,status,drive_job_id").order("created_at", { ascending: false }).limit(LIMIT),
    sb.from("drive_jobs").select("id,name").limit(LIMIT),
    sb.from("runs").select("job_id,started_at,status,dollars").order("started_at", { ascending: false }).limit(LIMIT),
    sb.from("reviews").select("job_id,done_at").order("done_at", { ascending: false }).limit(LIMIT),
  ]);
  if (jobs.error) throw jobs.error;
  // The list still works without the rest: those details are left out.
  for (const x of [driveJobs, runs, reviews]) if (x.error) console.warn("Takeoffs list", x.error);
  const names = new Map((driveJobs.data || []).map((d) => [d.id, d.name]));
  const latest = (rows) => { const m = new Map(); for (const r of rows || []) if (!m.has(r.job_id)) m.set(r.job_id, r); return m; };
  const lastRun = latest(runs.data), lastReview = latest(reviews.data);
  return jobs.data.map((j) => {
    const run = lastRun.get(j.id), review = lastReview.get(j.id);
    const t = {
      id: j.id, at: new Date(j.created_at), by: j.created_by || "", builder: j.builder || "", pages: j.pages, status: j.status,
      name: (j.plan_name || "Plan set").replace(/\.pdf$/i, ""), jobId: j.drive_job_id || "", job: names.get(j.drive_job_id) || "",
      ranAt: run ? new Date(run.started_at) : null, dollars: run && run.status !== "running" ? Number(run.dollars || 0) : null,
      reviewed: !!review && (!run || new Date(review.done_at) >= new Date(run.started_at)),
    };
    t.test = /\b(test copy|learning test)\b/i.test(t.name);
    t.words = plain([t.name, t.builder, t.job, t.by, t.status].join(" "));
    return t;
  });
}

function sinceDate(period) {
  const d = new Date(); d.setHours(0, 0, 0, 0);
  if (period === "year") return new Date(d.getFullYear(), 0, 1);
  d.setDate(d.getDate() - Number(period) + 1);
  return d;
}

const statusKey = (t) => STATUSES.find(([, , of]) => of.includes(t.status))?.[0];

/** The takeoffs that fit the search and filters `f`. */
export function narrow(all, f) {
  const words = plain(f.text).split(/\s+/).filter(Boolean);
  const since = f.date ? sinceDate(f.date) : null;
  const [low, high] = f.cost ? f.cost.split("-").map((v) => (v === "" ? Infinity : Number(v))) : [];
  return all.filter((t) => words.every((w) => t.words.includes(w))
    && (!f.status.length || f.status.includes(statusKey(t)))
    && (!f.builder || t.builder === f.builder)
    && (!f.job || (f.job === NONE ? !t.jobId : t.jobId === f.job))
    && (!since || t.at >= since)
    && (!f.cost || (t.dollars != null && t.dollars >= low && t.dollars < high))
    && (!f.review || t.reviewed === (f.review === "yes"))
    && (!f.by || t.by === f.by)
    && (!f.test || t.test === (f.test === "test")));
}

export function sorted(rows, how) {
  const newest = (a, b) => b.at - a.at;
  const order = {
    newest, oldest: (a, b) => a.at - b.at, run: (a, b) => (b.ranAt || 0) - (a.ranAt || 0) || newest(a, b),
    cost: (a, b) => (b.dollars ?? -1) - (a.dollars ?? -1) || newest(a, b),
    builder: (a, b) => byName(a.builder, b.builder) || newest(a, b), name: (a, b) => byName(a.name, b.name) || newest(a, b),
  };
  return [...rows].sort(order[how] || newest);
}

/** The whole "Takeoffs" card. */
export function takeoffList({ h, statusPill, money }, all) {
  let shown = PAGE;
  const badge = h("span", { class: "count-badge" }, String(all.length));
  const card = h("div", { class: "card card-flush" },
    h("div", { class: "card-head pad" }, h("h2", {}, icon("file", 16), "All takeoffs"), badge));
  if (!all.length) { card.append(h("p", { class: "muted pad" }, "No takeoffs yet.")); return card; }

  // choices that no longer exist (a builder or job renamed since) would hide everything without saying why
  if (picked.builder && !all.some((t) => t.builder === picked.builder)) picked.builder = "";
  if (picked.job && picked.job !== NONE && !all.some((t) => t.jobId === picked.job)) picked.job = "";
  if (picked.by && !all.some((t) => t.by === picked.by)) picked.by = "";

  const set = (change) => { picked = { ...picked, ...change }; shown = PAGE; paint(); };
  const fill = (sel, options, value) => {
    sel.replaceChildren(...options.map(([v, t]) => h("option", { value: v }, t)));
    sel.value = value;
    sel.classList.toggle("on", !!value);
  };
  const field = (label, key) => {
    const sel = h("select", { onchange: () => set({ [key]: sel.value }) });
    return { sel, el: h("label", { class: "tl-field" }, label, sel) };
  };

  const text = h("input", { type: "search", placeholder: "Search plan set, builder or job", "aria-label": "Search takeoffs",
    autocomplete: "off", enterkeyhint: "search", oninput: () => set({ text: text.value }) });
  text.value = picked.text;
  const chips = STATUSES.map(([key, label]) => {
    const n = h("b", {});
    const el = h("button", { type: "button", class: "tag-chip", onclick: () =>
      set({ status: picked.status.includes(key) ? picked.status.filter((k) => k !== key) : [...picked.status, key] }) }, label, n);
    return { key, el, n };
  });
  const builder = field("Builder", "builder"), job = field("Job", "job");
  builder.sel.addEventListener("change", () => {   // a job belongs to one builder
    if (picked.job && picked.job !== NONE && !all.some((t) => t.jobId === picked.job && t.builder === picked.builder)) set({ job: "" });
  });
  const more = { date: field("Uploaded", "date"), cost: field("Last run's cost", "cost"), review: field("Review", "review"),
    by: field("Uploaded by", "by"), test: field("Test copies", "test") };
  const people = [...new Set(all.map((t) => t.by).filter(Boolean))].sort(byName);
  more.by.el.hidden = people.length < 2 && !picked.by;
  more.test.el.hidden = !all.some((t) => t.test);
  const moreBox = h("div", { class: "tl-fields", id: "tl-more" }, MORE.map((k) => more[k].el));
  const moreBtn = h("button", { type: "button", class: "btn-sm", "aria-controls": "tl-more",
    onclick: () => { moreOpen = !moreOpen; paint(); } });
  const clear = h("button", { type: "button", class: "btn-sm", onclick: () => { text.value = ""; set({ ...BLANK }); } },
    icon("x", 14), "Clear all");
  const sortSel = h("select", { "aria-label": "Sort", onchange: () => { sort = sortSel.value; shown = PAGE; paint(); } },
    SORTS.map(([v, t]) => h("option", { value: v }, t)));
  sortSel.value = sort;
  const found = h("span", { class: "tl-found", role: "status" });
  const rows = h("ul", { class: "job-list" });
  const foot = h("div", { class: "tl-foot" });

  function row(t) {
    const facts = [t.builder || "No builder", t.job, day(t.at), `${t.pages || "?"} sheets`,
      t.dollars != null && money(t.dollars), t.reviewed && "reviewed"].filter(Boolean);
    return h("li", {}, h("a", { href: `#/job/${t.id}` },
      h("span", { class: "job-icon" }, icon("file", 20)),
      h("span", { class: "job-main" }, h("span", { class: "job-name" }, t.name), h("span", { class: "job-meta" }, facts.join(" · "))),
      statusPill(t.status), icon("next", 18)));
  }

  function paint() {
    const f = picked;
    fill(builder.sel, [["", "All builders"], ...[...new Set(all.map((t) => t.builder).filter(Boolean))].sort(byName).map((b) => [b, b])], f.builder);
    const jobs = new Map(all.filter((t) => t.jobId && (!f.builder || t.builder === f.builder)).map((t) => [t.jobId, t.job || "Unnamed job"]));
    fill(job.sel, [["", "All jobs"], ...[...jobs].sort((a, b) => byName(a[1], b[1])), [NONE, "No job picked"]], f.job);
    fill(more.date.sel, DATES, f.date); fill(more.cost.sel, COSTS, f.cost); fill(more.review.sel, REVIEWS, f.review);
    fill(more.by.sel, [["", "Anyone"], ...people.map((p) => [p, p])], f.by); fill(more.test.sel, TESTS, f.test);

    // each status shows how many takeoffs it holds under the other filters
    const others = narrow(all, { ...f, status: [] });
    for (const c of chips) {
      const on = f.status.includes(c.key);
      c.el.classList.toggle("on", on); c.el.setAttribute("aria-pressed", String(on));
      c.n.textContent = others.filter((t) => statusKey(t) === c.key).length;
    }
    const hiddenOn = MORE.filter((k) => f[k]).length;
    moreBox.hidden = !moreOpen;
    moreBtn.setAttribute("aria-expanded", String(moreOpen));
    moreBtn.replaceChildren(moreOpen ? "Fewer filters" : `More filters${hiddenOn ? ` (${hiddenOn} on)` : ""}`);
    const narrowed = !!f.text.trim() || f.status.length > 0 || !!f.builder || !!f.job || hiddenOn > 0;
    clear.hidden = !narrowed;

    const hits = sorted(narrow(all, f), sort);
    found.textContent = narrowed ? `${hits.length} of ${all.length} takeoffs` : `${all.length} takeoff${all.length === 1 ? "" : "s"}`;
    rows.replaceChildren(...hits.slice(0, shown).map(row));
    foot.replaceChildren(...(!hits.length ? [h("p", { class: "muted" }, "No takeoffs match. Try fewer words, or clear the filters.")]
      : hits.length > shown ? [h("button", { type: "button", onclick: () => { shown += PAGE; paint(); } }, `Show ${Math.min(PAGE, hits.length - shown)} more`)] : []));
    foot.hidden = !foot.childElementCount;
  }
  paint();
  card.append(h("div", { class: "tl-tools" },
      h("div", { class: "tl-search" }, icon("search", 18), text),
      h("div", { class: "tl-chips", role: "group", "aria-label": "Status" }, chips.map((c) => c.el)),
      h("div", { class: "tl-fields" }, builder.el, job.el), moreBox,
      h("div", { class: "tl-line" }, found, clear, moreBtn, sortSel)),
    rows, foot);
  return card;
}
