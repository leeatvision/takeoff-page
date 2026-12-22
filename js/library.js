// The marks library (Lee, 2026-12-19): every mark the takeoff can put on a sheet (Supabase takeoff.tools), with its
// look, code and family. Listed people add marks, change a mark's look, code or family, rename it, and remove it.
// Removing keeps the row with status "removed": runs stop using it and old marks keep their look. No two marks
// share a look or a code (ADR 0044), so every mark stays readable on the sheet. Flag and Condition belong to the
// engine: their look can change, but they can't be renamed or removed.
import { toolIcon } from "./review.js?v=20261222225624";

const SHAPES = ["circle", "square", "diamond", "triangle", "triangle down", "pentagon", "hexagon", "octagon", "star", "plus"];
const LINES = ["solid", "dashed"];
const FILLS = ["hollow", "tinted", "hatched"];  // hatched: diagonal lines inside (Lee, 2026-12-21)
const ENGINE = ["Flag", "Condition"];

const toHex = (c) => "#" + String(c || "0 0 0").split(/\s+/).map((v) => Math.round(255 * (Number(v) || 0)).toString(16).padStart(2, "0")).join("");
const fromHex = (h) => [1, 3, 5].map((i) => +(parseInt(h.slice(i, i + 2), 16) / 255).toFixed(2)).map((v) => String(v)).join(" ");
const lookKey = (t) => [t.shape, t.line || "solid", t.fill || "hollow", toHex(t.colour)].join("|");

