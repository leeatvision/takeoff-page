// Learning (milestone 4): what the takeoff learns from reviews.
// - Suggested rules: Claude reads a job's corrections when someone presses "Done reviewing" and suggests rules. A
//   suggestion does nothing until someone accepts it (anyone who can sign in may accept, reject, or switch a rule
//   on or off; each rule shows who did).
// - Rule chat: type a rule in plain words; Claude restates it and asks what it covers; "Save this rule" saves it on.
// - Rules in use: every rule each run is given, where it came from, with an on/off switch.
// - Scores: each reviewed job's score (marks the run got right) and the trend over jobs.
// The fixed bid rules aren't here: no rule can override them.

import { COMPANY_SHORT } from "./config.js?v=20261220162034";

export async function showLearning(ctx) {
  const { sb, h, toast, fail, main, invoke } = ctx;
  main.classList.remove("wide");
  const me = (await sb.auth.getSession()).data.session?.user?.email || "";
  const when = (t) => (t ? new Date(t).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "");
  const day = (t) => (t ? new Date(t).toLocaleDateString([], { dateStyle: "medium" }) : "");
  const who = (e) => (e || "").split("@")[0];
  const pct = (v) => (v == null ? "–" : `${Math.round(100 * v)}%`);

  const suggestedBox = h("div");
  const chatBox = h("div");
  const rulesBox = h("div");
  const scoresBox = h("div");
  const costLine = h("p", { class: "small muted" });
  let showOff = false;
  let rules = [], reviews = [], jobs = new Map();

  main.replaceChildren(
    h("div", { class: "card" }, h("h1", {}, "Learning"),
      h("p", { class: "small muted" }, "Every run is given the rules switched on below and the corrections people made on earlier jobs. Press Done reviewing on a job when its review is finished: the job is scored and Claude suggests rules from its corrections. A suggestion does nothing until someone accepts it. " + (COMPANY_SHORT ? `${COMPANY_SHORT}'s fixed bid rules` : "The fixed bid rules") + " always come first; no rule here can change them."),
      costLine),
    h("div", { class: "card" }, suggestedBox),
    h("div", { class: "card" }, h("h2", {}, "Rule chat"), chatBox),
    h("div", { class: "card" }, scoresBox),
    h("div", { class: "card" }, rulesBox));

  async function load() {
    const [r, v, c] = await Promise.all([
      sb.from("rules").select("*").order("id"),
      sb.from("reviews").select("*").order("done_at"),
      sb.from("learning_calls").select("dollars,made_at"),
    ]);
    for (const x of [r, v, c]) if (x.error) throw x.error;
    rules = r.data; reviews = v.data;
    const ids = [...new Set([...reviews.map((x) => x.job_id), ...rules.map((x) => x.job_id)].filter(Boolean))];
    if (ids.length) {
      const j = await sb.from("jobs").select("id,plan_name,builder").in("id", ids);
      if (j.error) throw j.error;
      jobs = new Map(j.data.map((x) => [x.id, x]));
    }
    const month = new Date(); month.setDate(1); month.setHours(0, 0, 0, 0);
    const spent = c.data.filter((x) => new Date(x.made_at) >= month).reduce((s, x) => s + Number(x.dollars || 0), 0);
    costLine.textContent = `Claude for suggestions and the rule chat this month: $${spent.toFixed(2)} (runs are counted on each job).`;
    paint();
  }
  const jobName = (id) => (jobs.get(id)?.plan_name || "a job").replace(/\.pdf$/i, "");

  function paint() { paintSuggested(); paintScores(); paintRules(); }

  // ---------- suggested rules ----------
  function paintSuggested() {
    const open = rules.filter((r) => r.status === "suggested");
    suggestedBox.replaceChildren(h("h2", {}, `Suggested rules (${open.length})`),
      open.length ? h("div", {}, open.map(suggestion)) :
        h("p", { class: "small muted" }, "Nothing waiting. Suggestions appear here after someone presses Done reviewing on a job."));
  }
  function suggestion(r) {
    const text = h("textarea", { class: "rule-text", rows: String(Math.min(8, Math.ceil(r.text.length / 38) + 1)) });
    text.value = r.text;
    const accept = h("button", { class: "primary", onclick: () => decide(r, "on", text.value) }, "Accept");
    const reject = h("button", { onclick: () => decide(r, "rejected") }, "Reject");
    return h("div", { class: "rule-card" }, text,
      h("div", { class: "small muted" }, `From the review of ${jobName(r.job_id)} · ${r.why || ""}${r.evidence?.length ? ` · ${r.evidence.length} correction${r.evidence.length === 1 ? "" : "s"}` : ""}`),
      h("div", { class: "row", style: "margin-top:8px" }, accept, reject,
        h("span", { class: "small muted" }, "You can change the words before accepting.")));
  }
  async function decide(r, status, text) {
    const change = { status, decided_by: me, decided_at: new Date().toISOString() };
    if (text != null) {
      const t = text.replace(/\s+/g, " ").trim();
      if (!t) return toast("The rule needs words.");
      change.text = t;
    }
    const { error } = await sb.from("rules").update(change).eq("id", r.id);
    if (error) return fail("Couldn't save", error);
    toast(status === "on" ? "Rule accepted: the next run uses it." : status === "off" ? "Rule switched off." : status === "rejected" ? "Suggestion rejected." : "Saved.");
    await load();
  }

  // ---------- rule chat ----------
  const turns = []; // {role, text, rule?, covers?}
  const log = h("div", { class: "chat-log" });
  const input = h("textarea", { rows: "2", placeholder: "Type a rule, e.g. \"On this builder's plans a circle with two lines is a 240 V outlet\"" });
  const send = h("button", { class: "primary" }, "Send");
  const clear = h("button", { onclick: () => { turns.length = 0; paintChat(); } }, "Start over");
  send.addEventListener("click", () => ask());
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(); } });
  chatBox.replaceChildren(h("p", { class: "small muted" }, "Claude restates your rule, asks what it covers if that isn't clear, and offers it. Nothing is saved until you press Save this rule. Each message costs about a cent."),
    log, input, h("div", { class: "row", style: "margin-top:8px" }, send, clear));
  function paintChat() {
    log.replaceChildren(...turns.map((t) => h("div", { class: `chat-msg ${t.role}` },
      h("div", {}, t.text),
      t.rule ? h("div", { class: "rule-card offered" }, h("b", {}, "Rule: "), t.rule,
        t.covers ? h("div", { class: "small muted" }, `Covers: ${t.covers}`) : null,
        t.saved ? h("div", { class: "small", style: "color:var(--ok);margin-top:6px" }, "Saved and switched on.") :
          h("div", { style: "margin-top:8px" }, h("button", { class: "primary", onclick: () => saveChat(t) }, "Save this rule"))) : null)));
    log.hidden = !turns.length;
  }
  async function ask() {
    const text = input.value.trim();
    if (!text || send.disabled) return;
    if (text.length > 2000) return toast("Keep it under 2,000 characters.");
    turns.push({ role: "user", text });
    input.value = ""; paintChat();
    send.disabled = true; send.textContent = "Thinking…";
    try {
      const out = await invoke("rule-chat", { messages: turns.map((t) => ({ role: t.role, text: t.text })).slice(-20) });
      turns.push({ role: "assistant", text: out.reply || "…", rule: out.rule, covers: out.covers });
    } catch (e) {
      turns.pop(); input.value = text;
      fail("Rule chat", e);
    } finally {
      send.disabled = false; send.textContent = "Send"; paintChat();
    }
  }
  async function saveChat(t) {
    const { error } = await sb.from("rules").insert({ text: t.rule, why: t.covers ? `Rule chat: covers ${t.covers}` : "Rule chat",
      source: "chat", status: "on", decided_by: me, decided_at: new Date().toISOString() });
    if (error) return fail("Couldn't save the rule", error);
    t.saved = true; paintChat(); toast("Rule saved: the next run uses it.");
    await load();
  }
  paintChat();

  // ---------- scores ----------
  function paintScores() {
    const done = reviews.filter((r) => r.status === "ready" && r.score && r.score.right_share != null);
    const busy = reviews.filter((r) => ["queued", "working"].includes(r.status));
    const rows = done.slice().reverse();
    scoresBox.replaceChildren(...[h("h2", {}, "Scores"),
      h("p", { class: "small muted" }, "Score: the run's marks people kept (moved ones included), out of every mark the job ended with plus the ones deleted. The list beside each score shows what was changed, so one big miss isn't hidden by a good score."),
      busy.length ? h("p", { class: "small" }, `Working out ${busy.length} review${busy.length > 1 ? "s" : ""}…`) : null,
      done.length ? trend(done) : h("p", { class: "small muted" }, "No reviewed jobs yet."),
      done.length ? h("table", { class: "scores" },
        h("thead", {}, h("tr", {}, h("th", {}, "Job"), h("th", {}, "Score"), h("th", { class: "wide-only" }, "Kept"), h("th", { class: "wide-only" }, "Changed"), h("th", { class: "wide-only" }, "Deleted"), h("th", { class: "wide-only" }, "Added"), h("th", {}, "Biggest changes"))),
        h("tbody", {}, rows.map((r) => {
          const s = r.score;
          return h("tr", {},
            h("td", {}, h("a", { href: `#/job/${r.job_id}/review` }, jobName(r.job_id)), h("div", { class: "small muted" }, `${day(r.done_at)} · ${who(r.done_by)}`)),
            h("td", { class: "num" }, h("b", {}, pct(s.right_share)), h("div", { class: "small muted" }, `${s.kept} of ${s.run_marks}`)),
            h("td", { class: "wide-only num" }, `${s.kept}${s.moved ? ` (${s.moved} moved)` : ""}`),
            h("td", { class: "wide-only num" }, String(s.changed)), h("td", { class: "wide-only num" }, String(s.deleted)), h("td", { class: "wide-only num" }, String(s.added)),
            h("td", { class: "small" }, (s.changes || []).slice(0, 4).map((c) => h("div", {},
              c.from && c.to ? `${c.n} × ${c.from} → ${c.to}` : c.to ? `${c.n} × added ${c.to}` : `${c.n} × deleted ${c.from}`))));
        }))) : null].filter(Boolean));
  }
  function trend(done) {
    // one bar per review, oldest on the left: the height is the score
    return h("div", { class: "trend", title: "Score per reviewed job, oldest first" }, done.map((r) => h("div", { class: "trend-col" },
      h("div", { class: "trend-bar", style: `height:${Math.max(4, Math.round(100 * r.score.right_share))}%` }),
      h("div", { class: "trend-pct" }, pct(r.score.right_share)))));
  }

  // ---------- rules in use ----------
  function paintRules() {
    const shown = rules.filter((r) => r.status === "on" || (showOff && ["off", "rejected"].includes(r.status)));
    const offBox = h("input", { type: "checkbox", checked: showOff, onchange: (e) => { showOff = e.target.checked; paintRules(); } });
    const on = rules.filter((r) => r.status === "on").length;
    rulesBox.replaceChildren(
      h("div", { class: "row", style: "justify-content:space-between" }, h("h2", { style: "margin:0" }, `Rules in use (${on})`),
        h("label", { class: "tick", style: "margin:0" }, offBox, " Show switched-off and rejected")),
      h("ul", { class: "plain rules" }, shown.map((r) => {
        const sw = h("input", { type: "checkbox", checked: r.status === "on",
          title: r.status === "on" ? "Switch this rule off" : "Switch this rule on",
          onchange: (e) => decide(r, e.target.checked ? "on" : "off") });
        const from = r.source === "estimators" ? "Estimators' first rules" : r.source === "chat" ? "Rule chat" : `Suggested after the review of ${jobName(r.job_id)}`;
        const by = r.decided_by ? ` · ${r.status === "rejected" ? "rejected" : r.status === "off" ? "switched off" : "accepted"} by ${who(r.decided_by)}, ${day(r.decided_at)}` : "";
        return h("li", { class: `rule-row ${r.status}` }, h("label", { class: "switch" }, sw),
          h("div", {}, h("div", {}, r.text), h("div", { class: "small muted" }, from + by)));
      })));
  }

  try { await load(); } catch (e) { fail("Couldn't load the learning page", e); }
}
