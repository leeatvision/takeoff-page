// Teaching Claude (milestone 4), shared by the Learning page and the review screen (Lee, 2026-12-20: "include the
// Claude chat and rule suggestion into the app" while reviewing).
// - ruleChat: type a rule or a note in plain words; Claude restates it as a rule and asks what it covers; "Save this
//   rule" saves it, switched on. From the review screen it can start with the picked mark or flag as context.
// - suggestions: rules Claude suggested after "Done reviewing" (one job's, or all), to accept (words can be
//   changed first) or reject.

export function ruleChat(ctx, me, { onSaved = () => {}, compact = false } = {}) {
  const { sb, h, toast, fail, invoke } = ctx;
  const turns = []; // {role, text, rule?, covers?, saved?}
  const log = h("div", { class: "chat-log" });
  const about = h("div", { class: "chat-about small", hidden: true });
  const input = h("textarea", { rows: "2", placeholder: compact
    ? "Tell Claude what to learn, e.g. \"Only the main kitchen needs a fridge flag\""
    : "Type a rule, e.g. \"On this builder's plans a circle with two lines is a 240 V outlet\"" });
  const send = h("button", { class: "primary" }, "Send");
  const clear = h("button", { title: "Clears this conversation on your screen; saved rules stay", onclick: () => { turns.length = 0; context = ""; about.hidden = true; paint(); } }, "Start over");
  let context = "";
  send.addEventListener("click", () => ask());
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(); } });
  const el = h("div", {},
    h("p", { class: "small muted" }, "Claude turns what you say into a rule and asks what it covers if that isn't clear. Nothing is saved until you press Save this rule; saved rules are used by every later run. About a cent a message."),
    about, log, input, h("div", { class: "row", style: "margin-top:8px" }, send, clear));

  function paint() {
    log.replaceChildren(...turns.map((t) => h("div", { class: `chat-msg ${t.role}` },
      h("div", {}, t.shown || t.text),
      t.rule ? h("div", { class: "rule-card offered" }, h("b", {}, "Rule: "), t.rule,
        t.covers ? h("div", { class: "small muted" }, `Covers: ${t.covers}`) : null,
        t.saved ? h("div", { class: "small", style: "color:var(--ok);margin-top:6px" }, "Saved and switched on.") :
          h("div", { style: "margin-top:8px" }, h("button", { class: "primary", onclick: () => save(t) }, "Save this rule"))) : null)));
    log.hidden = !turns.length;
  }
  async function ask() {
    const said = input.value.trim();
    if (!said || send.disabled) return;
    if (said.length > 1500) return toast("Keep it under 1,500 characters.");
    // the first message carries what was picked on the sheet, so Claude knows what "this" is
    const text = !turns.length && context ? `${context}\n\n${said}` : said;
    turns.push({ role: "user", text, shown: said });
    input.value = ""; paint();
    send.disabled = true; send.textContent = "Thinking…";
    try {
      const out = await invoke("rule-chat", { messages: turns.map((t) => ({ role: t.role, text: t.text })).slice(-20) });
      turns.push({ role: "assistant", text: out.reply || "…", rule: out.rule, covers: out.covers });
    } catch (e) {
      turns.pop(); input.value = said;
      fail("Claude chat", e);
    } finally {
      send.disabled = false; send.textContent = "Send"; paint();
    }
  }
  async function save(t) {
    const { error } = await sb.from("rules").insert({ text: t.rule, why: t.covers ? `Rule chat: covers ${t.covers}` : "Rule chat",
      source: "chat", status: "on", decided_by: me, decided_at: new Date().toISOString() });
    if (error) return fail("Couldn't save the rule", error);
    t.saved = true; paint(); toast("Rule saved: the next run uses it.");
    onSaved();
  }
  // Start a new conversation about something picked on the sheet (a flag or a mark).
  function about_(what) {
    turns.length = 0; paint();
    context = what;
    about.replaceChildren(h("b", {}, "About: "), what);
    about.hidden = false;
    input.focus();
    el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  paint();
  return { el, about: about_ };
}

export function suggestions(ctx, me, { jobId = null, jobName = () => "a job", onChange = () => {}, empty = "" } = {}) {
  const { sb, h, toast, fail } = ctx;
  const el = h("div");
  let rows = [];
  async function load() {
    let q = sb.from("rules").select("*").eq("status", "suggested").order("id");
    if (jobId) q = q.eq("job_id", jobId);
    const { data, error } = await q;
    if (error) throw error;
    rows = data; paint();
    return rows;
  }
  function paint() {
    el.replaceChildren(...[
      h("h2", {}, `Suggested rules (${rows.length})`),
      rows.length ? h("div", {}, rows.map(card)) : (empty ? h("p", { class: "small muted" }, empty) : null),
    ].filter(Boolean));
  }
  function card(r) {
    const text = h("textarea", { class: "rule-text", rows: String(Math.min(8, Math.ceil(r.text.length / 38) + 1)) });
    text.value = r.text;
    return h("div", { class: "rule-card" }, text,
      h("div", { class: "small muted" }, `${jobId ? "From this review" : `From the review of ${jobName(r.job_id)}`} · ${r.why || ""}${r.evidence?.length ? ` · ${r.evidence.length} correction${r.evidence.length === 1 ? "" : "s"}` : ""}`),
      h("div", { class: "row", style: "margin-top:8px" },
        h("button", { class: "primary", onclick: () => decide(r, "on", text.value) }, "Accept"),
        h("button", { onclick: () => decide(r, "rejected") }, "Reject"),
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
    toast(status === "on" ? "Rule accepted: the next run uses it." : "Suggestion rejected.");
    await load(); onChange();
  }
  return { el, load };
}
