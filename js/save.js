// Saving a marked or edited PDF (Lee, 2026-12-22): pick the pages, then "Save to Job in Drive" or "Download PDF".
// Save to Job in Drive puts the PDF in the private bucket and records it (takeoff.drive_saves); the Drive script
// copies it into the job's folder within 5 minutes and never replaces a file that's there.
import { CHOICES } from "./download.js?v=20261222235013";
import { jobNames, jobPicker, jobsFromDrive } from "./drivejobs.js?v=20261222235013";
import { BUCKET, PART_LIMIT_BYTES } from "./config.js?v=20261222235013";

const FIELDS = "id,job_id,drive_job_id,file_name,status,error,drive_file_id,saved_name,made_at";

/**
 * Asks what to save and where: { choice: "all"|"ticked"|"marked", to: "drive"|"download" }, or null if closed. Asked
 * before anything is prepared, so nobody waits to choose. A takeoff with no job gets the Job picker here; `onJob` runs
 * when one is picked.
 */
export async function askSave({ sb, h, toast }, job, onJob = () => {}) {
  const [fromDrive, ready, now] = await Promise.all([jobsFromDrive(sb), sb.rpc("drive_saves_ready"),
    sb.from("jobs").select("builder,drive_job_id").eq("id", job.id).maybeSingle()]);
  const linked = now.data?.drive_job_id || null;
  const { data: folder } = linked ? await sb.from("drive_jobs").select("id,name,active").eq("id", linked).maybeSingle() : { data: null };
  return new Promise((resolve) => {
    let picked = folder?.active ? folder.id : null, picker = null;
    const close = (v) => { overlay.remove(); resolve(v); };
    const radios = CHOICES.map(([key, name, what], i) => h("label", { class: "save-choice" },
      h("input", { type: "radio", name: "save-pages", value: key, checked: i === 0 }),
      h("span", {}, h("b", {}, name), h("span", { class: "small muted" }, what))));
    const toDrive = h("button", { class: "primary", onclick: () => finish("drive") }, "Save to Job in Drive");
    const toFile = h("button", { onclick: () => finish("download") }, "Download PDF");
    const where = h("div", { class: "small muted" });
    const paint = () => { toDrive.disabled = !picked; };
    async function finish(to) {
      const choice = overlay.querySelector("input[name=save-pages]:checked").value;
      try {
        if (to === "drive" && picker && !(await picker.settle())) return;
        close({ choice, to });
      } catch (e) { toast(e.message || String(e), 6000); }
    }
    if (!fromDrive || !ready.data) {
      where.textContent = "Saving to Drive starts working once the updated Google script is in place.";
      picked = null;
    } else if (picked) {
      where.textContent = `Goes into the "${folder.name}" folder within 5 minutes. Files already there are never replaced.`;
    } else {
      picker = jobPicker({ sb, h, toast }, { onPick: async (id) => {
        const { error } = await sb.from("jobs").update({ drive_job_id: id }).eq("id", job.id);
        if (error) throw error;
        job.drive_job_id = id; picked = id; paint(); onJob();
      } });
      picker.setBuilder(now.data?.builder || job.builder, null);
      where.append(folder ? `The "${folder.name}" folder is no longer in Drive. Pick another job to save there:`
        : "This takeoff has no job yet. Pick one to save it in Drive:", picker.el);
    }
    const overlay = h("div", { class: "modal", onpointerdown: (e) => { if (e.target === overlay) close(null); } },
      h("div", { class: "card modal-card" },
        h("div", { class: "row", style: "justify-content:space-between" }, h("h2", { style: "margin:0" }, "Save PDF"),
          h("button", { class: "link", onclick: () => close(null) }, "Close")),
        ...radios,
        h("p", { class: "small muted", style: "margin:0" }, "The count table and notes pages always come first."),
        where, h("div", { class: "row save-acts" }, toDrive, toFile)));
    paint();
    document.body.append(overlay);
  });
}

