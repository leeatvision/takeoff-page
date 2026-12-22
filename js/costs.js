// Costs: what Claude has cost the app, by date, by task, by builder, and by date and task together.
// Reads only records the app already keeps behind sign-in: takeoff runs (one record per run, and since 2026-12-20 its
// cost per step) and the learning's own Claude calls (rule suggestions after a review, the rule chat).
// Nothing here is stored in this repo; job and builder names come from Supabase when a listed person is signed in.

const TASKS = ["Takeoff runs", "Rule suggestions", "Rule chat"];
const KIND_TASK = { suggest: "Rule suggestions", chat: "Rule chat" };
// a run's steps (app/takeoff.py in the engine), in the order a run does them
const STEPS = [
  ["spot", "Describing past corrections"],
  ["overview", "Sheet overviews"],
  ["legend", "Legends"],
  ["plan", "Planning close-ups"],
  ["tile", "Close-ups (counting marks)"],
  ["equipment_match", "Equipment check"],
  ["equipment", "Equipment check"],
  ["place_match", "Checking architectural sheets"],
  ["place", "Checking architectural sheets"],
  ["ceilings", "Ceiling heights and slopes"],
  ["switches", "Switch close-ups"],
  ["second_look", "Second look (self-check)"],
  ["verify", "Close-up check"],
  ["missing", "Missing-item check"],
  ["notes", "Notes"],
];
const SHORT_TASK = { "Takeoff runs": "Runs", "Rule suggestions": "Suggestions", "Rule chat": "Chat" };
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const STEP_NAME = Object.fromEntries(STEPS);
const STEP_ORDER = [...new Set(STEPS.map((s) => s[1]))];
const WHOLE_RUN = "Whole runs (before Dec 20)";

// page types as the overview reads them (KINDS in the engine's app/reading.py)
const KIND_NAME = {
  "electrical plan": "Electrical plans", "lighting plan or reflected ceiling plan": "Lighting / RCP plans",
  "power plan": "Power plans", "floor plan": "Floor plans", "site or landscape plan": "Site plans",
  "notes or cover": "Notes and cover sheets", "elevations, sections or details": "Elevations, sections, details",
  "structural": "Structural", "mechanical or plumbing": "Mechanical / plumbing", "other": "Other",
};
const ELEC_NAMES = new Set(["Electrical plans", "Lighting / RCP plans", "Power plans"]);
const PAGE_GROUPS = [[true, "Electrical / RCP pages"], [false, "Other pages"]];

const NO_TAKEOFF = "Rule chat (no takeoff)";

const PERIODS = [
  ["month", "This month"], ["30", "Last 30 days"], ["90", "Last 90 days"], ["year", "This year"], ["all", "All time"],
];
const GROUPS = [["day", "Day"], ["week", "Week"], ["month", "Month"]];

