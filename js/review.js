// Review and corrections (milestone 3, ADR 0051 in the engine repo). A person sees each sheet with its marks, clicks
// a mark to see what it is, adds, deletes, moves and changes marks (several at once with a box or shift-click), and
// the counts update as they go. Every change is saved straight away as a mark record (takeoff.marks) and a
// correction (takeoff.corrections) with a small picture of the spot, for the engine to learn from. Two people can
// work on one job: each one's changes appear on the other's screen. The edited PDF is drawn on GitHub from the
// saved marks by the same code as the run.
//
// Coordinates: a mark's x, y are points on the page as a person sees it (turned pages too), the same as pdf.js's
// viewport at scale 1.

import { icon } from "./icons.js?v=20261222235013";
import { ruleChat, suggestions } from "./teach.js?v=20261222235013";
import { pageList, pickPages, CHOICE_WORD, LAYOUT } from "./download.js?v=20261222235013";
import { askSave, saveToDrive } from "./save.js?v=20261222235013";
import { arrange } from "./spacing.js?v=20261222235013";

const SHAPES = (() => {
  const ngon = (n, start = -90) => Array.from({ length: n }, (_, i) => {
    const a = ((start + (360 * i) / n) * Math.PI) / 180; return [Math.cos(a), Math.sin(a)];
  });
  const star = ngon(10).map(([x, y], i) => (i % 2 ? [x * 0.45, y * 0.45] : [x, y]));
  return {
    diamond: ngon(4), triangle: ngon(3), "triangle down": ngon(3, 90), pentagon: ngon(5), hexagon: ngon(6, 0),
    octagon: ngon(8, 22.5), star,
    plus: [[-.35, -1], [.35, -1], [.35, -.35], [1, -.35], [1, .35], [.35, .35], [.35, 1], [-.35, 1], [-.35, .35],
      [-1, .35], [-1, -.35], [-.35, -.35]],
    exclamation: [[-.3, -1], [.3, -1], [.14, .35], [-.14, .35]],
    line: [[-1, 0], [1, 0]],
  };
})();
const NS = "http://www.w3.org/2000/svg";
const PICTURE_POINTS = 144; // a correction's picture: 2 inches of the sheet around the spot
const rgb = (c) => {
  const v = String(c || "0.5 0.5 0.5").split(/\s+/).map(Number);
  return `rgb(${v.map((x) => Math.round(255 * (x || 0))).join(",")})`;
};
const ink = (c) => { // a darker shade for codes, like the PDF's labels
  const v = String(c || "0.5 0.5 0.5").split(/\s+/).map(Number);
  return `rgb(${v.map((x) => Math.round(255 * (x || 0) * 0.75)).join(",")})`;
};
const svg = (tag, attrs = {}) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  return el;
};

// One tool's outline, centred on 0,0, as SVG (used on the sheet and in lists).
export function toolShape(tool, size = null) {
  const s = size ?? Number(tool?.size || 20);
  const half = s / 2; const r = half - 0.75;
  const colour = rgb(tool?.colour);
  const common = { stroke: colour, "stroke-width": 1.5, fill: tool?.fill === "tinted" ? colour : "none",
    "stroke-dasharray": tool?.line === "dashed" ? "3 2" : null };
  const shape = tool?.shape || "circle";
  let el;
  if (shape === "circle") el = svg("circle", { ...common, r });
  else if (shape === "square" || shape === "tag") el = svg("rect", { ...common, x: -r, y: -r, width: 2 * r, height: 2 * r });
  else {
    const pts = (SHAPES[shape] || SHAPES.diamond).map(([u, v]) => `${(u * r).toFixed(2)},${(v * r).toFixed(2)}`).join(" ");
    el = svg(shape === "line" ? "polyline" : "polygon", { ...common, points: pts });
  }
  if (tool?.fill !== "hatched" || shape === "line") return el;
  // Hatched (Lee, 2026-12-21): thin diagonal lines inside the outline, the same lines the PDF draws.
  const d = hatchSegments(shape).map(([[ax, ay], [bx, by]]) => `M${(ax * r).toFixed(2)} ${(ay * r).toFixed(2)}L${(bx * r).toFixed(2)} ${(by * r).toFixed(2)}`).join("");
  const g = svg("g", {});
  g.append(svg("path", { d, stroke: colour, "stroke-width": 0.75, fill: "none" }), el);
  return g;
}

