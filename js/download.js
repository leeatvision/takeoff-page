// The pages of a saved PDF (Lee, 2026-12-21; js/save.js asks): pick all pages (skipped ones too), only
// the ticked pages, or only the marked-up pages. The front pages (count table, notes) always come first. The engine
// writes a small list next to the PDF saying which page is which ("<kind>-pages.json"); a PDF made before that
// has only the ticked pages, so it is saved whole.

// The look the engine draws now (LAYOUT in its app/output.py). An edited PDF saved with a lower number is drawn again
// from the saved marks when it's downloaded. Raise it only after the engine's change is live.
export const LAYOUT = 6; // 2: grouped by type of mark; 3: crowded marks spaced apart; 4: subtotals by tag, Flags section; 5: note highlights carry no comment text; 6: highlights part of the page, not annotations (Lee, 2026-12-22)

export const CHOICES = [
  ["all", "All pages", "Every page of the plan set, skipped ones too"],
  ["ticked", "Ticked pages", "Only the sheets ticked to be read"],
  ["marked", "Marked-up pages", "Only the sheets with marks, flags or notes"],
];

// Which page is which, or null for a PDF made before the list existed.
export async function pageList(sb, bucket, jobId, kind) {
  try {
    const { data, error } = await sb.storage.from(bucket).download(`jobs/${jobId}/${kind}-pages.json`);
    if (error || !data) return null;
    const list = JSON.parse(await data.text());
    return Array.isArray(list.sheet_pages) ? list : null;
  } catch { return null; }
}

// The run's data the engine attaches to the PDF (takeoff.json), read with pdf-lib, or null.
export function attachedData(doc) {
  const { PDFName, PDFArray, PDFDict, decodePDFRawStream } = window.PDFLib;
  try {
    const list = doc.catalog.lookupMaybe(PDFName.of("Names"), PDFDict)?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict)
      ?.lookupMaybe(PDFName.of("Names"), PDFArray);
    for (let i = 0; list && i + 1 < list.size(); i += 2) {
      if (list.lookup(i).decodeText() !== "takeoff.json") continue;
      const file = list.lookup(i + 1, PDFDict).lookup(PDFName.of("EF"), PDFDict).lookup(PDFName.of("F"));
      return JSON.parse(new TextDecoder().decode(decodePDFRawStream(file).decode()));
    }
  } catch (e) { console.warn("attachment", e); }
  return null;
}

// The PDF bytes for the choice. `parts`: the stored PDF parts in order; `list`: pageList's answer.
export async function pickPages(parts, list, choice, joinPdfs) {
  if (choice === "all" || !list) return { bytes: await joinPdfs(parts), whole: !list && choice !== "all" };
  const want = new Set(choice === "ticked" ? list.ticked_pages : list.marked_pages);
  const keepSheets = list.sheet_pages.filter((p) => want.has(p));
  const keep = new Set([...Array(list.front).keys(), ...keepSheets.map((p) => list.front + list.sheet_pages.indexOf(p))]);
  const { PDFDocument, PDFObjectCopier, PDFPage, PDFName, PDFDict } = window.PDFLib;
  const out = await PDFDocument.create();
  let at = 0, data = null;
  for (const [n, b] of parts.entries()) {
    const src = await PDFDocument.load(b, { updateMetadata: false });
    // One copier for the pages and the layer list, so the marks stay on their named layers (labels, legend...).
    const copier = PDFObjectCopier.for(src.context, out.context);
    if (n === 0) {
      data = attachedData(src);
      const oc = src.catalog.lookupMaybe(PDFName.of("OCProperties"), PDFDict);
      if (oc) out.catalog.set(PDFName.of("OCProperties"), out.context.register(copier.copy(oc)));
    }
    for (const page of src.getPages()) {
      if (keep.has(at++)) {
        const node = copier.copy(page.node);
        out.addPage(PDFPage.of(node, out.context.register(node), out));
      }
    }
  }
  if (data) {  // read back on upload by its own page list
    const json = JSON.stringify({ ...data, sheet_pages: keepSheets }, null, 1);
    await out.attach(new TextEncoder().encode(json), "takeoff.json",
      { mimeType: "application/json", description: "Vision takeoff run data: marks, counts, notes" });
  }
  return { bytes: await out.save({ useObjectStreams: true }), whole: false };
}

export const CHOICE_WORD = { all: "", ticked: " ticked pages", marked: " marked-up pages" };