export async function showCosts(ctx) {
  const { sb, h, fail, main } = ctx;
  main.classList.remove("wide");
  const money = (d) => "$" + Number(d || 0).toFixed(2);
  const mins = (s) => (s >= 90 ? `${Math.round(s / 60)} min` : `${Math.round(s || 0)} s`);

  const state = { period: "30", group: "day", builder: "" };
  let entries = [];   // one per task (or run step): { at, task, step, builder, job, run, dollars, calls }
  let driveJobs = new Map();
  let runs = [];      // one per run: { at, builder, dollars, seconds, pagesRead, pageCosts }

  const controls = h("div", { class: "row cost-controls" });
  const totals = h("div", { class: "cost-totals" });
  const byDate = h("div");
  const byTask = h("div");
  const byBuilder = h("div");
  const byJob = h("div");
  const byPage = h("div");
  const byDateTask = h("div");
  main.replaceChildren(
    h("div", { class: "card" }, h("h1", {}, "Costs"),
      h("p", { class: "small muted" }, "What Claude has cost the app: every takeoff run, and the rule suggestions and rule chat. Pick a period and, if you like, one builder; every table below follows."),
      controls, totals),
    h("div", { class: "card" }, byDate),
    h("div", { class: "card" }, byTask),
    h("div", { class: "card" }, byPage),
    h("div", { class: "card" }, byBuilder),
    h("div", { class: "card" }, byJob),
    h("div", { class: "card" }, byDateTask));

  const select = (options, value, onchange, label) =>
    h("label", { class: "cost-pick" }, label,
      h("select", { onchange: (e) => onchange(e.target.value) },
        options.map(([v, t]) => h("option", { value: v, selected: v === value }, t))));

  async function load() {
    const [r, c, j, d] = await Promise.all([
      sb.from("runs").select("id,job_id,started_at,status,seconds,dollars,claude_calls,steps,pages,page_costs").order("started_at"),
      sb.from("learning_calls").select("kind,job_id,made_at,dollars,seconds"),
      sb.from("jobs").select("id,builder,plan_name,drive_job_id"),
      sb.from("drive_jobs").select("id,name,builder"),
    ]);
    for (const x of [r, c, j, d]) if (x.error) throw x.error;
    const jobs = new Map(j.data.map((x) => [x.id, x]));   // takeoffs (one per upload)
    driveJobs = new Map(d.data.map((x) => [x.id, x]));    // jobs: the builder's job folders in Drive
    const builderOf = (id) => (id && jobs.get(id)?.builder) || NO_TAKEOFF;
    const jobOf = (id) => (id && (jobs.get(id)?.plan_name || "").replace(/\.pdf$/i, "")) || "";
    const driveJobOf = (id) => (id && jobs.get(id)?.drive_job_id) || null;
    entries = []; runs = [];
    for (const run of r.data) {
      const base = { at: new Date(run.started_at), task: "Takeoff runs", builder: builderOf(run.job_id),
        job: jobOf(run.job_id), run: run.id, takeoff: run.job_id, driveJob: driveJobOf(run.job_id) };
      runs.push({ at: base.at, builder: base.builder, dollars: Number(run.dollars || 0), seconds: Number(run.seconds || 0),
        pagesRead: Number(run.pages?.read || 0), pageCosts: run.page_costs && Object.keys(run.page_costs).length ? run.page_costs : null });
      const steps = run.steps && Object.keys(run.steps).length ? run.steps : null;
      if (!steps) { entries.push({ ...base, step: WHOLE_RUN, dollars: Number(run.dollars || 0), calls: run.claude_calls || 0 }); continue; }
      for (const [k, s] of Object.entries(steps))
        entries.push({ ...base, step: STEP_NAME[k] || k, dollars: Number(s.dollars || 0), calls: s.calls || 0 });
    }
    for (const x of c.data)
      entries.push({ at: new Date(x.made_at), task: KIND_TASK[x.kind] || x.kind, step: "", builder: builderOf(x.job_id),
        job: jobOf(x.job_id), run: null, takeoff: x.job_id || null, driveJob: driveJobOf(x.job_id),
        dollars: Number(x.dollars || 0), calls: 1 });
    paint();
  }

  // ---------- filters ----------
  function since() {
    const now = new Date();
    if (state.period === "month") return new Date(now.getFullYear(), now.getMonth(), 1);
    if (state.period === "year") return new Date(now.getFullYear(), 0, 1);
    if (state.period === "all") return new Date(0);
    const d = new Date(now); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - Number(state.period) + 1); return d;
  }
  const keep = (x) => x.at >= since() && (!state.builder || x.builder === state.builder);

  // date buckets in the viewer's own time zone; weeks start Monday
  function bucket(at) {
    const d = new Date(at.getFullYear(), at.getMonth(), at.getDate());
    if (state.group === "month") d.setDate(1);
    if (state.group === "week") d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d.getTime();
  }
  function shortName(t) {  // for the wide table on a phone
    const d = new Date(t);
    if (state.group === "month") return d.toLocaleDateString([], { month: "short", year: "numeric" });
    const s = d.toLocaleDateString([], { month: "short", day: "numeric" });
    return state.group === "week" ? `Wk of ${s}` : s;
  }
  function bucketName(t) {
    const d = new Date(t);
    if (state.group === "month") return d.toLocaleDateString([], { month: "long", year: "numeric" });
    const s = d.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
    return state.group === "week" ? `Week of ${s}` : d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: "numeric" });
  }

  const sum = (xs) => xs.reduce((s, x) => s + x.dollars, 0);
  const groupBy = (xs, key) => {
    const m = new Map();
    for (const x of xs) { const k = key(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
    return m;
  };
  const bar = (part, whole) => h("div", { class: "cost-bar", "aria-hidden": "true" },
    h("div", { style: `width:${whole > 0 ? Math.max(1, Math.round(100 * part / whole)) : 0}%` }));
  const empty = () => h("p", { class: "muted small" }, "Nothing in this period.");
  const money0 = (d) => (d ? money(d) : "–");

  function paint() {
    const builders = [...new Set([...entries.map((x) => x.builder)])].sort();
    controls.replaceChildren(
      select(PERIODS, state.period, (v) => { state.period = v; paint(); }, "Period"),
      select(GROUPS, state.group, (v) => { state.group = v; paint(); }, "Dates by"),
      select([["", "All builders"], ...builders.map((b) => [b, b])], state.builder,
        (v) => { state.builder = v; paint(); }, "Builder"),
      h("button", { class: "cost-csv", onclick: downloadCsv }, "Download CSV"));

    const xs = entries.filter(keep);
    const rs = runs.filter(keep);
    const total = sum(xs);
    const runTotal = rs.reduce((s, x) => s + x.dollars, 0);
    const runSecs = rs.reduce((s, x) => s + x.seconds, 0);
    const withPages = rs.filter((x) => x.pagesRead > 0);
    const pagesRead = withPages.reduce((s, x) => s + x.pagesRead, 0);
    totals.replaceChildren(
      tile("Total", money(total)),
      tile("Takeoff runs", String(rs.length)),
      tile("Average run", rs.length ? money(runTotal / rs.length) : "–"),
      tile("Average run time", rs.length ? mins(runSecs / rs.length) : "–"),
      tile("Cost per page read", pagesRead ? money(withPages.reduce((s, x) => s + x.dollars, 0) / pagesRead) : "–"),
      tile("Run time per page read", pagesRead ? mins(withPages.reduce((s, x) => s + x.seconds, 0) / pagesRead) : "–"));
    paintPages(rs);

    // by date
    const dates = [...groupBy(xs, (x) => bucket(x.at))].sort((a, b) => b[0] - a[0]);
    const maxDate = Math.max(0, ...dates.map(([, v]) => sum(v)));
    byDate.replaceChildren(h("h2", {}, "By date"), dates.length ? h("table", { class: "cost-table" },
      h("thead", {}, h("tr", {}, h("th", {}, "Date"), h("th", { class: "num" }, "Cost"), h("th", { class: "num" }, "Runs"), h("th", { class: "wide-only" }, ""))),
      h("tbody", {}, dates.map(([t, v]) => h("tr", {},
        h("td", {}, bucketName(t)), h("td", { class: "num" }, money(sum(v))),
        h("td", { class: "num" }, String(new Set(v.filter((x) => x.run).map((x) => x.run)).size)),
        h("td", { class: "wide-only bar-cell" }, bar(sum(v), maxDate)))))) : empty());

    // by task, a run split into its steps
    const tasks = groupBy(xs, (x) => x.task);
    const rows = [];
    for (const task of TASKS) {
      const v = tasks.get(task) || [];
      const count = task === "Takeoff runs" ? new Set(v.map((x) => x.run)).size : v.length;
      rows.push(h("tr", { class: "cost-task" }, h("td", {}, task), h("td", { class: "num" }, money(sum(v))),
        h("td", { class: "num" }, String(count)), h("td", { class: "num" }, count ? money(sum(v) / count) : "–"),
        h("td", { class: "wide-only bar-cell" }, bar(sum(v), total))));
      if (task !== "Takeoff runs" || !v.length) continue;
      const steps = [...groupBy(v, (x) => x.step)].sort((a, b) => order(a[0]) - order(b[0]));
      for (const [step, w] of steps)
        rows.push(h("tr", { class: "cost-step" }, h("td", {}, step), h("td", { class: "num" }, money(sum(w))),
          h("td", { class: "num muted" }, plural(w.reduce((s, x) => s + x.calls, 0), "call")), h("td", {}, ""),
          h("td", { class: "wide-only bar-cell" }, bar(sum(w), total))));
    }
    byTask.replaceChildren(h("h2", {}, "By task"),
      h("p", { class: "small muted" }, "Takeoff runs are split into their steps. Runs before Dec 20, 2026 weren't recorded step by step."),
      h("table", { class: "cost-table" },
        h("thead", {}, h("tr", {}, h("th", {}, "Task"), h("th", { class: "num" }, "Cost"), h("th", { class: "num" }, "Count"),
          h("th", { class: "num" }, "Average"), h("th", { class: "wide-only" }, ""))),
        h("tbody", {}, rows)));

    // by builder
    const bs = [...groupBy(xs, (x) => x.builder)].sort((a, b) => sum(b[1]) - sum(a[1]));
    const runsBy = groupBy(rs, (x) => x.builder);
    byBuilder.replaceChildren(h("h2", {}, "By builder"),
      bs.length ? h("table", { class: "cost-table" },
        h("thead", {}, h("tr", {}, h("th", {}, "Builder"), h("th", { class: "num" }, "Cost"), h("th", { class: "num" }, "Runs"),
          h("th", { class: "num" }, "Average run"), h("th", { class: "num wide-only" }, "Takeoffs"))),
        h("tbody", {}, bs.map(([b, v]) => {
          const br = runsBy.get(b) || [];
          const runDollars = br.reduce((s, x) => s + x.dollars, 0);
          return h("tr", {}, h("td", {}, b), h("td", { class: "num" }, money(sum(v))), h("td", { class: "num" }, String(br.length)),
            h("td", { class: "num" }, br.length ? money(runDollars / br.length) : "–"),
            h("td", { class: "num wide-only" }, String(new Set(v.map((x) => x.job).filter(Boolean)).size)));
        }))) : empty(),
      h("p", { class: "small muted" }, "The rule chat on the Learning page isn't about one takeoff, so it has its own line."));
    paintJobs(xs);

    // date and task together
    byDateTask.replaceChildren(h("h2", {}, "By date and task"),
      dates.length ? h("div", {}, h("table", { class: "cost-table" },
        h("thead", {}, h("tr", {}, h("th", {}, "Date"), TASKS.map((t) => h("th", { class: "num" }, SHORT_TASK[t])), h("th", { class: "num" }, "Total"))),
        h("tbody", {}, dates.map(([t, v]) => {
          const byT = groupBy(v, (x) => x.task);
          return h("tr", {}, h("td", { class: "nowrap", title: bucketName(t) }, shortName(t)), TASKS.map((k) => h("td", { class: "num" }, money0(sum(byT.get(k) || [])))),
            h("td", { class: "num" }, h("b", {}, money(sum(v)))));
        })),
        h("tfoot", {}, h("tr", {}, h("td", {}, "Total"),
          TASKS.map((k) => h("td", { class: "num" }, money0(sum(tasks.get(k) || [])))), h("td", { class: "num" }, h("b", {}, money(total))))))) : empty());
  }
  // cost and Claude time per page, electrical/RCP pages against the rest (runs from Dec 22, 2026 on)
  function paintPages(rs) {
    const split = rs.filter((x) => x.pageCosts);
    const head = [h("h2", {}, "By page type"),
      h("p", { class: "small muted" }, `Electrical and RCP pages against the rest. Only runs from Dec 22, 2026 on record this: ${split.length} of ${plural(rs.length, "run")} in this period.`)];
    if (!split.length) return byPage.replaceChildren(...head, empty());
    const pages = [], shared = { dollars: 0, seconds: 0 };
    for (const r of split)
      for (const [k, p] of Object.entries(r.pageCosts)) {
        if (k === "set") { shared.dollars += Number(p.dollars || 0); shared.seconds += Number(p.seconds || 0); continue; }
        pages.push({ electrical: !!p.electrical, kind: KIND_NAME[p.kind] || p.kind || "Not read", counted: !!p.counted,
          dollars: Number(p.dollars || 0), seconds: Number(p.seconds || 0) });
      }
    const all = pages.reduce((s, x) => s + x.dollars, 0) + shared.dollars;
    const row = (cls, name, xs) => {
      const d = xs.reduce((s, x) => s + x.dollars, 0), t = xs.reduce((s, x) => s + x.seconds, 0);
      return h("tr", { class: cls }, h("td", {}, name), h("td", { class: "num" }, String(xs.length)), h("td", { class: "num" }, money(d)),
        h("td", { class: "num" }, xs.length ? money(d / xs.length) : "–"), h("td", { class: "num" }, xs.length ? mins(t / xs.length) : "–"),
        h("td", { class: "wide-only bar-cell" }, bar(d, all)));
    };
    const rows = [];
    for (const [elec, name] of PAGE_GROUPS) {
      const g = pages.filter((x) => x.electrical === elec);
      if (!g.length) continue;
      rows.push(row("cost-task", name, g));
      const kinds = [...groupBy(g, (x) => x.kind + (elec && !ELEC_NAMES.has(x.kind) ? " (electrical drawn)" : ""))]
        .sort((a, b) => b[1].reduce((s, x) => s + x.dollars, 0) - a[1].reduce((s, x) => s + x.dollars, 0));
      for (const [k, xs] of kinds) rows.push(row("cost-step", k, xs));
    }
    rows.push(h("tr", { class: "cost-task" }, h("td", {}, "Whole set"), h("td", { class: "num" }, "–"), h("td", { class: "num" }, money(shared.dollars)),
      h("td", { class: "num" }, pages.length ? money(shared.dollars / pages.length) : "–"), h("td", { class: "num" }, pages.length ? mins(shared.seconds / pages.length) : "–"),
      h("td", { class: "wide-only bar-cell" }, bar(shared.dollars, all))));
    byPage.replaceChildren(...head,
      h("table", { class: "cost-table" },
        h("thead", {}, h("tr", {}, h("th", {}, "Pages"), h("th", { class: "num" }, "Read"), h("th", { class: "num" }, "Cost"),
          h("th", { class: "num" }, "Per page"), h("th", { class: "num" }, "Claude time / page"), h("th", { class: "wide-only" }, ""))),
        h("tbody", {}, rows)),
      h("p", { class: "small muted" }, "A page's figures are Claude's calls about that page: its overview, legend, close-ups and the checks of its marks, including checks that also look at an architectural sheet to place a mark. Calls about the whole set (planning the close-ups, matching labels across sheets, the missing-item check, describing past corrections) are under Whole set; its per-page figures spread it over every page read."),
      h("p", { class: "small muted" }, "Claude time adds up each call's own time. A run makes several calls at once, so this is more than the clock time shown above (run time per page read)."));
  }
  // by job (the builder's job folder in Drive); a job can hold several takeoffs. Takeoffs with no job picked, and the
  // rule chat, get lines of their own, so the table adds up to the total.
  function paintJobs(xs) {
    const total = sum(xs);
    const cell = (v) => h("td", { class: "num" }, v);
    const line = (cls, name, sub, v) => {
      const runIds = new Set(v.filter((x) => x.run).map((x) => x.run));
      const takeoffs = new Set(v.map((x) => x.takeoff).filter(Boolean));
      const runDollars = v.filter((x) => x.run).reduce((s, x) => s + x.dollars, 0);
      return h("tr", { class: cls }, h("td", {}, name, sub ? h("div", { class: "small muted" }, sub) : null),
        cell(money(sum(v))), cell(String(takeoffs.size || "–")), cell(String(runIds.size || "–")),
        cell(runIds.size ? money(runDollars / runIds.size) : "–"), h("td", { class: "wide-only bar-cell" }, bar(sum(v), total)));
    };
    const linked = [...groupBy(xs.filter((x) => x.driveJob), (x) => x.driveJob)].sort((a, b) => sum(b[1]) - sum(a[1]));
    const rows = linked.map(([id, v]) => {
      const dj = driveJobs.get(id);
      return line("", dj?.name || "A job no longer in Drive", state.builder ? "" : dj?.builder || v[0].builder, v);
    });
    const loose = xs.filter((x) => !x.driveJob && x.takeoff);
    if (loose.length) {
      rows.push(line("cost-task", "No job picked", "", loose));
      for (const [, v] of [...groupBy(loose, (x) => x.takeoff)].sort((a, b) => sum(b[1]) - sum(a[1])))
        rows.push(line("cost-step", v[0].job || "A takeoff", state.builder ? "" : v[0].builder, v));
    }
    const chat = xs.filter((x) => !x.takeoff);
    if (chat.length) rows.push(line("cost-task", NO_TAKEOFF, "", chat));
    byJob.replaceChildren(h("h2", {}, "By job"),
      h("p", { class: "small muted" }, "A job is the builder's job folder in Drive; it can hold several takeoffs, test copies included. Takeoffs uploaded before jobs came from Drive, or left without one, are under No job picked."),
      xs.length ? h("table", { class: "cost-table" },
        h("thead", {}, h("tr", {}, h("th", {}, "Job"), h("th", { class: "num" }, "Cost"), h("th", { class: "num" }, "Takeoffs"),
          h("th", { class: "num" }, "Runs"), h("th", { class: "num" }, "Average run"), h("th", { class: "wide-only" }, ""))),
        h("tbody", {}, rows),
        h("tfoot", {}, h("tr", {}, h("td", {}, "Total"), cell(money(total)), h("td", {}), h("td", {}), h("td", {}), h("td", { class: "wide-only" })))) : empty());
  }
  const order = (step) => { const i = STEP_ORDER.indexOf(step); return i < 0 ? 99 : i; };
  const tile = (label, value) => h("div", { class: "cost-tile" }, h("div", { class: "small muted" }, label), h("div", { class: "cost-value" }, value));

  function downloadCsv() {
    const q = (s) => `"${String(s ?? "").replace(/"/g, '""')}"`;
    const lines = [["date", "time", "task", "step", "builder", "job", "takeoff", "run", "dollars", "claude calls"].join(",")];
    for (const x of entries.filter(keep).sort((a, b) => a.at - b.at)) {
      const d = x.at;
      const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      lines.push([date, q(d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })), q(x.task), q(x.step), q(x.builder),
        q(driveJobs.get(x.driveJob)?.name || ""), q(x.job), x.run ?? "", x.dollars.toFixed(4), x.calls].join(","));
    }
    const a = h("a", { href: URL.createObjectURL(new Blob([lines.join("\n") + "\n"], { type: "text/csv" })),
      download: `takeoff costs ${new Date().toISOString().slice(0, 10)}.csv` });
    document.body.append(a); a.click(); a.remove();
  }

  await load().catch((e) => fail("Costs", e));
}