// A shape's unit outline (y down, radius 1) and its hatch lines x - y = c cut to it: as the engine's tools.py does.
function unitOutline(shape) {
  if (shape === "circle") return Array.from({ length: 32 }, (_, i) => { const a = (-90 + 360 * i / 32) * Math.PI / 180; return [Math.cos(a), Math.sin(a)]; });
  if (shape === "square") return [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  return SHAPES[shape] || SHAPES.diamond;
}
export function hatchSegments(shape, step = 0.45) {
  const pts = unitOutline(shape), out = [], n = Math.floor(2 / step);
  for (let k = -n; k <= n; k++) {
    const c = k * step, hits = [];
    pts.forEach(([ax, ay], i) => {
      const [bx, by] = pts[(i + 1) % pts.length];
      const fa = ax - ay - c, fb = bx - by - c;
      if ((fa < 0) !== (fb < 0)) { const t = fa / (fa - fb); hits.push([ax + t * (bx - ax), ay + t * (by - ay)]); }
    });
    hits.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    for (let i = 0; i + 1 < hits.length; i += 2) out.push([hits[i], hits[i + 1]]);
  }
  return out;
}

export function toolIcon(tool, px = 18) {
  const el = svg("svg", { width: px, height: px, viewBox: "-11 -11 22 22", class: "icon" });
  el.append(toolShape(tool, 20));
  return el;
}

// The types of mark in the tool list's order, as the engine's legends have them (app/tools.py, order).
const FAMILIES = ["Light", "Receptacle", "Switch", "Detector", "Fan", "Equipment", "Panel", "Low voltage"];

// ---------- the review page ----------
export async function showReview(ctx, jobId, startPage) {
  const { sb, h, toast, fail, main, planDoc, joinPdfs, fetchParts, localDate, invoke, savePdf } = ctx;
  const me = (await sb.auth.getSession()).data.session.user.email;
  const [j, s, t] = await Promise.all([
    sb.from("jobs").select("*").eq("id", jobId).maybeSingle(),
    sb.from("sheets").select("page,sheet_number,sheet_name,guess_number,status").eq("job_id", jobId).order("page"),
    sb.from("tools").select("*").order("added_at").order("subject"), // removed ones too: old marks keep their look
  ]);
  if (j.error || s.error || t.error) throw j.error || s.error || t.error;
  let job = j.data;
  if (!job) { main.replaceChildren(h("div", { class: "card" }, "No such job.")); return; }
  // Condition tags a person can put on marks (Lee, 2026-12-22): settings row "conditions", the engine's list.
  const CONDITIONS = await (async () => {
    const { data } = await sb.from("settings").select("value").eq("key", "conditions").maybeSingle();
    return Array.isArray(data?.value) && data.value.length ? data.value : [
      { condition: "high ceiling", tag: "HIGH CLG" }, { condition: "over stairs", tag: "OVER STAIRS" },
      { condition: "sloped", tag: "SLOPED" }, { condition: "island", tag: "ISLAND" }, { condition: "peninsula", tag: "PENINSULA" }];
  })();
  const tagOf = (c) => CONDITIONS.find((x) => x.condition === c)?.tag || c.toUpperCase();
  const sameList = (a, b) => JSON.stringify([...(a || [])].sort()) === JSON.stringify([...(b || [])].sort());
  const tools = new Map(t.data.filter((x) => x.shape !== "Revu-made").map((x) => [x.subject, x]));
  // Lists of marks are grouped by type, in the PDF legend's order (Lee, 2026-12-22); a type made since comes after these.
  const familyRank = (f) => { const i = FAMILIES.indexOf(f); return f === "Review" ? 1000 : i < 0 ? 999 : i; };
  const byType = [...tools.values()].sort((a, b) => familyRank(a.family) - familyRank(b.family) || a.family.localeCompare(b.family)); // else as loaded
  const toolOrder = new Map(byType.map((x, i) => [x.subject, i]));
  const countable = byType.filter((x) => x.family !== "Review" && x.status === "active");
  const sheetRows = new Map(s.data.map((r) => [r.page, r]));
  const label = (page) => { const r = sheetRows.get(page); return (r && (r.sheet_number || r.guess_number)) || `p${page}`; };

  // Marks not loaded yet (a job finished before review existed): load them, then come back here.
  if (job.marks_status !== "ready") return showLoading();

  const marks = new Map(); // id -> row
  {
    let from = 0;
    for (;;) {
      const { data, error } = await sb.from("marks").select("*").eq("job_id", jobId).order("page").order("ref")
        .range(from, from + 999);
      if (error) throw error;
      data.forEach((m) => marks.set(m.id, m));
      if (data.length < 1000) break;
      from += 1000;
    }
  }
  // Note highlights (Lee, 2026-12-22): the run's, read from its marked PDF, and ones people drew; removed ones stay as rows.
  const hls = new Map(); // id -> row
  {
    const { data, error } = await sb.from("highlights").select("*").eq("job_id", jobId);
    if (error) console.warn("highlights", error); else data.forEach((x) => hls.set(x.id, x));
  }
  const HL_COLOURS = { electrical: "#ffeb00", lighting: "#ffb34d", "low voltage": "#73d9ff" };
  const HL_NAMES = [["electrical", "Electrical"], ["lighting", "Lighting"], ["low voltage", "Low voltage"]];
  const readPages = s.data.filter((r) => r.status === "read").map((r) => r.page);
  const markPages = [...new Set([...marks.values()].map((m) => m.page))];
  const pages = [...new Set([...readPages, ...markPages])].sort((a, b) => a - b);
  if (!pages.length) { main.replaceChildren(h("div", { class: "card" }, "This job has no read sheets to review.")); return; }

  const state = {
    page: pages.includes(startPage) ? startPage : (markPages.sort((a, b) => a - b)[0] || pages[0]),
    selected: new Set(), adding: null, copying: null, filter: null, boxMode: false, multi: false, hlMode: false, hl: null, showNums: !!localStorage.getItem("takeoff.showNums"), undo: [], busy: 0,
    view: { s: 1, tx: 0, ty: 0 }, W: 0, H: 0, pdfPage: null, base: null, baseScale: 1,
  };

  // ---------- layout ----------
  const sheetSel = h("select", { class: "sheet-select" }, pages.map((p) => h("option", { value: p },
    `${label(p)}${sheetRows.get(p)?.sheet_name ? " · " + sheetRows.get(p).sheet_name : ""} (page ${p})`)));
  sheetSel.addEventListener("change", () => openPage(Number(sheetSel.value)));
  const prevBtn = h("button", { class: "icon-btn", title: "Previous sheet", "aria-label": "Previous sheet", onclick: () => stepPage(-1) }, icon("prev"));
  const nextBtn = h("button", { class: "icon-btn", title: "Next sheet", "aria-label": "Next sheet", onclick: () => stepPage(1) }, icon("next"));
  const tb = (name, text) => [icon(name), h("span", { class: "tb-label" }, text)];
  const addBtn = h("button", { title: "Add marks: pick a mark, then click the sheet (Esc to stop)", onclick: () => state.adding ? stopModes() : pickTool("Add which mark?", (tool) => setAdding(tool), { withFlag: true }) }, ...tb("plus", "Add mark"));
  const boxBtn = h("button", { title: "Drag a box to pick several marks (or hold Shift)", onclick: () => { state.boxMode = !state.boxMode; paintTools(); } }, ...tb("box", "Box select"));
  // "Select several" (Lee, phone): each tap adds or takes away a mark, dragging still moves the sheet, and a bar on
  // the sheet offers the changes for all picked marks. Shift-click does the same on a computer.
  const multiBtn = h("button", { title: "Tap marks to pick several, then change or delete them together", onclick: () => setMulti(!state.multi) }, ...tb("tap", "Select several"));
  // Highlight a note (Lee, 2026-12-22): drag a box over the words; tap a highlight to remove it.
  const hlBtn = h("button", { title: "Highlight a note: drag a box over it. Tap a highlight to remove it.", onclick: () => setHlMode(!state.hlMode) }, ...tb("highlighter", "Highlight"));
  const undoBtn = h("button", { title: "Undo your last change (Ctrl+Z)", onclick: () => undo() }, ...tb("undo", "Undo"));
  const fitBtn = h("button", { title: "Fit the sheet", onclick: () => { fit(); } }, ...tb("fit", "Fit"));
  // Mark numbers on the sheet (Lee): each mark's number (M12, F3) beside it, on or off, remembered on this device.
  const numBtn = h("button", { title: "Show each mark's number on the sheet", onclick: () => {
    state.showNums = !state.showNums; localStorage.setItem("takeoff.showNums", state.showNums ? "1" : ""); paint(); paintTools(); } }, ...tb("hash", "Numbers"));
  const prevFlagBtn = h("button", { class: "icon-btn", title: "Go to the previous open flag", "aria-label": "Previous flag", onclick: () => nextFlag(-1) }, icon("prev"));
  const flagBtn = h("button", { class: "icon-btn", title: "Go to the next open flag", "aria-label": "Next flag", onclick: () => nextFlag(1) }, icon("next"));
  const filterBar = h("span", { class: "rv-filter", hidden: true });
  const saving = h("span", { class: "small muted" });
  const people = h("span", { class: "small muted" });
  const dlBtn = h("button", { class: "primary" }, icon("download"), h("span", { class: "tb-label" }, "Save ", h("span", { class: "wide-only" }, "edited "), "PDF"));
  dlBtn.addEventListener("click", () => saveEdited());
  const dlMsg = h("span", { class: "small muted" });
  // "Done reviewing" (Lee, milestone 4): the job is scored on GitHub and Claude suggests rules from its corrections.
  const doneBtn = h("button", { class: "done-btn", title: "The review is finished: score this job and let Claude suggest rules from its corrections" }, ...tb("check", "Done reviewing"));
  doneBtn.addEventListener("click", () => doneReviewing());
  const doneNote = h("p", { class: "review-note", hidden: true });
  // Grouped toolbar (Lee, 2026-12-20: easier to read): the sheet, the editing tools, flags, then status and the two
  // finishing actions. On phones the tools are icon buttons that wrap onto a second line.
  const toolbar = h("div", { class: "rv-bar" },
    h("div", { class: "rv-group rv-nav" },
      h("a", { class: "icon-btn", href: `#/job/${jobId}`, title: "Back to the job", "aria-label": "Back to the job" }, icon("back")),
      h("div", { class: "seg" }, prevBtn, sheetSel, nextBtn)),
    h("div", { class: "rv-group rv-tools" }, h("div", { class: "seg" }, addBtn, multiBtn, boxBtn, hlBtn), h("div", { class: "seg" }, undoBtn, fitBtn, numBtn),
      h("div", { class: "seg seg-flags" }, prevFlagBtn, h("span", { class: "seg-label" }, icon("flag", 16), h("span", { class: "tb-label" }, "Flags")), flagBtn), filterBar),
    h("div", { class: "rv-group rv-actions" }, h("span", { class: "rv-status" }, saving, people, dlMsg), doneBtn, dlBtn));

  const viewer = h("div", { class: "rv-viewer", tabindex: "0" });
  const stage = h("div", { class: "rv-stage" });
  const detail = h("canvas", { class: "rv-detail" });
  const layer = svg("svg", { class: "rv-marks" });
  const band = h("div", { class: "rv-band", hidden: true });
  const hint = h("div", { class: "rv-hint" });
  const multiBar = h("div", { class: "rv-multibar", hidden: true });
  multiBar.addEventListener("pointerdown", (ev) => ev.stopPropagation());
  stage.append(detail, layer);
  viewer.append(stage, band, hint, multiBar);

  const selBox = h("div", { class: "card rv-card" });
  const countBox = h("div", { class: "card rv-card" });
  const flagBox = h("div", { class: "card rv-card" });
  // Teach Claude while reviewing (Lee, 2026-12-20): this job's suggested rules and the Claude chat, beside the sheet.
  const teachChat = ruleChat(ctx, me, {});
  const teachSugg = suggestions(ctx, me, { jobId });
  const claudeBox = h("div", { class: "card rv-card" }, teachSugg.el, h("div", { class: "card-head" }, h("h2", {}, icon("chat", 16), "Tell Claude")), teachChat.el);
  const side = h("div", { class: "rv-side" }, selBox, countBox, flagBox, claudeBox);
  main.classList.add("wide");
  const logBox = h("div", { class: "card rv-log" });
  const listBox = h("div", { class: "card rv-log" });
  main.replaceChildren(h("div", { class: "rv" }, toolbar, doneNote, h("div", { class: "rv-body" }, viewer, side)), listBox, logBox);

  // ---------- drawing the sheet ----------
  async function openPage(p) {
    state.page = p; state.selected.clear(); sheetSel.value = String(p);
    history.replaceState(null, "", `#/job/${jobId}/review/${p}`);
    hint.textContent = "Loading the sheet…";
    try {
      const doc = await planDoc(job);
      if (state.page !== p) return;
      const page = await doc.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      state.pdfPage = page; state.W = vp.width; state.H = vp.height;
      // the whole sheet at about 4,000 pixels across; sharper close-ups are drawn on top as you zoom
      const k = Math.min(2, 4096 / Math.max(vp.width, vp.height));
      const base = h("canvas", { class: "rv-base", width: Math.round(vp.width * k), height: Math.round(vp.height * k) });
      base.style.width = `${vp.width}px`; base.style.height = `${vp.height}px`;
      await page.render({ canvas: base, canvasContext: base.getContext("2d"), viewport: page.getViewport({ scale: k }) }).promise;
      if (state.page !== p) return;
      stage.querySelector(".rv-base")?.remove();
      stage.prepend(base);
      state.base = base; state.baseScale = k;
      stage.style.width = `${vp.width}px`; stage.style.height = `${vp.height}px`;
      layer.setAttribute("viewBox", `0 0 ${vp.width} ${vp.height}`);
      layer.setAttribute("width", vp.width); layer.setAttribute("height", vp.height);
      detail.hidden = true;
      fit(); paint();
      hint.textContent = "";
    } catch (e) { hint.textContent = ""; fail("Couldn't show the sheet", e); }
  }
  function stepPage(d) {
    const i = pages.indexOf(state.page) + d;
    if (i >= 0 && i < pages.length) openPage(pages[i]);
  }
  function fit() {
    const r = viewer.getBoundingClientRect();
    if (!state.W) return;
    const s0 = Math.min(r.width / state.W, r.height / state.H) * 0.98;
    state.view = { s: s0, tx: (r.width - state.W * s0) / 2, ty: (r.height - state.H * s0) / 2 };
    applyView();
  }
  function applyView() {
    const { s, tx, ty } = state.view;
    stage.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
    viewer.style.setProperty("--zoom", s);
    clearTimeout(applyView.t); applyView.t = setTimeout(sharpen, 200);
  }
  // A sharp close-up of what's on screen when zoomed past the whole-sheet picture's detail.
  let sharpenRun = 0;
  async function sharpen() {
    const { s, tx, ty } = state.view; const page = state.pdfPage;
    const dpr = window.devicePixelRatio || 1;
    if (!page || s * dpr <= state.baseScale * 1.05) { detail.hidden = true; return; }
    const r = viewer.getBoundingClientRect();
    const x0 = Math.max(0, -tx / s), y0 = Math.max(0, -ty / s);
    const x1 = Math.min(state.W, (r.width - tx) / s), y1 = Math.min(state.H, (r.height - ty) / s);
    if (x1 <= x0 || y1 <= y0) return;
    const d = Math.min(s * dpr, 12);
    const c = document.createElement("canvas");
    c.width = Math.ceil((x1 - x0) * d); c.height = Math.ceil((y1 - y0) * d);
    const run = ++sharpenRun;
    try {
      await page.render({ canvas: c, canvasContext: c.getContext("2d"), viewport: page.getViewport({ scale: d }),
        transform: [1, 0, 0, 1, -x0 * d, -y0 * d] }).promise;
    } catch { return; }
    if (run !== sharpenRun || page !== state.pdfPage) return;
    detail.width = c.width; detail.height = c.height;
    detail.getContext("2d").drawImage(c, 0, 0);
    Object.assign(detail.style, { left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
    detail.hidden = false;
  }

  const onPage = () => [...marks.values()].filter((m) => m.page === state.page && !m.deleted);
  const kindOf = (m) => (m.kind === "flag" ? "Flag" : m.tool);
  const shown = () => onPage().filter((m) => !state.filter || state.filter.has(kindOf(m)));
  // "Show only these kinds": the sheet shows only marks of the picked marks' kinds until "Show all" (Lee).
  function setFilter(kinds) {
    state.filter = kinds && kinds.size ? kinds : null;
    if (state.filter) for (const id of [...state.selected]) if (!state.filter.has(kindOf(marks.get(id) || {}))) state.selected.delete(id);
    filterBar.hidden = !state.filter;
    if (state.filter) {
      const names = [...state.filter].filter((n) => n !== "(none)");
      filterBar.replaceChildren(h("span", { class: "small" }, (!names.length ? "All marks hidden" : names.length > 3 ? `Showing ${names.length} of ${allKinds().size} kinds of marks`
          : "Showing only: " + names.map((n) => (n === "Flag" ? "flags" : n)).join(", "))),
        " ", h("button", { onclick: () => setFilter(null) }, "Show all"));
    }
    paint();
  }
  // Where each mark is drawn so crowded ones don't cover each other (js/spacing.js); m.x and m.y stay as saved.
  let spots = new Map();
  const ruler = document.createElement("canvas").getContext("2d");
  const wordWidth = (text, fs) => { ruler.font = `700 ${fs}px sans-serif`; return ruler.measureText(text).width + 1; };
  const lookOf = (m) => (m.kind === "flag" ? tools.get("Flag") : tools.get(m.tool));
  const codeOf = (m) => (m.kind === "flag" ? m.ref : (lookOf(m)?.code || "?"));
  const wordSize = (m) => Math.max(5, Number(lookOf(m)?.size || 20) * 0.42);
  const byRef = (a, b) => (a.kind === "flag") - (b.kind === "flag") || String(a.ref).localeCompare(String(b.ref), undefined, { numeric: true });
  const tagsOf = (m) => (m.kind === "mark" && m.conditions) || [];
  const drawnAt = (m) => { const s = spots.get(m.id); return { x: Number(m.x) + (s?.dx || 0), y: Number(m.y) + (s?.dy || 0) }; };
  function space() {
    spots = arrange(shown().sort(byRef).map((m) => {
      const fs = wordSize(m), tool = lookOf(m);
      return { id: m.id, x: Number(m.x), y: Number(m.y), size: Number(tool?.size || 20), flag: m.kind === "flag", thin: tool?.shape === "line",
        words: [{ key: "code", w: wordWidth(codeOf(m), fs), h: fs * 1.2 },
          ...(state.showNums ? [{ key: "num", w: wordWidth(numberOf(m), fs), h: fs * 1.2 }] : []),
          ...tagsOf(m).map((c, i) => ({ key: `tag${i}`, w: wordWidth(tagOf(c), fs * 0.8), h: fs }))] };
    }));
  }
  // A code, number or condition tag in its box, measured from its mark's centre: against the mark, or centred above or below it.
  function word(box, at, fs, attrs, text) {
    const x0 = box[0] - at.x, x1 = box[2] - at.x;
    const [x, anchor] = x1 <= 0 ? [x1 - 0.5, "end"] : x0 >= 0 ? [x0 + 0.5, "start"] : [(x0 + x1) / 2, "middle"];
    const el = svg("text", { x, y: (box[1] + box[3]) / 2 - at.y + fs * 0.35, "font-size": fs, "text-anchor": anchor, ...attrs });
    el.textContent = text;
    return el;
  }
  function paint() {
    layer.replaceChildren(); paintMultiBar(); space();
    for (const x of hls.values()) {  // under the marks
      if (x.page !== state.page || x.deleted) continue;
      const g = svg("g", { class: "hl" + (state.hl === x.id ? " sel" : ""), "data-hl": x.id });
      for (const [x0, y0, x1, y1] of x.rects || []) {
        g.append(svg("rect", { x: x0 - 1, y: y0 - 1, width: x1 - x0 + 2, height: y1 - y0 + 2, fill: HL_COLOURS[x.category] || "#ffeb00" }));
      }
      layer.append(g);
    }
    for (const m of shown()) {
      const spot = spots.get(m.id), at = drawnAt(m);
      const tool = m.kind === "flag" ? tools.get("Flag") : tools.get(m.tool);
      const g = svg("g", { transform: `translate(${at.x} ${at.y})`, "data-id": m.id,
        class: "mk" + (state.selected.has(m.id) ? " sel" : "") + (m.duplicate ? " dup" : "") + (m.kind === "flag" ? " flag" : "") });
      const size = spot.drawn, crowded = size < spot.size;
      if (m.kind === "flag" && state.selected.has(m.id)) g.append(svg("circle", { r: size * 2.5, class: "glow" }));
      g.append(svg("circle", { r: size / 2 + (crowded ? 0.5 : 4), class: "hit" }));
      const shape = toolShape(tool || { shape: "diamond", colour: "1 0 0" }, size);
      shape.setAttribute("class", tool?.fill === "tinted" ? "shape filled" : "shape");
      g.append(shape);
      const fs = wordSize(m);
      g.append(word(spot.at.code, at, fs, { class: "code", fill: ink(tool?.colour) }, codeOf(m)));
      if (spot.at.num) g.append(word(spot.at.num, at, fs, { class: "num" }, numberOf(m)));
      tagsOf(m).forEach((c, i) => g.append(word(spot.at[`tag${i}`], at, fs * 0.8, { class: "tag" }, tagOf(c))));
      if (state.selected.has(m.id)) g.append(svg("circle", { r: size / 2 + (crowded ? 2 : 5), class: "ring" }));
      layer.append(g);
    }
    paintSide();
  }

  // ---------- the side panel ----------
  function paintSide() {
    paintMarkList();
    const sel = [...state.selected].map((id) => marks.get(id)).filter((m) => m && !m.deleted);
    const hl = state.hl && hls.get(state.hl);
    if (hl && !hl.deleted && !sel.length) {
      selBox.replaceChildren(h("h2", { class: "row" }, icon("highlighter", 16), "Note highlight"),
        h("dl", { class: "kv small" }, h("dt", {}, "Kind"), h("dd", {}, (HL_NAMES.find(([k]) => k === hl.category) || [0, hl.category])[1]),
          h("dt", {}, "Words"), h("dd", {}, hl.words || "(none written)"),
          h("dt", {}, "From"), h("dd", {}, hl.source === "run" ? "the run" : `added by ${hl.added_by}`)),
        h("div", { class: "row", style: "margin-top:12px" }, h("button", { onclick: () => removeHighlight(hl) }, "Remove highlight")));
      paintCounts(); paintFlags(); return;
    }
    if (!sel.length) {
      selBox.replaceChildren(h("div", { class: "card-head" }, h("h2", {}, icon("pointer", 16), "Pick a mark")),
        h("ul", { class: "tips small muted" }, h("li", {}, "Tap a mark to see what it is."), h("li", {}, "Select several or Box select to change many at once."),
          h("li", {}, "Drag a picked mark to move it."), h("li", {}, "Scroll or pinch the sheet to zoom; drag to move around.")));
    } else if (sel.length === 1) {
      const m = sel[0]; const tool = tools.get(m.tool);
      const rows = [["Number", numberOf(m)], ["Sheet", `${m.sheet || label(m.page)} (page ${m.page})`]];  // number: Lee, 2026-12-21
      if (m.kind === "flag") rows.push(["Flag", m.text]);
      else {
        if (m.legend_words) rows.push(["Legend", m.legend_words]);
        if (m.text) rows.push(["Claude's note", m.text]);
        if (!m.sure) rows.push(["Check", "Claude was unsure about this one"]);
        if (m.duplicate) rows.push(["Duplicate", "The same item is counted on another sheet; not counted here"]);
        rows.push(["Tags", m.conditions?.length ? m.conditions.map(tagOf).join(", ") : "none"]);
      }
      rows.push(["From", m.run_tool ? (m.run_tool !== m.tool ? `the run, as ${m.run_tool}` : "the run") : `added by ${m.added_by}`]);
      if (m.updated_by && m.updated_by !== "run") rows.push(["Last change", `${m.updated_by}, ${new Date(m.updated_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`]);
      selBox.replaceChildren(
        h("h2", { class: "row" }, m.kind === "flag" ? toolIcon(tools.get("Flag")) : toolIcon(tool),
          m.kind === "flag" ? `Flag ${m.ref}` : `${numberOf(m)} · ${m.tool}`, h("span", { class: "pill" }, m.kind === "flag" ? "" : tool?.code || "")),
        h("dl", { class: "kv small" }, rows.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])),
        actions(sel));
    } else {
      const byTool = new Map();
      sel.forEach((m) => byTool.set(m.tool, (byTool.get(m.tool) || 0) + 1));
      selBox.replaceChildren(h("h2", {}, `${sel.length} picked`),
        h("ul", { class: "plain small" }, [...byTool].map(([k, n]) => h("li", { class: "row" }, toolIcon(tools.get(k), 14), `${n} × ${k}`))),
        actions(sel));
    }
    paintCounts(); paintFlags();
  }
  function actions(sel) {
    const marksOnly = sel.filter((m) => m.kind === "mark");
    const flagsOnly = sel.filter((m) => m.kind === "flag");
    return h("div", { class: "row", style: "margin-top:12px" },
      marksOnly.length ? h("button", { class: "primary", onclick: () => pickTool(
        marksOnly.length > 1 ? `Change ${marksOnly.length} marks to…` : "Change this mark to…", (tool) => retool(marksOnly, tool)) },
      marksOnly.length > 1 ? `Change all ${marksOnly.length} to…` : "Change to…") : null,
      marksOnly.length ? h("button", { onclick: () => editTags(marksOnly) }, icon("tag", 14), marksOnly.length > 1 ? ` Tags on ${marksOnly.length}…` : " Tags…") : null,
      marksOnly.length ? h("button", { onclick: () => remove(marksOnly) }, marksOnly.length > 1 ? `Delete ${marksOnly.length}` : "Delete") : null,
      flagsOnly.length === 1 && sel.length === 1 ? h("button", { class: "primary", onclick: () => editFlag(flagsOnly[0]) }, "Edit description") : null,
      h("button", { title: "Place copies of these on the sheet: each tap places one more", onclick: () => setCopying(sel) }, icon("copy", 14), sel.length > 1 ? ` Copy ${sel.length}…` : " Copy…"),
      flagsOnly.length ? h("button", { onclick: () => remove(flagsOnly) }, flagsOnly.length > 1 ? `Resolve ${flagsOnly.length} flags` : "Resolve flag") : null,
      h("button", { title: "Hide every other kind of mark on the sheets", onclick: () => setFilter(new Set(sel.map(kindOf))) }, "Show only these kinds"),
      sel.length === 1 ? h("button", { title: "Tell Claude something to learn about this one", onclick: () => teachChat.about(aboutText(sel[0])) }, "Tell Claude about this") : null,
      h("button", { class: "link", onclick: () => { state.selected.clear(); paint(); } }, "Clear"));
  }
  function aboutText(m) {
    const where = `sheet ${m.sheet || label(m.page)} of ${(job.plan_name || "this job").replace(/\.pdf$/i, "")}`;
    if (m.kind === "flag") return `Flag ${m.ref} on ${where}: "${m.text}"`;
    return `Mark ${m.ref} (${m.tool}${m.run_tool && m.run_tool !== m.tool ? `, the run said ${m.run_tool}` : ""}) on ${where}${m.legend_words ? `, legend words "${m.legend_words}"` : ""}${m.text ? `; Claude's note: "${m.text}"` : ""}`;
  }
  let countScope = "sheet";
  // How many of one kind carry tags, like the PDF's legend: each tagged mark is in the one line with exactly its tags,
  // so nothing counts twice; the rest of the total has none and gets no line (Lee, 2026-12-22).
  function byTag(list) {
    const c = new Map();
    for (const m of list) {
      const tags = [...new Set(m.conditions || [])].sort(); const name = tags.join(" + ");
      if (!name) continue;
      if (!c.has(name)) c.set(name, { name, tags: tags.length, marks: [] });
      c.get(name).marks.push(m);
    }
    return [...c.values()].sort((a, b) => a.tags - b.tags || b.marks.length - a.marks.length || a.name.localeCompare(b.name));
  }
  // The marks list: each kind's symbol, code, name and count, with a tick box to show or hide it on the sheets.
  const allKinds = () => new Set([...marks.values()].filter((m) => !m.deleted).map(kindOf));
  const isShown = (kind) => !state.filter || state.filter.has(kind);
  function toggleKind(kind, on) {
    const every = allKinds();
    const next = new Set(state.filter || every);
    if (on) next.add(kind); else next.delete(kind);
    setFilter([...every].every((k) => next.has(k)) ? null : (next.size ? next : new Set(["(none)"])));
  }
  function paintCounts() {
    const present = [...marks.values()].filter((m) => !m.deleted);
    const live = present.filter((m) => m.kind === "mark" && !m.duplicate);
    const here = live.filter((m) => m.page === state.page);
    const tally = (list) => { const c = new Map(); list.forEach((m) => c.set(m.tool, (c.get(m.tool) || 0) + 1)); return c; };
    const all = tally(live); const sheet = tally(here);
    const scope = countScope === "sheet" ? present.filter((m) => m.page === state.page) : present;
    const names = [...new Set(scope.filter((m) => m.kind === "mark").map((m) => m.tool))]
      .sort((a, b) => (toolOrder.get(a) ?? 999) - (toolOrder.get(b) ?? 999));
    const flagsIn = scope.filter((m) => m.kind === "flag").length;
    const scopeBtn = h("button", { class: "link small", onclick: () => { countScope = countScope === "sheet" ? "job" : "sheet"; paintCounts(); } },
      countScope === "sheet" ? "Show whole job" : "Show this sheet");
    const tick = (kind) => h("input", { type: "checkbox", checked: isShown(kind), title: "Show these marks on the sheets",
      onclick: (ev) => ev.stopPropagation(), onchange: (ev) => toggleKind(kind, ev.target.checked) });
    const pickRow = (n) => (countScope === "sheet" && isShown(n)
      ? () => { state.selected = new Set(here.filter((m) => m.tool === n).map((m) => m.id)); paint(); } : null);
    const familyOf = (n) => tools.get(n)?.family || "Other";
    const rows = names.flatMap((n, i) => [i && familyOf(n) === familyOf(names[i - 1]) ? null
      : h("tr", { class: "type-row" }, h("th", { colspan: 5, scope: "colgroup" }, familyOf(n))), h("tr", { class: isShown(n) ? "" : "off", style: pickRow(n) ? "cursor:pointer" : "", onclick: pickRow(n) },
      h("td", {}, tick(n)), h("td", {}, toolIcon(tools.get(n), 14)), h("td", { class: "small" }, tools.get(n)?.code || ""), h("td", {}, n),
      h("td", { class: "num" }, String((countScope === "sheet" ? sheet.get(n) : all.get(n)) || 0))),
      ...byTag((countScope === "sheet" ? here : live).filter((m) => m.tool === n)).map((g) => h("tr", { class: "sub-row" + (isShown(n) ? "" : " off"),
        style: pickRow(n) ? "cursor:pointer" : "", onclick: pickRow(n) ? () => { state.selected = new Set(g.marks.map((m) => m.id)); paint(); } : null },
        h("td", { colspan: 3 }), h("td", {}, h("span", { class: "sub-line" }, h("span", {}, g.name), h("span", {}, String(g.marks.length)))), h("td", {})))]).filter(Boolean);
    if (flagsIn) rows.push(h("tr", { class: "type-row" }, h("th", { colspan: 5, scope: "colgroup" }, "Flags")), h("tr", { class: isShown("Flag") ? "" : "off" }, h("td", {}, tick("Flag")), h("td", {}, toolIcon(tools.get("Flag"), 14)),
      h("td", { class: "small" }, ""), h("td", {}, "Open flags"), h("td", { class: "num" }, String(flagsIn))));
    countBox.replaceChildren(
      h("div", { class: "card-head" }, h("h2", {}, icon("list", 16), countScope === "sheet" ? `Marks on ${label(state.page)}` : "Marks, whole job"), scopeBtn),
      h("p", { class: "small muted", style: "margin:4px 0 8px" }, "Tick the marks to show on the sheets. ",
        countScope === "sheet" ? "Click a row to pick those marks." : "Duplicates not counted."),
      h("div", { class: "row small", style: "margin-bottom:6px" }, h("button", { class: "link", onclick: () => setFilter(null) }, "Show all"),
        h("button", { class: "link", onclick: () => setFilter(new Set(["(none)"])) }, "Hide all"),
        h("a", { href: "#/library", style: "margin-left:auto" }, "Add or edit marks in the library")),
      rows.length ? h("table", { class: "counts" }, h("thead", {}, h("tr", {}, h("th", { colspan: 3 }), h("th", {}, h("span", { class: "sub-line" }, h("span", {}, "Mark"), h("span", {}, "By tag"))), h("th", { class: "num" }, "Total"))), h("tbody", {}, rows)) : h("p", { class: "small muted" }, "No marks."),
      h("div", { class: "count-foot" }, h("div", {}, h("b", {}, String(countScope === "sheet" ? here.length : live.length)), h("span", {}, countScope === "sheet" ? "on this sheet" : "counted in all")),
        h("div", {}, h("b", {}, String(live.length)), h("span", {}, "in the job"))));
  }
  function paintFlags() {
    const open = [...marks.values()].filter((m) => m.kind === "flag" && !m.deleted);
    const here = open.filter((m) => m.page === state.page).sort((a, b) => a.ref.localeCompare(b.ref, undefined, { numeric: true }));
    flagBox.replaceChildren(h("div", { class: "card-head" }, h("h2", {}, icon("flag", 16), `Flags on ${label(state.page)}`),
        h("span", { class: "count-badge" + (here.length ? " warn" : "") }, `${here.length} open`), h("span", { class: "small muted" }, `${open.length} in the job`)),
      here.length ? h("ul", { class: "plain flags" }, here.map((f) => h("li", { class: "flag-row" },
        h("span", { class: "ref-badge" }, f.ref), h("div", { class: "flag-text" }, f.text),
        h("div", { class: "flag-acts" }, h("button", { class: "btn-sm", onclick: () => showMark(f) }, icon("eye", 15), "Show"),
          h("button", { class: "btn-sm", onclick: () => remove([f]) }, icon("check", 15), "Resolve"))))) : h("p", { class: "small muted" }, "None open here."));
  }
  function showMark(m) {
    if (state.filter && !state.filter.has(kindOf(m))) setFilter(null);
    const go = () => {
      const r = viewer.getBoundingClientRect();
      const s = Math.max(state.view.s, 1.2);
      state.view = { s, tx: r.width / 2 - m.x * s, ty: r.height / 2 - m.y * s };
      state.selected = new Set([m.id]); applyView(); paint();
    };
    if (m.page !== state.page) openPage(m.page).then(go); else go();
  }
  function nextFlag(dir = 1) {
    const open = [...marks.values()].filter((m) => m.kind === "flag" && !m.deleted)
      .sort((a, b) => a.page - b.page || a.ref.localeCompare(b.ref, undefined, { numeric: true }));
    if (!open.length) return toast("No open flags.");
    const cur = marks.get([...state.selected][0]);
    const i = cur?.kind === "flag" ? open.findIndex((f) => f.id === cur.id) : -1;
    let to;
    if (i >= 0) to = open[(i + dir + open.length) % open.length];
    else if (dir > 0) to = open.find((f) => f.page >= state.page) || open[0];
    else to = [...open].reverse().find((f) => f.page <= state.page) || open[open.length - 1];
    showMark(to);
  }

  // ---------- the tool picker (add, change) ----------
  function pickTool(title, done, { withFlag = false } = {}) {
    const search = h("input", { type: "text", placeholder: "Type to find a mark (name or code)…" });
    const list = h("div", { class: "picker-list" });
    const close = () => overlay.remove();
    const paintList = () => {
      const q = search.value.trim().toLowerCase();
      const hits = countable.filter((x) => !q || x.subject.toLowerCase().includes(q) || x.code.toLowerCase() === q || x.code.toLowerCase().startsWith(q) || x.family.toLowerCase().includes(q));
      const fams = [...new Set(hits.map((x) => x.family))];
      list.replaceChildren(...fams.map((f) => h("div", {}, h("div", { class: "fam" }, f),
        hits.filter((x) => x.family === f).map((x) => h("button", { class: "pick", onclick: () => { close(); done(x); } },
          toolIcon(x, 18), h("span", { class: "code" }, x.code), x.subject)))));
      const flag = tools.get("Flag");
      if (withFlag && flag && (!q || "flag".startsWith(q) || q.startsWith("flag"))) {
        list.prepend(h("div", {}, h("div", { class: "fam" }, "Something to check"), h("button", { class: "pick", onclick: () => { close(); done(flag); } },
          toolIcon(flag, 18), h("span", { class: "code" }, "F"), "Flag: tap the spot, then say what to check")));
      } else if (!hits.length) list.replaceChildren(h("p", { class: "small muted" }, "No mark by that name."));
    };
    search.addEventListener("input", paintList);
    search.addEventListener("keydown", (e) => {
      if (e.key === "Escape") close();
      if (e.key === "Enter") list.querySelector("button.pick")?.click();
    });
    const overlay = h("div", { class: "modal", onclick: (e) => { if (e.target === overlay) close(); } },
      h("div", { class: "card modal-card" }, h("div", { class: "row", style: "justify-content:space-between" }, h("h2", { style: "margin:0" }, title),
        h("button", { class: "link", onclick: close }, "Close")), search, list));
    document.body.append(overlay); paintList(); search.focus();
  }
  function setAdding(tool) {
    state.adding = tool; state.copying = null; state.selected.clear(); state.multi = false; paint(); paintTools();
  }
  // Copy marks and flags (Lee, 2026-12-22): pick them, press Copy, then tap the sheet (any sheet) to place a copy of
  // the group there, as often as needed. Each copy is a new mark or flag with the next number, the same kind, tags
  // and flag wording, saved as an add. (Not the "counted on another sheet" duplicates the run marks.)
  function setCopying(list) {
    if (!list.length) return;
    const cx = list.reduce((a, m) => a + Number(m.x), 0) / list.length, cy = list.reduce((a, m) => a + Number(m.y), 0) / list.length;
    state.copying = list.map((m) => ({ kind: m.kind, tool: m.tool, text: m.text || "", conditions: [...(m.conditions || [])],
      dx: Number(m.x) - cx, dy: Number(m.y) - cy }));
    state.adding = null; state.multi = false; state.boxMode = false; state.hlMode = false; state.selected.clear();
    paint(); paintTools();
    viewer.scrollIntoView({ behavior: "smooth", block: "start" });  // on a phone the Copy button sits below the sheet
  }
  function copyAt(x, y) {
    const made = state.copying.map((c) => ({ mark: { id: crypto.randomUUID(), job_id: jobId, ref: null, kind: c.kind, page: state.page,
      sheet: label(state.page), tool: c.tool, x: round1(x + c.dx), y: round1(y + c.dy), text: c.text, conditions: [...c.conditions],
      duplicate: false, sure: true, run_tool: null, added_by: me, deleted: false }, after: {}, add: true, action: "add" }));
    for (const c of made) { c.mark.ref = nextRef(c.mark.kind === "flag" ? "F" : "M"); marks.set(c.mark.id, c.mark); }
    commit("add", made);
    toast(`Placed ${made.length} cop${made.length > 1 ? "ies" : "y"}: ${made.map((c) => c.mark.ref).join(", ")}. Tap again for more, or Stop.`);
  }
  function setMulti(on) {
    state.multi = on;
    if (on) { state.adding = null; state.boxMode = false; }
    paint(); paintTools();
  }
  // The bar on the sheet while picking several: how many, and what to do with them.
  // The phone's "Esc" (Lee): leave add mode or "Select several" from the bar on the sheet or the toolbar button.
  function stopModes() { state.adding = null; state.copying = null; state.multi = false; state.boxMode = false; state.hlMode = false; paint(); paintTools(); }
  function setHlMode(on) {
    state.hlMode = on;
    if (on) { state.adding = null; state.boxMode = false; state.multi = false; state.selected.clear(); }
    paint(); paintTools();
  }
  function paintMultiBar() {
    multiBar.hidden = !state.multi && !state.adding && !state.copying;
    if (state.copying) {
      const n = state.copying.length;
      multiBar.replaceChildren(h("button", { class: "rv-stop", onclick: stopModes }, "✕ Stop copying"),
        h("b", {}, icon("copy", 14), ` Copy of ${n} ${n > 1 ? "items" : state.copying[0].kind}: tap the sheet to place it`));
      return;
    }
    if (state.adding) {
      multiBar.replaceChildren(h("button", { class: "rv-stop", onclick: stopModes }, "✕ Stop adding"),
        h("b", {}, toolIcon(state.adding, 14), ` ${state.adding.code || "Flag"}: tap the sheet`),
        h("button", { onclick: () => pickTool("Add which mark?", (tool) => setAdding(tool), { withFlag: true }) }, "Other mark…"));
      return;
    }
    if (!state.multi) return;
    const sel = [...state.selected].map((id) => marks.get(id)).filter((m) => m && !m.deleted);
    const marksOnly = sel.filter((m) => m.kind === "mark"), flagsOnly = sel.filter((m) => m.kind === "flag");
    multiBar.replaceChildren(...[
      h("button", { class: "rv-stop", onclick: stopModes }, "✕ Done"),
      h("b", {}, sel.length ? `${sel.length} picked` : "Tap marks to pick them"),
      marksOnly.length ? h("button", { class: "primary", onclick: () => pickTool(`Change ${marksOnly.length} mark${marksOnly.length > 1 ? "s" : ""} to…`, (tool) => retool(marksOnly, tool)) },
        marksOnly.length > 1 ? `Change all ${marksOnly.length} to…` : "Change to…") : null,
      sel.length ? h("button", { onclick: () => setCopying(sel) }, `Copy ${sel.length}…`) : null,
      marksOnly.length ? h("button", { onclick: () => remove(marksOnly) }, `Delete ${marksOnly.length}`) : null,
      flagsOnly.length ? h("button", { onclick: () => remove(flagsOnly) }, `Resolve ${flagsOnly.length}`) : null,
      sel.length ? h("button", { class: "link", onclick: () => { state.selected.clear(); paint(); } }, "Clear") : null,
    ].filter(Boolean));
  }
  function paintTools() {
    addBtn.classList.toggle("on", !!state.adding);
    addBtn.replaceChildren(...(state.adding ? [toolIcon(state.adding, 16), h("span", { class: "tb-label" }, `Adding ${state.adding.code || "flag"} · stop`)] : tb("plus", "Add mark")));
    boxBtn.classList.toggle("on", state.boxMode);
    hlBtn.classList.toggle("on", state.hlMode);
    multiBtn.classList.toggle("on", state.multi);
    numBtn.classList.toggle("on", state.showNums);
    multiBtn.replaceChildren(...tb("tap", state.multi ? "Select several: on" : "Select several"));
    viewer.classList.toggle("adding", !!state.adding || !!state.copying);
    viewer.classList.toggle("hl-mode", state.hlMode);
    hlBtn.replaceChildren(...tb("highlighter", state.hlMode ? "Highlight: on" : "Highlight"));
    undoBtn.disabled = !state.undo.length;
  }

  // ---------- changes: saved at once, each one a correction ----------
  const snap = (m) => ({ tool: m.tool, x: Number(m.x), y: Number(m.y), deleted: !!m.deleted, conditions: [...(m.conditions || [])],
    ...(m.kind === "flag" ? { text: m.text || "" } : {}) });
  // What to set to put a mark back as it was before a change (older changes didn't record conditions).
  const restoreOf = (b) => ({ tool: b.tool, x: b.x, y: b.y, deleted: !!b.deleted, ...(Array.isArray(b.conditions) ? { conditions: b.conditions } : {}),
    ...(typeof b.text === "string" ? { text: b.text } : {}) });
  async function commit(action, changes, { record = true } = {}) {
    // changes: [{ mark, after: {tool?, x?, y?, deleted?}, add?: true }]
    if (!changes.length) return;
    const batch = crypto.randomUUID();
    const done = [];
    for (const c of changes) {
      const before = c.add ? null : snap(c.mark);
      Object.assign(c.mark, c.after, { updated_by: me, updated_at: new Date().toISOString() });
      if (c.add) marks.set(c.mark.id, c.mark);
      done.push({ ...c, before });
    }
    paint();
    state.busy++; paintSaving();
    try {
      const adds = done.filter((c) => c.add).map((c) => ({ id: c.mark.id, job_id: jobId, ref: c.mark.ref, kind: c.mark.kind,
        page: c.mark.page, sheet: c.mark.sheet, tool: c.mark.tool, x: c.mark.x, y: c.mark.y, text: c.mark.text || "", conditions: c.mark.conditions || [] }));
      for (let tries = 0; adds.length; tries++) {
        const { error } = await sb.from("marks").insert(adds);
        if (!error) break;
        if (error.code !== "23505" || tries >= 3) throw error;
        // Someone else just took that number: read the job's numbers again and take the next ones.
        const { data: taken, error: e2 } = await sb.from("marks").select("id, ref").eq("job_id", jobId);
        if (e2) throw e2;
        for (const t of taken || []) if (!marks.has(t.id)) marks.set(t.id, { id: t.id, ref: t.ref, deleted: true, page: 0 });
        for (const a of adds) { const c = done.find((d) => d.mark.id === a.id); c.mark.ref = null; a.ref = c.mark.ref = nextRef(c.mark.kind === "flag" ? "F" : "M"); }
        paint();
      }
      for (const group of groupBy(done.filter((c) => !c.add), (c) => JSON.stringify(c.after))) {
        const { error } = await sb.from("marks").update(group[0].after).in("id", group.map((c) => c.mark.id));
        if (error) throw error;
      }
      if (record) {
        const rows = done.map((c, i) => ({ job_id: jobId, mark_id: c.mark.id, batch, action: c.action || action,
          page: c.mark.page, sheet: c.mark.sheet || label(c.mark.page), before: c.before,
          after: c.add || !c.after.deleted ? snap(c.mark) : null, builder: job.builder,
          picture: `jobs/${jobId}/corrections/${batch}-${i + 1}.jpg` }));
        const { error } = await sb.from("corrections").insert(rows);
        if (error) throw error;
        state.undo.push({ batch, changes: done });
        if (state.undo.length > 100) state.undo.shift();
        savePictures(rows, done);
        loadLog();
      }
    } catch (e) {
      fail("Couldn't save that change; reload the page to see what was saved", e);
    } finally { state.busy--; paintSaving(); paintTools(); }
  }
  function paintSaving() { saving.textContent = state.busy ? "Saving…" : "All changes saved"; }
  const groupBy = (list, key) => { const m = new Map(); list.forEach((x) => { const k = key(x); m.set(k, [...(m.get(k) || []), x]); }); return [...m.values()]; };

  // The job's next number, deleted marks included, so a deleted mark's number is never reused (Lee, 2026-12-21).
  function nextRef(prefix) {
    const re = new RegExp(`^${prefix}(\\d+)$`);
    const nums = [...marks.values()].map((m) => Number(re.exec(m.ref || "")?.[1] || 0));
    return `${prefix}${Math.max(0, ...nums) + 1}`;
  }
  function addAt(x, y) {
    const tool = state.adding;
    if (tool.subject === "Flag") return addFlagAt(x, y);
    const m = { id: crypto.randomUUID(), job_id: jobId, ref: nextRef("M"), kind: "mark", page: state.page,
      sheet: label(state.page), tool: tool.subject, x: round1(x), y: round1(y), text: "", conditions: [], duplicate: false, sure: true,
      run_tool: null, added_by: me, deleted: false };
    commit("add", [{ mark: m, after: {}, add: true, action: "add" }]);
  }
  // A flag of your own (Lee): tap the spot, say what needs checking. It gets the job's next flag number.
  function addFlagAt(x, y) {
    const ref = nextRef("F");
    const note = h("textarea", { rows: 3, placeholder: "What should be checked here?", style: "width:100%" });
    const save = h("button", { class: "primary" }, `Add flag ${ref}`);
    const close = () => overlay.remove();
    save.addEventListener("click", () => {
      const text = note.value.trim();
      if (!text) { note.focus(); return; }
      const m = { id: crypto.randomUUID(), job_id: jobId, ref, kind: "flag", page: state.page, sheet: label(state.page), tool: "Flag",
        x: round1(x), y: round1(y), text, conditions: [], duplicate: false, sure: true, run_tool: null, added_by: me, deleted: false };
      close(); commit("add", [{ mark: m, after: {}, add: true, action: "add" }]);
      toast(`Flag ${ref} added.`);
    });
    const overlay = h("div", { class: "modal", onpointerdown: (e) => { if (e.target === overlay) close(); } },  // pointerdown: the placing tap's own click mustn't close it
     
      h("div", { class: "card modal-card" }, h("div", { class: "row", style: "justify-content:space-between" }, h("h2", { style: "margin:0" }, `New flag ${ref}`),
        h("button", { class: "link", onclick: close }, "Cancel")), note, h("div", { class: "row" }, save)));
    document.body.append(overlay); note.focus();
  }
  // Fix a flag's wording (Lee, 2026-12-22). Saved like any change: in the log, undoable, and in the next download.
  function editFlag(m) {
    const note = h("textarea", { rows: 4, style: "width:100%;max-width:none" }, m.text || "");
    const close = () => overlay.remove();
    const save = h("button", { class: "primary" }, "Save");
    save.addEventListener("click", () => {
      const text = note.value.trim();
      if (!text) { note.focus(); return; }
      close();
      if (text === (m.text || "")) return;
      commit("edit flag", [{ mark: m, after: { text }, action: "edit flag" }]);
      toast(`Flag ${numberOf(m)} saved.`);
    });
    const overlay = h("div", { class: "modal", onpointerdown: (e) => { if (e.target === overlay) close(); } },
      h("div", { class: "card modal-card" }, h("div", { class: "row", style: "justify-content:space-between" },
        h("h2", { style: "margin:0" }, `Edit flag ${numberOf(m)}`), h("button", { class: "link", onclick: close }, "Cancel")),
        h("label", {}, "What should be checked here?"), note, h("div", { class: "row" }, save)));
    document.body.append(overlay); note.focus();
  }
  // Condition tags (Lee, 2026-12-22): tick a tag to put it on every picked mark, untick to take it off them all.
  function editTags(list) {
    const has = (c) => list.filter((m) => (m.conditions || []).includes(c)).length;
    // the library's tags A to Z, plus any tag already on these marks that the library no longer lists
    const known = new Set(CONDITIONS.map((c) => c.condition));
    const extra = [...new Set(list.flatMap((m) => m.conditions || []))].filter((c) => !known.has(c)).map((c) => ({ condition: c, tag: tagOf(c), means: "(no longer in the library)" }));
    const all = [...CONDITIONS, ...extra].sort((a, b) => (a.tag || a.condition).localeCompare(b.tag || b.condition));
    const boxes = all.map((c) => {
      const n = has(c.condition);
      const box = h("input", { type: "checkbox", checked: n === list.length });
      box.indeterminate = n > 0 && n < list.length;
      return { c, box, start: n === list.length ? "all" : n ? "some" : "none" };
    });
    const rows = boxes.map(({ c, box }) => h("label", { class: "tag-pick", "data-find": `${c.tag} ${c.condition} ${c.means || ""}`.toLowerCase() },
      box, h("span", {}, h("b", {}, c.tag), c.means ? h("span", { class: "small muted" }, ` ${c.means}`) : "")));
    const find = boxes.length > 8 ? h("input", { type: "search", placeholder: "Find a tag…", style: "max-width:none",
      oninput: (e) => { const q = e.target.value.trim().toLowerCase(); rows.forEach((r) => { r.hidden = !!q && !r.dataset.find.includes(q); }); } }) : null;
    let overlay;
    const close = () => overlay.remove();
    const save = h("button", { class: "primary" }, "Save tags");
    save.addEventListener("click", () => {
      const changes = [];
      for (const m of list) {
        let next = [...(m.conditions || [])];
        for (const { c, box, start } of boxes) {
          if (box.indeterminate) continue;  // left as "some": each mark keeps what it has
          if (box.checked && !next.includes(c.condition)) next.push(c.condition);
          if (!box.checked && start !== "none" && next.includes(c.condition)) next = next.filter((x) => x !== c.condition);
        }
        if (!sameList(next, m.conditions)) changes.push({ mark: m, after: { conditions: next }, action: "change conditions" });
      }
      close();
      if (!changes.length) return;
      commit("change conditions", changes);
      toast(`Tags changed on ${changes.length} mark${changes.length > 1 ? "s" : ""}.`);
    });
    overlay = h("div", { class: "modal", onpointerdown: (e) => { if (e.target === overlay) close(); } },
      h("div", { class: "card modal-card" },
        h("div", { class: "row", style: "justify-content:space-between" },
          h("h2", { style: "margin:0" }, list.length > 1 ? `Tags on ${list.length} marks` : `Tags on ${numberOf(list[0])}`),
          h("button", { class: "link", onclick: close }, "Close")),
        h("p", { class: "small muted", style: "margin:0" }, list.length > 1
          ? "Tick to put a tag on all of them; untick to take it off all. A half-ticked box leaves each mark as it is."
          : "Tick the conditions that apply at this mark. They print under the mark in the PDF."),
        find, h("div", { class: "tag-list" }, rows),
        h("div", { class: "row" }, save, h("button", { onclick: close }, "Cancel"), h("a", { class: "small", href: "#/library" }, "Edit the tag list"))));
    document.body.append(overlay);
  }
  // ---------- note highlights ----------
  // The page's own text under a box, for the highlight's words (the PDF keeps them as the highlight's note).
  async function wordsIn([x0, y0, x1, y1]) {
    try {
      const vp = state.pdfPage.getViewport({ scale: 1 });
      const tc = await state.pdfPage.getTextContent();
      const hits = [];
      for (const it of tc.items) {
        if (!it.str?.trim()) continue;
        const [a, b] = vp.convertToViewportPoint(it.transform[4], it.transform[5]);
        if (a >= x0 - 2 && a <= x1 + 2 && b >= y0 - 2 && b <= y1 + 4) hits.push({ a, b, s: it.str });
      }
      hits.sort((p, q) => (Math.abs(p.b - q.b) > 3 ? p.b - q.b : p.a - q.a));
      return hits.map((x) => x.s.trim()).join(" ").replace(/\s+/g, " ").slice(0, 1000);
    } catch { return ""; }
  }
  async function newHighlight(rect) {
    const found = await wordsIn(rect);
    let overlay;
    const close = () => overlay.remove();
    const words = h("textarea", { rows: 3, style: "width:100%;max-width:none", placeholder: "The note's words (optional)" }, found);
    let category = "electrical";
    const kinds = h("div", { class: "row hl-kinds" }, HL_NAMES.map(([k, name]) => {
      const b = h("button", { class: k === category ? "on" : "", onclick: () => { category = k; kinds.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); } },
        h("span", { class: "hl-swatch", style: `background:${HL_COLOURS[k]}` }), name);
      return b;
    }));
    const save = h("button", { class: "primary", onclick: async () => {
      close();
      const row = { id: crypto.randomUUID(), job_id: jobId, page: state.page, rects: [rect], look: rect[3] - rect[1] > 24 ? "tint" : "highlight",
        category, words: words.value.trim(), source: "added", added_by: me, updated_by: me };
      hls.set(row.id, { ...row, deleted: false, updated_at: new Date().toISOString() }); paint();
      await saveHighlight("add highlight", row, null, { ...pick(row), deleted: false }, async () => {
        const { error } = await sb.from("highlights").insert(row); if (error) throw error;
      });
    } }, "Add highlight");
    overlay = h("div", { class: "modal", onpointerdown: (e) => { if (e.target === overlay) close(); } },
      h("div", { class: "card modal-card" },
        h("div", { class: "row", style: "justify-content:space-between" }, h("h2", { style: "margin:0" }, "New note highlight"),
          h("button", { class: "link", onclick: close }, "Close")),
        h("p", { class: "small muted", style: "margin:0" }, "What kind of note is it?"), kinds,
        h("label", {}, "Words of the note"), words,
        h("div", { class: "row" }, save, h("button", { onclick: close }, "Cancel"))));
    document.body.append(overlay);
  }
  const pick = (x) => ({ highlight_id: x.id, rects: x.rects, category: x.category, words: x.words, source: x.source });
  function removeHighlight(x) {
    state.hl = null;
    setHighlight(x.id, true, "remove highlight");
  }
  // Removed or back: one row, one correction (unless undoing), drawn at once.
  async function setHighlight(id, deleted, action) {
    const x = hls.get(id);
    if (!x) return;
    const was = !!x.deleted;
    Object.assign(x, { deleted, updated_by: me, updated_at: new Date().toISOString() }); paint();
    const write = async () => {
      const { error } = await sb.from("highlights").update({ deleted, updated_by: me, updated_at: x.updated_at }).eq("id", id);
      if (error) throw error;
    };
    if (!action) { try { await write(); } catch (e) { fail("Couldn't save that change", e); } return; }
    await saveHighlight(action, x, { ...pick(x), deleted: was }, deleted ? null : { ...pick(x), deleted: false }, write);
  }
  async function saveHighlight(action, x, before, after, write) {
    const batch = crypto.randomUUID();
    state.busy++; paintSaving();
    try {
      await write();
      const { error } = await sb.from("corrections").insert({ job_id: jobId, mark_id: null, batch, action, page: x.page,
        sheet: label(x.page), before, after, builder: job.builder });
      if (error) throw error;
      state.undo.push({ batch, hl: { id: x.id, deleted: !!before?.deleted || !before } });
      loadLog();
    } catch (e) { fail("Couldn't save that highlight; reload the page to see what was saved", e); }
    finally { state.busy--; paintSaving(); paintTools(); }
  }
  function retool(list, tool) {
    const changing = list.filter((m) => m.tool !== tool.subject);
    if (!changing.length) return;
    commit("change tool", changing.map((m) => ({ mark: m, after: { tool: tool.subject } })));
    toast(`${changing.length} mark${changing.length > 1 ? "s" : ""} changed to ${tool.subject}.`);
  }
  function remove(list) {
    commit("delete", list.map((m) => ({ mark: m, after: { deleted: true }, action: m.kind === "flag" ? "resolve flag" : "delete" })));
    list.forEach((m) => state.selected.delete(m.id));
    paint();
  }
  async function undo() {
    const last = state.undo.pop();
    if (!last) return;
    if (last.hl) {  // a highlight added (undo removes it) or removed (undo puts it back)
      await setHighlight(last.hl.id, last.hl.deleted, null);
      const { error } = await markUndone().eq("batch", last.batch);
      if (error) fail("Couldn't mark the change undone", error);
      toast("Undone."); loadLog(); return;
    }
    const back = last.changes.map((c) => ({ mark: c.mark, after: c.add ? { deleted: true } : restoreOf(c.before) }));
    await commit("undo", back, { record: false });
    const { error } = await markUndone().eq("batch", last.batch);
    if (error) fail("Couldn't mark the change undone", error);
    toast("Undone."); loadLog();
  }

  // Until the database has "undone_by" (and lets anyone listed undo), people can only undo their own changes.
  let undoByAnyone = true;
  const markUndone = () => sb.from("corrections").update(undoByAnyone ? { undone_at: new Date().toISOString(), undone_by: me } : { undone_at: new Date().toISOString() });
  // ---------- numbered marks (Lee): every mark and flag by its number; tap one to go to it ----------
  // Marks added in review have no run number: they show as "New" and sort last.
  function numberOf(m) { return /^A-/.test(m.ref || "") ? "New" : (m.ref || "?"); }
  let listScope = "sheet";
  const listFind = h("input", { type: "search", placeholder: "Find M144, RC, Pendant, flag…", style: "width:100%;max-width:none" });
  const listRows = h("div", { class: "num-list" });
  // Pick tags to list only the marks that carry all of them; "No tag" lists the marks without any (Lee, 2026-12-22).
  const NO_TAG = "";
  let listTags = new Set();
  const listTagBar = h("div", { class: "tag-chips", role: "group", "aria-label": "Filter by tag" });
  const hasTags = (m) => !listTags.size || (m.kind === "mark" && (listTags.has(NO_TAG) ? !(m.conditions || []).length : [...listTags].every((c) => (m.conditions || []).includes(c))));
  function pickTag(c) {
    if (c === null) listTags = new Set();
    else if (listTags.has(c)) listTags.delete(c);
    else { if (c === NO_TAG) listTags.clear(); else listTags.delete(NO_TAG); listTags.add(c); }
    paintMarkList();
  }
  const listScopeBtn = h("button", { class: "small", onclick: () => { listScope = listScope === "sheet" ? "job" : "sheet"; paintMarkList(); } });
  listFind.addEventListener("input", () => paintMarkList());
  listBox.append(h("div", { class: "row", style: "justify-content:space-between" }, h("h2", { style: "margin:0" }, "Numbered marks"), listScopeBtn),
    h("p", { class: "small muted", style: "margin:4px 0 8px" }, "Tap a mark or flag to go to it on the sheet. The Numbers button shows these numbers on the sheet."),
    listFind, listTagBar, listRows);
  function paintMarkList() {
    listScopeBtn.textContent = listScope === "sheet" ? "Show whole job" : "Show this sheet only";
    const q = listFind.value.trim().toLowerCase();
    const all = [...marks.values()].filter((m) => !m.deleted && (listScope === "job" || m.page === state.page));
    const kinds = [...new Set([...CONDITIONS.map((c) => c.condition), ...all.flatMap((m) => m.conditions || [])])];
    const chip = (c, name, n) => h("button", { class: "tag-chip" + ((c === null ? !listTags.size : listTags.has(c)) ? " on" : ""),
      "aria-pressed": String(c === null ? !listTags.size : listTags.has(c)), onclick: () => pickTag(c) }, name, h("b", {}, String(n)));
    listTagBar.replaceChildren(chip(null, "All", all.length),
      ...kinds.map((c) => [c, all.filter((m) => (m.conditions || []).includes(c)).length]).filter(([c, n]) => n || listTags.has(c)).map(([c, n]) => chip(c, c, n)),
      chip(NO_TAG, "no tag", all.filter((m) => m.kind === "mark" && !(m.conditions || []).length).length));
    const hits = all.filter((m) => {
      if (!hasTags(m)) return false;
      if (!q) return true;
      const t = m.kind === "flag" ? tools.get("Flag") : tools.get(m.tool);
      return numberOf(m).toLowerCase() === q || numberOf(m).toLowerCase().startsWith(q) || (t?.code || "").toLowerCase() === q || (m.conditions || []).some((c) => c.toLowerCase().includes(q)) ||
        (m.tool || "").toLowerCase().includes(q) || (m.kind === "flag" && ("flag".startsWith(q) || (m.text || "").toLowerCase().includes(q)));
    }).sort((a, b) => a.page - b.page || (a.kind === "flag") - (b.kind === "flag") || (/^A-/.test(a.ref) - /^A-/.test(b.ref)) ||
      String(a.ref).localeCompare(String(b.ref), undefined, { numeric: true }));
    const shown = hits.slice(0, 300);
    const here = hits.filter((m) => m.page === state.page);
    if (listTags.size) listTagBar.append(h("div", { class: "row small", style: "width:100%" },
      h("span", {}, `${hits.length} mark${hits.length === 1 ? "" : "s"}${listTags.size > 1 ? " with all of these tags" : ""}`),
      here.length ? h("button", { class: "link", onclick: () => { state.selected = new Set(here.map((m) => m.id)); setFilter(null); viewer.scrollIntoView({ behavior: "smooth", block: "start" }); } }, `Select ${here.length === 1 ? "it" : `these ${here.length}`} on the sheet`) : ""));
    listRows.replaceChildren(...shown.map((m) => {
      const t = m.kind === "flag" ? tools.get("Flag") : tools.get(m.tool);
      return h("button", { class: "num-row" + (state.selected.has(m.id) ? " on" : ""), onclick: () => { showMark(m); viewer.scrollIntoView({ behavior: "smooth", block: "start" }); } },
        h("b", { class: "num" }, numberOf(m)), t ? toolIcon(t, 16) : "", h("span", { class: "num-code" }, m.kind === "flag" ? "" : (t?.code || "")),
        h("span", { class: "num-name" }, m.kind === "flag" ? (m.text || "Flag") : m.tool),
        ...(m.conditions || []).map((c) => h("span", { class: "tag-badge" }, c)),
        listScope === "job" ? h("span", { class: "muted" }, `sheet ${m.sheet || label(m.page)}`) : "");
    }), ...(hits.length > shown.length ? [h("p", { class: "small muted" }, `Showing 300 of ${hits.length}. Type a number or name to narrow.`)] : []),
      ...(hits.length ? [] : [h("p", { class: "small muted" }, all.length ? "Nothing matches." : "No marks on this sheet.")]));
  }

  // ---------- the change log (Lee): every change on this job, who made it, and undo for one or several ----------
  let log = [];               // correction rows, newest first
  const logPicked = new Set(); // batches ticked for undo
  let logOpen = false;        // collapsed until tapped (Lee, 2026-12-21)
  async function loadLog() {
    const { data, error } = await sb.from("corrections").select("*").eq("job_id", jobId).order("made_at", { ascending: false }).limit(1000);
    if (error) { logBox.replaceChildren(h("p", { class: "small muted" }, "Couldn't load the list of changes.")); return; }
    log = data || [];
    if (log.length) undoByAnyone = "undone_by" in log[0];
    paintLog();
  }
  const ACTION_WORDS = { add: "Added", delete: "Deleted", "resolve flag": "Resolved", move: "Moved", "change tool": "Changed" };
  function describe(rows) {
    const r = rows[0], n = rows.length;
    if (r.action === "add highlight" || r.action === "remove highlight") {
      const x = r.after || r.before || {};
      const kind = (HL_NAMES.find(([k]) => k === x.category) || [0, x.category || ""])[1].toLowerCase();
      const what = `${kind} highlight${x.words ? `: "${x.words.slice(0, 40)}${x.words.length > 40 ? "…" : ""}"` : ""}`;
      const a = /^[aeiou]/.test(what) ? "an" : "a";
      return r.action === "add highlight" ? `Added ${a} ${what}` : `Removed ${a} ${what}`;
    }
    if (r.action === "change conditions") {
      const added = new Set(), removed = new Set();
      for (const x of rows) {
        const b = x.before?.conditions || [], a = x.after?.conditions || [];
        a.filter((c) => !b.includes(c)).forEach((c) => added.add(tagOf(c)));
        b.filter((c) => !a.includes(c)).forEach((c) => removed.add(tagOf(c)));
      }
      const what = n > 1 ? `${n} marks` : (r.after?.tool || r.before?.tool || "a mark");
      return [added.size ? `Tagged ${what} ${[...added].join(", ")}` : "", removed.size ? `${added.size ? "; removed" : `Removed`} ${[...removed].join(", ")}${added.size ? "" : ` from ${what}`}` : ""].join("") || `Changed tags on ${what}`;
    }
    const what = (x) => (x.before?.tool || x.after?.tool || "mark");
    if (r.action === "edit flag") {
      const t = r.after?.text || "";
      return `Edited a flag: "${t.slice(0, 50)}${t.length > 50 ? "…" : ""}"`;
    }
    if (r.action === "change tool") {
      const from = [...new Set(rows.map((x) => x.before?.tool))].join(", ");
      return `Changed ${n > 1 ? n + " marks" : "a mark"} from ${from} to ${r.after?.tool}`;
    }
    const kinds = [...new Set(rows.map(what))];
    if (r.action === "add" && rows.every((x) => x.after?.tool === "Flag")) return n > 1 ? `Added ${n} flags` : "Added a flag";
    const noun = r.action === "resolve flag" ? (n > 1 ? `${n} flags` : "a flag") : n > 1 ? `${n} marks (${kinds.join(", ")})` : kinds[0];
    return `${ACTION_WORDS[r.action] || r.action} ${noun}`;
  }
  const when = (t) => new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  function paintLog() {
    const batches = groupBy(log, (r) => r.batch);  // newest first, as loaded
    for (const b of [...logPicked]) if (!batches.some((g) => g[0].batch === b && !g[0].undone_at)) logPicked.delete(b);
    const undoPicked = h("button", { class: "primary", disabled: !logPicked.size, onclick: () => undoBatches([...logPicked]) },
      logPicked.size ? `Undo ${logPicked.size} picked` : "Undo picked");
    const open = batches.filter((g) => !g[0].undone_at && (undoByAnyone || g[0].made_by === me));
    const allBox = h("input", { type: "checkbox", title: "Pick every change that can be undone", checked: open.length > 0 && open.every((g) => logPicked.has(g[0].batch)),
      onchange: (e) => { open.forEach((g) => e.target.checked ? logPicked.add(g[0].batch) : logPicked.delete(g[0].batch)); paintLog(); } });
    const head = h("button", { class: "rv-fold", "aria-expanded": String(logOpen), onclick: () => { logOpen = !logOpen; paintLog(); } },
      h("span", { class: "rv-fold-arrow" }, logOpen ? "▾" : "▸"), h("h2", { style: "margin:0" }, `Changes on this job (${batches.length})`));
    if (!logOpen) { logBox.replaceChildren(h("div", { class: "row", style: "justify-content:space-between" }, head)); return; }
    logBox.replaceChildren(
      h("div", { class: "row", style: "justify-content:space-between" }, head, undoPicked),
      h("p", { class: "small muted", style: "margin:4px 0 8px" }, "Newest first. Tick changes to undo several at once; tap a change to see it on the sheet."),
      batches.length ? h("table", { class: "log small" }, h("thead", {}, h("tr", {}, h("th", {}, allBox), h("th", {}, "Change, who and when"), h("th", {}, ""))),
        h("tbody", {}, batches.map((g) => {
          const r = g[0], undone = !!r.undone_at, mine = undoByAnyone || r.made_by === me;
          const sheets = [...new Set(g.map((x) => x.sheet || label(x.page)))].join(", ");
          return h("tr", { class: undone ? "off" : "" },
            h("td", {}, undone || !mine ? "" : h("input", { type: "checkbox", checked: logPicked.has(r.batch), onchange: (e) => { e.target.checked ? logPicked.add(r.batch) : logPicked.delete(r.batch); paintLog(); } })),
            h("td", {}, h("a", { href: "#", onclick: (e) => { e.preventDefault(); showChange(g); } }, describe(g)),
              r.test ? h("span", { class: "pill", style: "margin-left:6px" }, "tryout") : null,
              h("div", { class: "muted" }, `${(r.made_by || "").split("@")[0]} · ${when(r.made_at)} · sheet ${sheets}`),
              undone ? h("div", { class: "muted" }, `Undone${r.undone_by ? " by " + r.undone_by.split("@")[0] : ""} · ${when(r.undone_at)}`) : null),
            h("td", { style: "text-align:right" }, undone || !mine ? "" : h("button", { class: "small", onclick: () => undoBatches([r.batch]) }, "Undo")));
        }))) : h("p", { class: "small muted" }, "No changes yet."));
  }
  async function showChange(rows) {
    const page = rows[0].page;
    if (page !== state.page) await openPage(page);
    const hid = (rows[0].after || rows[0].before)?.highlight_id;
    state.hl = hid && hls.get(hid) && !hls.get(hid).deleted ? hid : null;
    state.selected = new Set(rows.map((r) => r.mark_id).filter((id) => marks.get(id) && !marks.get(id).deleted && marks.get(id).page === page));
    paint(); viewer.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  // Undo whole changes (batches), newest first. A mark changed again since is left alone and counted.
  async function undoBatches(ids) {
    const rows = log.filter((r) => ids.includes(r.batch) && !r.undone_at).sort((a, b) => (a.made_at < b.made_at ? 1 : -1));
    const back = [], skipped = [], seen = new Set();
    for (const r of rows.filter((r) => r.action.endsWith("highlight"))) {
      const id = (r.after || r.before)?.highlight_id, x = id && hls.get(id);
      if (!x) { skipped.push(r); continue; }
      await setHighlight(id, r.action === "add highlight", null);
    }
    for (const r of rows.filter((r) => !r.action.endsWith("highlight"))) {
      const m = marks.get(r.mark_id);
      if (!m || seen.has(m.id)) { if (!m) skipped.push(r); continue; }
      const now = snap(m);
      const same = r.after ? (!now.deleted && now.tool === r.after.tool && Math.abs(now.x - r.after.x) < 0.2 && Math.abs(now.y - r.after.y) < 0.2 &&
        (!Array.isArray(r.after.conditions) || sameList(now.conditions, r.after.conditions)) &&
        (typeof r.after.text !== "string" || now.text === r.after.text)) : now.deleted;
      if (!same) { skipped.push(r); continue; }
      seen.add(m.id);
      back.push({ mark: m, after: r.action === "add" || !r.before ? { deleted: true } : restoreOf(r.before) });
    }
    if (back.length) await commit("undo", back, { record: false });
    const { error } = await markUndone().in("batch", ids);
    if (error) fail("Couldn't mark the changes undone", error);
    state.undo = state.undo.filter((u) => !ids.includes(u.batch));
    ids.forEach((b) => logPicked.delete(b));
    toast(`Undid ${ids.length} change${ids.length > 1 ? "s" : ""}.` + (skipped.length ? ` ${skipped.length} mark${skipped.length > 1 ? "s were" : " was"} changed again since and left as is.` : ""));
    paintTools(); loadLog();
  }
  const round1 = (v) => Math.round(v * 10) / 10;

  // A small picture of the spot (from the sheet already drawn on screen) for each correction, for learning later.
  function savePictures(rows, done) {
    const base = state.base; const k = state.baseScale;
    if (!base) return;
    rows.forEach((row, i) => {
      const c = done[i]; const at = c.before && !c.add ? c.before : snap(c.mark);
      if (c.mark.page !== state.page) return;
      const side = Math.round(PICTURE_POINTS * k);
      const cv = document.createElement("canvas"); cv.width = side; cv.height = side;
      const g = cv.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, side, side);
      g.drawImage(base, Math.round((at.x - PICTURE_POINTS / 2) * k), Math.round((at.y - PICTURE_POINTS / 2) * k), side, side, 0, 0, side, side);
      cv.toBlob(async (blob) => {
        if (!blob) return;
        const { error } = await sb.storage.from(ctx.BUCKET).upload(row.picture, blob, { contentType: "image/jpeg", upsert: false });
        if (error) console.warn("picture", error.message);
      }, "image/jpeg", 0.8);
    });
  }

  // ---------- pointer: pick, move, box, pan, add ----------
  const toSheet = (ev) => {
    const r = viewer.getBoundingClientRect(); const { s, tx, ty } = state.view;
    return { x: (ev.clientX - r.left - tx) / s, y: (ev.clientY - r.top - ty) / s };
  };
  let drag = null;
  const touches = new Map(); // pointer id -> last spot, for two-finger pinch on a phone or tablet
  const pinchStart = () => {
    const [a, b] = [...touches.values()];
    return { kind: "pinch", dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, view: { ...state.view } };
  };
  viewer.addEventListener("pointerdown", (ev) => {
    if (ev.button === 2) return;
    if (ev.pointerType === "touch") {
      touches.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      viewer.setPointerCapture(ev.pointerId);
      if (touches.size >= 2) { // a second finger: zoom, and undo any move the first finger started
        if (drag?.kind === "move") { drag.start.forEach((p) => { p.m.x = p.x; p.m.y = p.y; }); paint(); }
        band.hidden = true;
        drag = pinchStart(); ev.preventDefault(); return;
      }
    }
    viewer.focus();
    const g = ev.target.closest?.("g.mk");
    const at = toSheet(ev);
    const pan = ev.button === 1 || spaceDown;
    if (pan) { drag = { kind: "pan", x: ev.clientX, y: ev.clientY, view: { ...state.view } }; }
    else if (state.adding || state.copying) { drag = { kind: "add", x: ev.clientX, y: ev.clientY, at }; }
    else if (state.hlMode) { drag = { kind: "hlbox", x: ev.clientX, y: ev.clientY, at }; }
    else if (g) {
      const id = g.dataset.id;
      if (state.multi && !(ev.shiftKey || ev.ctrlKey || ev.metaKey)) {
        drag = { kind: "pan", x: ev.clientX, y: ev.clientY, view: { ...state.view }, click: true, toggle: id };
        viewer.setPointerCapture(ev.pointerId); ev.preventDefault(); return;
      }
      if (ev.shiftKey || ev.ctrlKey || ev.metaKey) {
        if (state.selected.has(id)) state.selected.delete(id); else state.selected.add(id);
        paint(); return;
      }
      if (!state.selected.has(id)) { state.selected = new Set([id]); paint(); }
      drag = { kind: "move", x: ev.clientX, y: ev.clientY, at, start: [...state.selected].map((k) => marks.get(k)).filter(Boolean).map((m) => ({ m, x: Number(m.x), y: Number(m.y) })) };
    } else if (ev.shiftKey || state.boxMode) { drag = { kind: "box", x: ev.clientX, y: ev.clientY, at, add: ev.shiftKey && !state.boxMode ? new Set(state.selected) : new Set(ev.shiftKey ? state.selected : []) }; }
    else { drag = { kind: "pan", x: ev.clientX, y: ev.clientY, view: { ...state.view }, click: true, hl: ev.target.closest?.("g.hl")?.dataset.hl }; }
    viewer.setPointerCapture(ev.pointerId);
    ev.preventDefault();
  });
  viewer.addEventListener("pointermove", (ev) => {
    if (touches.has(ev.pointerId)) touches.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (drag?.kind === "pinch") {
      if (touches.size < 2) return;
      const [a, b] = [...touches.values()];
      const r = viewer.getBoundingClientRect();
      const { s, tx, ty } = drag.view;
      const s2 = Math.min(16, Math.max(0.05, s * Math.hypot(a.x - b.x, a.y - b.y) / drag.dist));
      const mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
      const ox = drag.mx - r.left, oy = drag.my - r.top;
      state.view = { s: s2, tx: mx - ((ox - tx) * s2) / s, ty: my - ((oy - ty) * s2) / s };
      applyView(); return;
    }
    if (!drag) return;
    const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
    if (Math.hypot(dx, dy) > 3) drag.moved = true;
    if (drag.kind === "pan") {
      state.view = { ...drag.view, tx: drag.view.tx + dx, ty: drag.view.ty + dy }; applyView();
    } else if (drag.kind === "move" && drag.moved) {
      const s = state.view.s;
      // One mark is saved where it's dropped, so its drawn shift becomes part of the move. Several keep their saved
      // spacing: each saved spot moves by the drag alone.
      for (const p of drag.start) {
        const sp = spots.get(p.m.id), one = drag.start.length === 1, sx = sp?.dx || 0, sy = sp?.dy || 0;
        p.m.x = round1(p.x + (one ? sx : 0) + dx / s); p.m.y = round1(p.y + (one ? sy : 0) + dy / s);
        layer.querySelector(`g[data-id="${p.m.id}"]`)?.setAttribute("transform", `translate(${p.m.x + (one ? 0 : sx)} ${p.m.y + (one ? 0 : sy)})`);
      }
    } else if (drag.kind === "box" || drag.kind === "hlbox") {
      const r = viewer.getBoundingClientRect();
      Object.assign(band.style, { left: `${Math.min(drag.x, ev.clientX) - r.left}px`, top: `${Math.min(drag.y, ev.clientY) - r.top}px`,
        width: `${Math.abs(dx)}px`, height: `${Math.abs(dy)}px` });
      band.hidden = false;
    }
  });
  const lift = (ev) => {
    touches.delete(ev.pointerId);
    if (drag?.kind === "pinch") { if (!touches.size) drag = null; return true; }
    return false;
  };
  viewer.addEventListener("pointercancel", (ev) => { lift(ev); if (drag?.kind !== "pinch") { drag = null; band.hidden = true; } });
  viewer.addEventListener("pointerup", (ev) => {
    if (lift(ev)) return;
    const d = drag; drag = null;
    if (!d) return;
    if (d.kind === "pan" && d.click && !d.moved && d.hl && !d.toggle) {  // a tap on a highlight picks it
      state.selected.clear(); state.hl = d.hl; paint(); return;
    }
    if (d.kind === "pan" && d.click && !d.moved && state.hl) { state.hl = null; paint(); }
    if (d.kind === "hlbox") {
      band.hidden = true;
      const b = toSheet(ev);
      const r = [Math.min(d.at.x, b.x), Math.min(d.at.y, b.y), Math.max(d.at.x, b.x), Math.max(d.at.y, b.y)].map(round1);
      if (r[2] - r[0] < 4 || r[3] - r[1] < 2) { toast("Drag a box over the note's words to highlight it."); return; }
      newHighlight(r);
      return;
    }
    if (d.kind === "pan" && d.click && !d.moved && d.toggle) {
      if (state.selected.has(d.toggle)) state.selected.delete(d.toggle); else state.selected.add(d.toggle);
      paint();
    } else if (d.kind === "pan" && d.click && !d.moved && state.selected.size && !state.multi) { state.selected.clear(); paint(); }
    if (d.kind === "add" && !d.moved) { if (state.copying) copyAt(d.at.x, d.at.y); else addAt(d.at.x, d.at.y); }
    if (d.kind === "move" && d.moved) {
      const moved = d.start.map((p) => ({ mark: p.m, after: { x: p.m.x, y: p.m.y } }));
      d.start.forEach((p) => { p.m.x = p.x; p.m.y = p.y; }); // commit records "before" from these
      commit("move", moved);
    }
    if (d.kind === "box") {
      band.hidden = true;
      const b = toSheet(ev);
      const [x0, x1] = [Math.min(d.at.x, b.x), Math.max(d.at.x, b.x)], [y0, y1] = [Math.min(d.at.y, b.y), Math.max(d.at.y, b.y)];
      const inside = shown().filter((m) => { const c = drawnAt(m); return c.x >= x0 && c.x <= x1 && c.y >= y0 && c.y <= y1; }).map((m) => m.id);
      state.selected = new Set([...d.add, ...inside]);
      paint();
    }
  });
  viewer.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    const r = viewer.getBoundingClientRect();
    const mouseLike = ev.ctrlKey || ev.deltaMode === 1 || (Math.abs(ev.deltaY) >= 50 && ev.deltaX === 0 && Number.isInteger(ev.deltaY));
    if (!mouseLike) { // a trackpad's two-finger scroll moves the sheet; a pinch (ctrlKey) zooms
      state.view = { ...state.view, tx: state.view.tx - ev.deltaX, ty: state.view.ty - ev.deltaY }; applyView(); return;
    }
    const { s, tx, ty } = state.view;
    const f = Math.exp(-ev.deltaY * (ev.deltaMode === 1 ? 0.05 : ev.ctrlKey ? 0.01 : 0.0015));
    const s2 = Math.min(16, Math.max(0.05, s * f));
    const px = ev.clientX - r.left, py = ev.clientY - r.top;
    state.view = { s: s2, tx: px - ((px - tx) * s2) / s, ty: py - ((py - ty) * s2) / s };
    applyView();
  }, { passive: false });
  let spaceDown = false;
  viewer.addEventListener("keydown", (ev) => {
    if (ev.target !== viewer) return;
    if (ev.key === " ") { spaceDown = true; ev.preventDefault(); }
    if (ev.key === "Escape") { state.adding = null; state.copying = null; state.selected.clear(); state.boxMode = false; state.multi = false; state.hlMode = false; state.hl = null; paint(); paintTools(); }
    if ((ev.key === "Delete" || ev.key === "Backspace") && state.selected.size) { ev.preventDefault(); remove([...state.selected].map((k) => marks.get(k)).filter(Boolean)); }
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "z") { ev.preventDefault(); undo(); }
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "a") { ev.preventDefault(); state.selected = new Set(shown().map((m) => m.id)); paint(); }
    if (ev.key.toLowerCase() === "c" && !ev.ctrlKey && !ev.metaKey && state.selected.size) {
      const list = [...state.selected].map((k) => marks.get(k)).filter((m) => m && m.kind === "mark");
      if (list.length) pickTool(`Change ${list.length} mark${list.length > 1 ? "s" : ""} to…`, (tool) => retool(list, tool));
    }
    if (ev.key === "ArrowRight" && ev.altKey) stepPage(1);
    if (ev.key === "ArrowLeft" && ev.altKey) stepPage(-1);
  });
  viewer.addEventListener("keyup", (ev) => { if (ev.key === " ") spaceDown = false; });
  window.addEventListener("resize", () => { if (document.body.contains(viewer)) applyView(); });

  // ---------- two people on one job: live changes and who's here ----------
  // A channel left from an earlier opening of this job would be handed back already subscribed: drop it first.
  for (const old of sb.getChannels?.() || []) if (old.topic === `realtime:review-${jobId}`) await sb.removeChannel(old);
  if (!document.body.contains(viewer)) return;  // another screen took over while waiting
  const channel = sb.channel(`review-${jobId}`, { config: { presence: { key: me } } });
  let heard = 0, heardTimer = null;
  channel.on("postgres_changes", { event: "*", schema: "takeoff", table: "marks", filter: `job_id=eq.${jobId}` }, (msg) => {
    const row = msg.new;
    if (!row?.id) return;
    const had = marks.get(row.id);
    if (had && had.updated_at === row.updated_at && had.tool === row.tool && Number(had.x) === Number(row.x) && Number(had.y) === Number(row.y) && had.deleted === row.deleted && sameList(had.conditions, row.conditions) && (had.text || "") === (row.text || "")) return;
    if (drag?.kind === "move" && drag.start.some((p) => p.m.id === row.id)) return;
    if (had) Object.assign(had, row); else marks.set(row.id, row);
    if (row.updated_by !== me && row.updated_by !== "run") {
      heard++; clearTimeout(heardTimer);
      heardTimer = setTimeout(() => { toast(`${row.updated_by} changed ${heard} mark${heard > 1 ? "s" : ""}.`); heard = 0; loadLog(); }, 800);
    }
    if (row.page === state.page) paint(); else paintSide();
  });
  channel.on("postgres_changes", { event: "*", schema: "takeoff", table: "highlights", filter: `job_id=eq.${jobId}` }, (msg) => {
    const row = msg.new;
    if (!row?.id) return;
    const had = hls.get(row.id);
    if (had && had.deleted === row.deleted && had.updated_at === row.updated_at) return;
    hls.set(row.id, { ...(had || {}), ...row });
    if (row.updated_by !== me) loadLog();
    if (row.page === state.page) paint();
  });
  channel.on("presence", { event: "sync" }, () => {
    const others = Object.keys(channel.presenceState()).filter((k) => k !== me);
    people.textContent = others.length ? `Also here: ${others.join(", ")}` : "";
  });
  channel.subscribe((status) => { if (status === "SUBSCRIBED") channel.track({ at: Date.now() }); });
  let left = false;
  ctx.onLeave(() => { left = true; sb.removeChannel(channel); main.classList.remove("wide"); });

  // ---------- done reviewing: score and suggested rules ----------
  function showReview(r) {
    if (!r) { doneNote.hidden = true; return; }
    const busy = ["queued", "working"].includes(r.status);
    doneNote.replaceChildren(busy ? "Scoring this review and asking Claude for rules (about a minute)…" :
      r.status === "failed" ? `Couldn't score this review: ${r.message || ""}` : `Reviewed ${new Date(r.done_at).toLocaleDateString()} by ${r.done_by.split("@")[0]}. ${r.message || ""} `,
      !busy && r.status !== "failed" ? (r.suggested ? "Its suggested rules are beside the sheet, under Suggested rules. " : "") : "",
      !busy && r.status !== "failed" ? h("a", { href: "#/learning" }, "Learning page") : "");
    doneNote.hidden = false;
  }
  async function lastReview() {
    const { data, error } = await sb.from("reviews").select("*").eq("job_id", jobId).order("id", { ascending: false }).limit(1);
    if (error) throw error;
    return data[0] || null;
  }
  async function doneReviewing() {
    doneBtn.disabled = true;
    try {
      const out = await invoke("review-step", { job_id: jobId, step: "done" });
      for (let i = 0; i < 90 && !left; i++) {
        const r = await lastReview();
        showReview(r);
        if (r && r.id === out.review_id && !["queued", "working"].includes(r.status)) { teachSugg.load().catch(() => {}); break; }
        await new Promise((res) => setTimeout(res, 4000));
      }
    } catch (e) { fail("Done reviewing", e); }
    doneBtn.disabled = false;
  }
  lastReview().then(showReview).catch((e) => console.warn("review", e));
  teachSugg.load().catch((e) => console.warn("suggested rules", e));

  // ---------- the edited PDF ----------
  async function saveEdited() {
    dlBtn.disabled = true;
    const ask = await askSave({ sb, h, toast }, job).catch((e) => { fail("Save", e); return null; });
    if (!ask) { dlBtn.disabled = false; return; }
    const { choice, to } = ask;  // which pages, and to the job in Drive or as a download
    try {
      const fresh = await sb.from("jobs").select("edit_status,edited_at,edited_outputs,edit_message").eq("id", jobId).maybeSingle();
      if (fresh.error) throw fresh.error;
      job = { ...job, ...fresh.data };
      const last = [...marks.values(), ...hls.values()].reduce((a, m) => (m.updated_at > a ? m.updated_at : a), "");
      // An edited PDF drawn before page choices (2026-12-21) has only the ticked sheets and uneven sizes, and one
      // with a lower LAYOUT has an older look: draw it again.
      const had = await pageList(sb, ctx.BUCKET, jobId, "edited");
      const upToDate = had && (had.layout || 1) >= LAYOUT && job.edit_status === "ready" && job.edited_outputs && job.edited_at && new Date(job.edited_at) >= new Date(last);
      if (!upToDate) {
        const was = job.edited_at;  // wait for a new drawing, not the one already there
        if (!["queued", "drawing"].includes(job.edit_status)) await invoke("review-step", { job_id: jobId, step: "redraw" });
        dlMsg.textContent = "Drawing the edited PDF on GitHub (about a minute)…";
        for (let i = 0; i < 90; i++) {
          await new Promise((r) => setTimeout(r, 4000));
          const p = await sb.from("jobs").select("edit_status,edited_at,edited_outputs,edit_message").eq("id", jobId).maybeSingle();
          if (p.error) throw p.error;
          job = { ...job, ...p.data };
          if (job.edit_status === "failed") throw new Error(job.edit_message || "The edited PDF couldn't be drawn.");
          if (job.edit_status === "ready" && job.edited_at && job.edited_at !== was && new Date(job.edited_at) >= new Date(last)) break;
        }
        if (job.edit_status !== "ready") throw new Error("It's taking longer than usual; try the button again in a minute.");
      }
      dlMsg.textContent = to === "drive" ? "Sending to Drive…" : "Downloading…";
      const [parts, list] = await Promise.all([fetchParts(job.edited_outputs), pageList(sb, ctx.BUCKET, jobId, "edited")]);
      const { bytes } = await pickPages(parts, list, choice, joinPdfs);
      const name = `${job.plan_name.replace(/\.pdf$/i, "")} - edited${list ? CHOICE_WORD[choice] : ""} ${localDate()}.pdf`;
      if (to === "drive") await saveToDrive({ sb, toast }, job, bytes, name);
      else savePdf(bytes, name);
      dlMsg.textContent = "";
    } catch (e) { dlMsg.textContent = ""; fail("Edited PDF", e); }
    dlBtn.disabled = false;
  }

  paintTools(); paintSaving(); loadLog();
  await openPage(state.page);

  // ---------- marks not loaded yet ----------
  async function showLoading() {
    const msg = h("p", {}, job.marks_status === "failed" ? `Loading the marks failed: ${job.edit_message || ""}` : job.marks_status === "loading"
      ? "Loading this job's marks for editing on GitHub (about a minute)…" : "This job's marks aren't loaded for editing yet.");
    const go = h("button", { class: "primary", hidden: job.marks_status === "loading" }, "Load marks for editing");
    go.addEventListener("click", async () => {
      go.disabled = true;
      try { await invoke("review-step", { job_id: jobId, step: "load" }); ctx.reload(); } catch (e) { fail("Couldn't start loading", e); go.disabled = false; }
    });
    main.replaceChildren(h("div", { class: "card" }, h("h1", {}, job.plan_name), msg, go,
      h("p", {}, h("a", { href: `#/job/${jobId}` }, "← Back to the job"))));
    if (job.marks_status === "loading") ctx.poll(async () => {
      const p = await sb.from("jobs").select("marks_status").eq("id", jobId).maybeSingle();
      if (p.data && p.data.marks_status !== "loading") ctx.reload();
    });
  }
}
