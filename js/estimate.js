// The cost estimate before a run (Lee, 2026-12-22): electrical sheets cost far more than the rest, because Claude
// reads them in close-ups and checks every mark, so they're estimated apart, as a range. The rates are in the
// run_rules setting ("estimate"), set from the per-page costs runs record. The same sums run in the start-run
// function, which makes the OK-over-$25 check (the high end counts).
// Sheets are only guessed by name before a run. A sheet with no readable number or name could be anything: if no
// sheet looks electrical, the low end takes one of them as a full electrical sheet and the high end one in four.
// Rates from the first per-page records (2026-12-22): electrical sheets $0.65 to $5.73 (a 4-sheet set $7.51, a 1-sheet
// set $4.49 to $5.73), other sheets $0.03 to $0.39, a site plan that turned out to carry electrical $1.52 and $2.84.

export const DEFAULT_ESTIMATE = {
  electrical: [1.5, 4],      // dollars per electrical sheet, low and high
  other: [0.05, 0.3],        // dollars per other sheet
  per_run: 0.15,             // calls about the whole set
  surprise: 3,             // high end only: room for one other sheet that turns out to carry electrical
  electrical_number_prefixes: ["E"],
  electrical_name_words: ["ELECTRICAL", "LIGHTING", "POWER", "REFLECTED CEILING", "RCP"],
};

export function estimateRun(sheets, setting) {
  const est = { ...DEFAULT_ESTIMATE, ...(setting || {}) };
  const prefixes = est.electrical_number_prefixes.map((p) => p.toUpperCase());
  const words = est.electrical_name_words.map((w) => w.toUpperCase());
  let electrical = 0, other = 0, unknown = 0;
  for (const s of sheets) {
    const num = String(s.guess_number || "").trim().toUpperCase();
    const name = String(s.guess_name || "").trim().toUpperCase();
    if (!num && !name) unknown++;
    else if (prefixes.some((p) => num.startsWith(p) && /^[^A-Z]?\d/.test(num.slice(p.length)))
      || words.some((w) => name.includes(w))) electrical++;
    else other++;
  }
  const [eL, eH] = est.electrical.map(Number), [oL, oH] = est.other.map(Number);
  let low = Number(est.per_run) + electrical * eL + (other + unknown) * oL;
  let high = Number(est.per_run) + electrical * eH + (other + unknown) * oH + (other + unknown ? Number(est.surprise) : 0);
  if (!electrical && unknown) {
    low += eH - oL;  // a set with one electrical sheet tends to pack everything on it (up to $5.73 so far)
    high += Math.max(1, Math.ceil(unknown / 4)) * (eH - oH);
  }
  const round = (d) => Math.round(d * 100) / 100;
  return { low: round(low), high: round(high), electrical, other, unknown };
}