/** Hands the PDF to the Drive script. Tells the person when it's there, or why not, while the app stays open. */
export async function saveToDrive({ sb, toast }, job, bytes, name) {
  if (bytes.length > PART_LIMIT_BYTES) {
    throw new Error("This PDF is over 45 MB, too big to send to Drive from here. Pick fewer pages, or use Download PDF.");
  }
  tidy(sb).catch((e) => console.warn("saved files", e));
  const id = crypto.randomUUID(), path = `drive-saves/${id}.pdf`, files = sb.storage.from(BUCKET);
  const up = await files.upload(path, new Blob([bytes], { type: "application/pdf" }), { contentType: "application/pdf", upsert: false });
  if (up.error) throw up.error;
  const link = await files.createSignedUrl(path, 24 * 3600);
  if (link.error) throw link.error;
  const { error } = await sb.rpc("add_drive_save", { p_id: id, p_job: job.id, p_file_name: name, p_link: link.data.signedUrl });
  if (error) throw error;
  toast("Sent. It will be in the job's Drive folder within 5 minutes; you can close the app.", 6000);
  watch(sb, toast, id);
}

async function watch(sb, toast, id) {
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 20000));
    const { data } = await sb.from("drive_saves").select(FIELDS).eq("id", id).maybeSingle();
    if (!data || data.status === "waiting") continue;
    toast(data.status === "saved" ? `Saved in Drive: ${data.saved_name}` : `Not saved in Drive: ${data.error}`, 8000);
    tidy(sb).catch((e) => console.warn("saved files", e));
    return;
  }
}

// Removes the bucket copies of PDFs that are in Drive now (or were given up on).
async function tidy(sb) {
  const { data, error } = await sb.from("drive_saves").select("id").eq("file_kept", true).neq("status", "waiting").limit(100);
  if (error || !data.length) return;
  const gone = await sb.storage.from(BUCKET).remove(data.map((s) => `drive-saves/${s.id}.pdf`));
  if (gone.error) throw gone.error;
  await sb.from("drive_saves").update({ file_kept: false }).in("id", data.map((s) => s.id));
}

/** The takeoff's latest saves to Drive, with a link to each file; empty when there are none. */
export async function driveSaves({ sb, h, icon }, jobId, when) {
  const { data, error } = await sb.from("drive_saves").select(FIELDS).eq("job_id", jobId).order("made_at", { ascending: false }).limit(5);
  if (error) { console.warn("saves", error); return null; }
  if (!data.length) return null;
  const names = await jobNames(sb, data.map((s) => s.drive_job_id));
  const ic = (n) => (icon ? icon(n, 16) : null);
  return h("div", { class: "drive-saves" }, h("div", { class: "panel-label" }, "Saved to Drive"),
    h("ul", { class: "save-list" }, data.map((s) => {
      const folder = names.get(s.drive_job_id) || "the job folder";
      const name = s.status === "saved"
        ? h("a", { href: `https://drive.google.com/file/d/${s.drive_file_id}/view`, target: "_blank", rel: "noopener" }, s.saved_name, ic("external"))
        : h("span", {}, s.file_name);
      const sub = s.status === "saved" ? `${folder} · ${when(s.made_at)}`
        : s.status === "waiting" ? `On its way to ${folder}${s.error ? `; Drive refused once: ${s.error} Trying again.` : ""}`
          : `Not saved: ${s.error}`;
      const pill = s.status === "saved" ? h("span", { class: "pill ok" }, "saved")
        : s.status === "waiting" ? h("span", { class: "pill run" }, "saving") : h("span", { class: "pill bad" }, "failed");
      return h("li", { class: "save-row" }, h("span", { class: "save-icon" }, ic("file")),
        h("div", { class: "save-text" }, h("div", { class: "save-name" }, name), h("div", { class: "save-sub" }, sub)), pill);
    })));
}