export async function showLibrary(ctx) {
  const { sb, h, toast, fail, main } = ctx;
  main.classList.remove("wide");
  let tools = [];
  let showRemoved = false;
  // Condition tags (Lee, 2026-12-22): the list people pick from on marks and that runs use, kept in the settings row
  // "conditions" as {condition, tag, means}. The name is what marks store, so it can't change once made; the
  // printed tag and its meaning can. Removing a tag takes it off the list; marks that have it keep it.
  let tags = [];
  const tagList = h("div");
  const tagCard = h("div", { class: "card" },
    h("div", { class: "row", style: "justify-content:space-between" }, h("h2", { style: "margin:0" }, "Tags"),
      h("button", { class: "primary", onclick: () => editTag(null) }, "+ Add a tag")),
    h("p", { class: "small muted" }, "Conditions you can put on marks in review, such as a high ceiling. Each prints under its mark and gets its own subtotal. Runs use this list and its meanings to tag marks themselves."),
    tagList);
  const search = h("input", { type: "text", placeholder: "Find a mark by name, code or family…" });
  const list = h("div");
  const addBtn = h("button", { class: "primary", onclick: () => edit(null) }, "+ Add a mark");
  const removedBox = h("input", { type: "checkbox", onchange: (e) => { showRemoved = e.target.checked; paint(); } });
  main.replaceChildren(h("div", { class: "card" },
    h("div", { class: "row", style: "justify-content:space-between" }, h("h1", {}, "Marks library"), addBtn),
    h("p", { class: "small muted" }, "Every mark a takeoff can put on a sheet: its look, code and family. Changes apply to the next run and to the review screen right away. Removing a mark stops runs using it; marks already on jobs keep it. Renaming renames it on every job."),
    h("div", { class: "row" }, search, h("label", { class: "tick", style: "margin:0" }, removedBox, " Show removed marks"))),
  h("div", { class: "card" }, list), tagCard);
  search.addEventListener("input", () => paint());

  async function load() {
    const { data, error } = await sb.from("tools").select("*").order("added_at").order("subject");
    if (error) throw error;
    tools = data.filter((t) => t.shape !== "Revu-made");
    paint();
  }
  function paint() {
    const q = search.value.trim().toLowerCase();
    const hits = tools.filter((t) => (showRemoved || t.status === "active") &&
      (!q || t.subject.toLowerCase().includes(q) || t.code.toLowerCase().startsWith(q) || t.family.toLowerCase().includes(q)));
    const fams = [...new Set(hits.map((t) => t.family))];
    list.replaceChildren(...(fams.length ? fams.map((f) => h("div", { class: "lib-fam" }, h("h2", {}, f),
      h("table", { class: "lib" }, h("thead", {}, h("tr", {}, ["", "Code", "Name", "Look", "Size", "Added", ""].map((x, i) => h("th", { class: i >= 3 && i <= 5 ? "wide-only" : "" }, x)))),
        h("tbody", {}, hits.filter((t) => t.family === f).map((t) => h("tr", { class: t.status === "active" ? "" : "off", style: "cursor:pointer", onclick: () => edit(t) },
          h("td", {}, toolIcon(t, 22)), h("td", { class: "code" }, t.code), h("td", {}, t.subject, t.status === "active" ? "" : h("span", { class: "pill", style: "margin-left:8px" }, "removed")),
          h("td", { class: "small muted wide-only" }, `${t.shape}, ${t.line || "solid"}, ${t.fill || "hollow"}`),
          h("td", { class: "small wide-only" }, String(t.size)), h("td", { class: "small muted wide-only" }, t.source || ""),
          h("td", { class: "lib-edit" }, h("button", { class: "small" }, "Edit")))))))) : [h("p", { class: "muted" }, "No marks match.")]));
  }

  // The add / edit form, with a live preview and the library's two rules checked before saving.
  function edit(t) {
    const isNew = !t;
    const engine = t && ENGINE.includes(t.subject);
    const fams = [...new Set(tools.map((x) => x.family))];
    const v = t ? { ...t } : { subject: "", family: fams.find((f) => f !== "Review") || "Light", code: "", shape: "circle", line: "solid", fill: "hollow", colour: "1 0.5 0", size: 20 };
    if (isNew) Object.assign(v, firstFreeLook(v.family));
    const name = h("input", { type: "text", value: v.subject, disabled: engine });
    const famSel = h("select", {}, fams.map((f) => h("option", { value: f, selected: f === v.family }, f)), h("option", { value: "__new" }, "New family…"));
    const famNew = h("input", { type: "text", placeholder: "New family's name", hidden: true });
    const code = h("input", { type: "text", value: v.code, maxlength: "6", style: "max-width:120px;text-transform:uppercase" });
    const shape = h("select", {}, SHAPES.concat(SHAPES.includes(v.shape) ? [] : [v.shape]).map((s) => h("option", { value: s, selected: s === v.shape }, s)));
    const line = h("select", {}, LINES.map((s) => h("option", { value: s, selected: s === (v.line || "solid") }, s)));
    const fill = h("select", {}, FILLS.map((s) => h("option", { value: s, selected: s === (v.fill || "hollow") }, s)));
    const colour = h("input", { type: "color", value: toHex(v.colour) });
    const size = h("input", { type: "number", min: "10", max: "40", step: "1", value: String(v.size), style: "max-width:100px" });
    const preview = h("div", { class: "lib-preview" });
    const msg = h("div");
    const now = () => ({ subject: name.value.trim(), family: famSel.value === "__new" ? famNew.value.trim() : famSel.value,
      code: code.value.trim().toUpperCase(), shape: shape.value, line: line.value, fill: fill.value, colour: fromHex(colour.value),
      size: Number(size.value) || 20 });
    const problems = (n) => {
      const out = [];
      const others = tools.filter((x) => x !== t && x.status === "active");
      if (!n.subject) out.push("Give the mark a name.");
      if (!n.family) out.push("Pick or name a family.");
      if (!n.code) out.push("Give it a short code (shown beside each mark).");
      if (tools.some((x) => x !== t && x.subject.toLowerCase() === n.subject.toLowerCase())) out.push(`"${n.subject}" is already in the library.`);
      const sameCode = tools.find((x) => x !== t && x.code.toUpperCase() === n.code);
      if (sameCode) out.push(`The code ${n.code} is already used by ${sameCode.subject}.`);
      // Exact duplicates are never allowed, removed marks included (old jobs still draw them) (Lee).
      const sameLook = tools.find((x) => x !== t && lookKey(x) === lookKey(n));
      if (sameLook) out.push(sameLook.status === "active"
        ? `Exact duplicate: ${sameLook.subject} (${sameLook.family}) already has this shape, line, fill and colour. Change one of them.`
        : `Exact duplicate: removed mark ${sameLook.subject} (${sameLook.family}) has this shape, line, fill and colour. Change one, or put ${sameLook.subject} back instead.`);
      if (n.size < 10 || n.size > 40) out.push("Size is between 10 and 40.");
      return out;
    };
    // Marks that share part of this design (Lee): every library mark matching at least 4 of the 5 design parts,
    // with the parts that match ticked, closest first.
    const PARTS = [["family", "Family"], ["shape", "Shape"], ["colour", "Colour"], ["line", "Line"], ["fill", "Fill"]];
    const partOf = (x, k) => k === "colour" ? toHex(x.colour) : k === "line" ? (x.line || "solid") : k === "fill" ? (x.fill || "hollow") : x[k];
    const matches = h("div", { class: "lib-matches" });
    const showMatches = (n) => {
      const hits = tools.filter((x) => x !== t).map((x) => ({ x, same: PARTS.filter(([k]) => partOf(x, k) === partOf(n, k)).map(([k]) => k) }))
        .filter((m) => m.same.length >= 4).sort((a, b) => b.same.length - a.same.length || a.x.subject.localeCompare(b.x.subject));
      matches.replaceChildren(h("div", { class: "small", style: "font-weight:600;margin:10px 0 4px" },
        hits.length ? `Marks with a similar design (${hits.length}): family, shape, colour, line and fill compared` : "No other mark shares 4 or more of family, shape, colour, line and fill."),
        ...(hits.length ? [h("table", { class: "lib small" }, h("tbody", {}, hits.slice(0, 12).map(({ x, same }) => h("tr", { class: lookKey(x) === lookKey(n) ? "dup" : "" },
          h("td", {}, toolIcon(x, 18)), h("td", {}, h("b", {}, x.code), " ", x.subject, x.status === "active" ? "" : " (removed)"),
          h("td", {}, lookKey(x) === lookKey(n) ? h("span", { class: "pill bad" }, same.length === 5 ? "Exact duplicate" : "Exact duplicate look (other family)")
            : `Same except the ${PARTS.filter(([k]) => !same.includes(k)).map(([, l]) => l.toLowerCase()).join(" and ")}`))))),
          hits.length > 12 ? h("div", { class: "small muted" }, `…and ${hits.length - 12} more.`) : null].filter(Boolean) : []));
    };
    const refresh = () => {
      const n = now();
      showMatches(n);
      famNew.hidden = famSel.value !== "__new";
      preview.replaceChildren(toolIcon(n, 44), h("div", {}, h("b", {}, n.code || "?"), " ", n.subject || "(name)"));
      const p = problems(n);
      msg.replaceChildren(...(p.length ? [h("div", { class: "notice small" }, p.map((x) => h("div", {}, x)))] : []));
      save.disabled = p.length > 0;
    };
    const save = h("button", { class: "primary" }, isNew ? "Add to the library" : "Save");
    const close = () => overlay.remove();
    save.addEventListener("click", async () => {
      const n = now();
      save.disabled = true;
      try {
        if (isNew) {
          const { error } = await sb.from("tools").insert({ ...n, source: "added in the library" });
          if (error) throw error;
          toast(`${n.subject} added.`);
        } else {
          if (n.subject !== t.subject) {
            const { error } = await sb.rpc("rename_tool", { old_name: t.subject, new_name: n.subject });
            if (error) throw error;
          }
          const { subject, ...rest } = n;
          const { error } = await sb.from("tools").update(rest).eq("subject", n.subject);
          if (error) throw error;
          toast(`${n.subject} saved.`);
        }
        close(); await load();
      } catch (e) {
        if (e?.code === "23505") {  // the library's own guard: someone just saved a mark with this look, name or code
          toast("Another mark already has this look, name or code (someone may have just saved it). The list is reloaded.");
          close(); await load(); return;
        }
        fail("Couldn't save the mark", e); save.disabled = false;
      }
    });
    let sure = false;
    const remove = t && !engine ? h("button", {}, t.status === "active" ? "Remove from the library" : "Put back in the library") : null;
    remove?.addEventListener("click", async () => {
      if (t.status === "active" && !sure) { sure = true; remove.textContent = "Remove: are you sure?"; return; }
      const { error } = await sb.from("tools").update({ status: t.status === "active" ? "removed" : "active" }).eq("subject", t.subject);
      if (error) return fail("Couldn't change the mark", error);
      toast(t.status === "active" ? `${t.subject} removed. Marks already on jobs keep it.` : `${t.subject} is back.`);
      close(); await load();
    });
    [name, famNew, code, size].forEach((x) => x.addEventListener("input", refresh));
    [famSel, shape, line, fill, colour].forEach((x) => x.addEventListener("input", refresh));
    famSel.addEventListener("change", () => { if (isNew && famSel.value !== "__new") { Object.assign(v, firstFreeLook(famSel.value)); shape.value = v.shape; line.value = v.line; fill.value = v.fill; colour.value = toHex(v.colour); } refresh(); });
    const field = (label, el) => h("div", {}, h("label", {}, label), el);
    const overlay = h("div", { class: "modal", onclick: (e) => { if (e.target === overlay) close(); } },
      h("div", { class: "card modal-card" },
        h("div", { class: "row", style: "justify-content:space-between" }, h("h2", { style: "margin:0" }, isNew ? "Add a mark" : `Edit ${t.subject}`), h("button", { class: "link", onclick: close }, "Close")),
        preview,
        h("div", { class: "lib-form" }, field(engine ? "Name (the engine's own; can't change)" : "Name", name), field("Family", h("div", {}, famSel, famNew)), field("Code", code),
          field("Shape", shape), field("Line", line), field("Fill", fill), field("Colour", colour), field("Size (points)", size)),
        !isNew ? h("p", { class: "small muted" }, `Added: ${t.source || "?"}${t.updated_by ? ` · last changed by ${t.updated_by}` : ""}`) : null,
        matches, msg, h("div", { class: "row" }, save, remove)));
    document.body.append(overlay); refresh(); (engine ? code : name).focus();
  }
  // A new mark starts with the first look its family hasn't used, in the family's colour (as the run does).
  function firstFreeLook(family) {
    const fam = tools.filter((x) => x.family === family && x.status === "active");
    const colour = fam[0]?.colour || "0.3 0.3 0.6";
    const used = new Set(tools.filter((x) => x.status === "active").map(lookKey));
    for (const f of FILLS) for (const l of LINES) for (const s of SHAPES) {
      const look = { shape: s, line: l, fill: f, colour };
      if (!used.has(lookKey(look))) return look;
    }
    return { shape: "circle", line: "solid", fill: "hollow", colour };
  }

  async function loadTags() {
    const { data, error } = await sb.from("settings").select("value").eq("key", "conditions").maybeSingle();
    if (error) throw error;
    tags = Array.isArray(data?.value) ? data.value : [];
    paintTags();
  }
  const byTag = (a, b) => (a.tag || a.condition).localeCompare(b.tag || b.condition);
  function paintTags() {
    tagList.replaceChildren(tags.length ? h("table", { class: "lib" },
      h("thead", {}, h("tr", {}, ["Printed as", "Name", "What it means", ""].map((x, i) => h("th", { class: i === 2 ? "wide-only" : "" }, x)))),
      h("tbody", {}, [...tags].sort(byTag).map((c) => h("tr", { style: "cursor:pointer", onclick: () => editTag(c) },
        h("td", { class: "code" }, c.tag), h("td", {}, c.condition), h("td", { class: "small muted wide-only" }, c.means || ""),
        h("td", { class: "lib-edit" }, h("button", { class: "small" }, "Edit")))))) : h("p", { class: "muted" }, "No tags yet."));
  }
  async function saveTags(next) {
    const { error } = await sb.from("settings").update({ value: next, updated_at: new Date().toISOString() }).eq("key", "conditions");
    if (error) throw error;
  }
  function editTag(c) {
    const isNew = !c;
    const name = h("input", { type: "text", value: c?.condition || "", disabled: !isNew, placeholder: "e.g. exterior" });
    const tag = h("input", { type: "text", value: c?.tag || "", maxlength: "16", style: "text-transform:uppercase", placeholder: "e.g. EXT" });
    const means = h("textarea", { rows: 3, style: "width:100%;max-width:none", placeholder: "When it applies, in words a reader (and Claude) can check on the plans" }, c?.means || "");
    const msg = h("div");
    const now = () => ({ condition: name.value.trim().toLowerCase(), tag: (tag.value.trim() || name.value.trim()).toUpperCase(), means: means.value.trim() });
    const problems = (n) => {
      const out = [], others = tags.filter((x) => x !== c);
      if (!n.condition) out.push("Give the tag a name.");
      if (others.some((x) => x.condition.toLowerCase() === n.condition)) out.push(`"${n.condition}" is already a tag.`);
      if (others.some((x) => (x.tag || "").toUpperCase() === n.tag)) out.push(`Another tag already prints as ${n.tag}.`);
      return out;
    };
    const refresh = () => {
      const p = problems(now());
      msg.replaceChildren(...(p.length ? [h("div", { class: "notice small" }, p.map((x) => h("div", {}, x)))] : []));
      save.disabled = p.length > 0;
    };
    const close = () => overlay.remove();
    const save = h("button", { class: "primary" }, isNew ? "Add the tag" : "Save");
    save.addEventListener("click", async () => {
      save.disabled = true;
      try {
        await loadTags();  // someone may have just changed the list
        const n = now();
        if (problems(n).length) { refresh(); return; }
        await saveTags(isNew ? [...tags, n] : tags.map((x) => (x.condition === c.condition ? n : x)));
        toast(isNew ? `Tag ${n.tag} added.` : `Tag ${n.tag} saved.`);
        close(); await loadTags();
      } catch (e) { fail("Couldn't save the tag", e); save.disabled = false; }
    });
    let sure = false;
    const remove = c ? h("button", {}, "Remove from the list") : null;
    remove?.addEventListener("click", async () => {
      if (!sure) {
        sure = true;
        let count = 0;
        try { ({ count } = await sb.from("marks").select("id", { count: "exact", head: true }).contains("conditions", [c.condition]).eq("deleted", false)); } catch { /* only a count */ }
        remove.textContent = count ? `Remove: ${count} mark${count > 1 ? "s" : ""} keep it. Sure?` : "Remove: are you sure?";
        return;
      }
      try {
        await loadTags();
        await saveTags(tags.filter((x) => x.condition !== c.condition));
        toast(`Tag ${c.tag} removed. Marks that have it keep it, and you can still take it off them in review.`);
        close(); await loadTags();
      } catch (e) { fail("Couldn't remove the tag", e); }
    });
    [name, tag].forEach((x) => x.addEventListener("input", refresh));
    const field = (label, el) => h("div", {}, h("label", {}, label), el);
    const overlay = h("div", { class: "modal", onclick: (e) => { if (e.target === overlay) close(); } },
      h("div", { class: "card modal-card" },
        h("div", { class: "row", style: "justify-content:space-between" }, h("h2", { style: "margin:0" }, isNew ? "Add a tag" : `Edit ${c.tag}`), h("button", { class: "link", onclick: close }, "Close")),
        field(isNew ? "Name (marks keep this; it can't change later)" : "Name (can't change)", name),
        field("Printed as (under the mark and in the legend)", tag),
        field("What it means", means), msg, h("div", { class: "row" }, save, remove)));
    document.body.append(overlay); refresh(); (isNew ? name : tag).focus();
  }

  try { await load(); } catch (e) { fail("Couldn't load the library", e); }
  try { await loadTags(); } catch (e) { tagList.replaceChildren(h("p", { class: "small muted" }, "Couldn't load the tags.")); console.warn(e); }
}
