// copied from bidpilot@2ff7bc9
// LOCAL CHANGE (GrantTrack, round 4): occurrences() and verifyQuote() at the end of this file are additions, so a sentence
// that is repeated in the guidance can still be quoted when the section is named. verifySpan() above them is unchanged.
// Verifies that a quote returned by the model really appears on the stored page.
// Normalization (documented, applied to both sides, case kept):
//   1. Unicode NFKC per character (ligatures, full-width forms, non-breaking space).
//   2. Curly quotes become straight quotes; every dash variant becomes "-".
//   3. Soft hyphens are dropped; a hyphen followed by a line break is dropped (PDF line-wrap). If the quote is
//      not found that way, the page is read once more with such hyphens kept (a real compound split across lines).
//   4. Any run of whitespace becomes one space; leading and trailing space is trimmed.
// The returned offsets point into the ORIGINAL page text so the viewer can highlight it.

// Keyed by code point so this file contains no exotic punctuation itself.
const FOLD = new Map<number, string>([
  [0x2018, "'"], [0x2019, "'"], [0x201a, "'"], [0x201b, "'"],
  [0x201c, '"'], [0x201d, '"'], [0x201e, '"'],
  [0x2010, "-"], [0x2011, "-"], [0x2012, "-"], [0x2013, "-"], [0x2014, "-"], [0x2015, "-"], [0x2212, "-"],
]);
const SOFT_HYPHEN = 0xad;
const fold = (ch: string) => FOLD.get(ch.codePointAt(0)!) ?? ch;

export function normalize(src: string, keepLineEndHyphen = false): { text: string; map: number[] } {
  let text = "";
  const map: number[] = [];
  let pendingSpace = -1;
  for (let i = 0; i < src.length; i++) {
    const raw = src[i]!;
    if (raw.charCodeAt(0) === SOFT_HYPHEN) continue;
    if (raw === "-" && /^\r?\n/.test(src.slice(i + 1, i + 3))) { // hyphen at line end: join the word
      if (keepLineEndHyphen) { if (pendingSpace >= 0) { text += " "; map.push(pendingSpace); pendingSpace = -1; } text += "-"; map.push(i); }
      i += src[i + 1] === "\r" ? 2 : 1;
      while (i + 1 < src.length && /[ \t]/.test(src[i + 1]!)) i++;
      continue;
    }
    for (const ch of fold(raw).normalize("NFKC")) {
      const c = fold(ch);
      if (/\s/.test(c)) { if (text.length && pendingSpace < 0) pendingSpace = i; continue; }
      if (pendingSpace >= 0) { text += " "; map.push(pendingSpace); pendingSpace = -1; }
      text += c; map.push(i);
    }
  }
  return { text, map };
}

export type SpanCheck =
  | { ok: true; start: number; end: number }       // offsets in the original page text, end exclusive
  | { ok: false; reason: "empty" | "not_found" | "ambiguous" };

export function verifySpan(pageText: string, quote: string): SpanCheck {
  const q = normalize(quote).text;
  if (q.length < 8) return { ok: false, reason: "empty" }; // too short to be evidence
  let page = normalize(pageText);
  let at = page.text.indexOf(q);
  if (at < 0) { page = normalize(pageText, true); at = page.text.indexOf(q); } // "well-\nknown" read as "well-known"
  if (at < 0) return { ok: false, reason: "not_found" };
  if (page.text.indexOf(q, at + 1) >= 0) return { ok: false, reason: "ambiguous" };
  return { ok: true, start: page.map[at]!, end: page.map[at + q.length - 1]! + 1 };
}

/* ---------- GrantTrack addition: quotes checked against numbered guidance sections ---------- */

// How many times a quote occurs in one text, after the same normalization verifySpan uses.
export function occurrences(pageText: string, quote: string): number {
  const q = normalize(quote).text;
  if (q.length < 8) return 0;
  const count = (t: string) => { let n = 0; for (let at = t.indexOf(q); at >= 0; at = t.indexOf(q, at + 1)) n++; return n; };
  return count(normalize(pageText).text) || count(normalize(pageText, true).text);
}

export type QuoteCheck =
  | { ok: true; section_no: number; start: number; end: number }
  | { ok: false; reason: "empty" | "not_found" | "ambiguous"; note: string };

// A quote is verified when exactly one occurrence can be pinned down: one in the section the model named, or, with no
// section named, one in the whole guidance. A repeated sentence is otherwise left unverified, and the note says why.
export function verifyQuote(sections: Map<number, string>, sectionNo: number | null, quote: string | null): QuoteCheck {
  if (quote == null || normalize(quote).text.length < 8) return { ok: false, reason: "empty", note: "no quote long enough to check" };
  const counts = [...sections].map(([no, text]) => ({ no, n: occurrences(text, quote) })).filter((c) => c.n > 0);
  const total = counts.reduce((n, c) => n + c.n, 0);
  if (!total) return { ok: false, reason: "not_found", note: "not found in the guidance" };
  const pin = (no: number): QuoteCheck => { const r = verifySpan(sections.get(no)!, quote); return r.ok ? { ok: true, section_no: no, start: r.start, end: r.end } : { ok: false, reason: r.reason, note: "could not be located" }; };
  if (sectionNo != null) {
    const here = counts.find((c) => c.no === sectionNo)?.n ?? 0;
    if (here === 1) return pin(sectionNo);
    if (here > 1) return { ok: false, reason: "ambiguous", note: `appears ${here} times in section ${sectionNo}` };
    return { ok: false, reason: "not_found", note: `not in section ${sectionNo}; found in section ${counts.map((c) => c.no).join(", ")}` };
  }
  if (total === 1) return pin(counts[0]!.no);
  return { ok: false, reason: "ambiguous", note: `appears ${total} times, section needed` };
}
