/**
 * Page alignment: Word file + PDF of the same document.
 *
 * The Word file knows every style, heading level and bold word, but it does not remember where a
 * page ended just because the text ran out of room. The PDF knows exactly where every page starts
 * but nothing about styles. This module lines the two up by TEXT (never by counting characters or
 * words to guess a page size): for each PDF page it finds the Word paragraph that page starts with.
 */

const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const tokens = (s: string): string[] => s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

/** A page number ("4", "Page 4 of 26", "4 / 26") or a line with no letters or digits at all ("." or "——") */
function isFurniture(line: string): boolean {
  const t = line.trim();
  return /^(page\s*)?\d+(\s*(of|\/)\s*\d+)?$/i.test(t) || !/[\p{L}\p{N}]/u.test(t);
}

const ZONE = 3; // header / footer zone: first and last lines of a page

/**
 * Removes running headers/footers and page numbers from the top and bottom of every page, so the
 * first line of a page is the first real line of its content. A repeated line is only treated as a
 * running header/footer when it is NOT text of the Word body (headers and footers live outside it).
 */
export function cleanPdfPages(pages: string[][], bodyLines: Set<string> = new Set()): string[][] {
  const trimmed = pages.map((lines) => lines.map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l !== ''));
  const topCount = new Map<string, number>();
  const bottomCount = new Map<string, number>();
  for (const lines of trimmed) {
    for (const l of new Set(lines.slice(0, ZONE).map(norm))) if (l) topCount.set(l, (topCount.get(l) || 0) + 1);
    for (const l of new Set(lines.slice(-ZONE).map(norm))) if (l) bottomCount.set(l, (bottomCount.get(l) || 0) + 1);
  }
  const need = Math.max(3, Math.ceil(pages.length * 0.4));
  return trimmed.map((lines) =>
    lines.filter((l, i) => {
      const inTop = i < ZONE;
      const inBottom = i >= lines.length - ZONE;
      if ((inTop || inBottom) && isFurniture(l)) return false;
      if (pages.length >= 3) {
        if (bodyLines.has(norm(l))) return true;
        if (inTop && (topCount.get(norm(l)) || 0) >= need) return false;
        if (inBottom && !inTop && (bottomCount.get(norm(l)) || 0) >= need) return false;
      }
      return true;
    })
  );
}

export interface PageAlignment {
  /** For each PDF page, the index (in the list of Word paragraphs) of the paragraph the page starts with; null = blank page or not found */
  starts: (number | null)[];
  /** true where a page starts in the MIDDLE of a paragraph */
  mid: boolean[];
  /** for such pages: the character position in that paragraph's text where the page begins */
  offsets: (number | null)[];
  /** 1-based numbers of PDF pages that have no text */
  blankPages: number[];
  /** Plain-language problems; empty when every page was found and lines up */
  problems: string[];
}

/** Share of a page's words that are found (with their counts) in the Word text for the same page */
function overlap(pageWords: string[], segmentWords: string[]): number {
  if (pageWords.length === 0) return 1;
  const bag = new Map<string, number>();
  for (const w of segmentWords) bag.set(w, (bag.get(w) || 0) + 1);
  let hit = 0;
  for (const w of pageWords) {
    const n = bag.get(w) || 0;
    if (n > 0) {
      hit++;
      bag.set(w, n - 1);
    }
  }
  return hit / pageWords.length;
}

/**
 * paragraphTexts: the text of every Word paragraph, in document order.
 * pdfPages: the text lines of every PDF page, in page order.
 */
export function alignPdfPages(paragraphTexts: string[], pdfPages: string[][]): PageAlignment {
  const pn = paragraphTexts.map(norm);
  const pages = cleanPdfPages(pdfPages, new Set(pn.filter((t) => t)));
  const filled: number[] = [];
  pn.forEach((t, i) => {
    if (t) filled.push(i);
  });

  const starts: (number | null)[] = [];
  const mid: boolean[] = [];
  const offsets: (number | null)[] = [];
  const blankPages: number[] = [];
  const problems: string[] = [];
  let cursor = 0; // position in `filled`

  // Word position (in words) at which each paragraph starts; only used to choose between
  // paragraphs that are word-for-word identical (e.g. repeated checklist lines)
  const wordsBefore: number[] = [];
  {
    let acc = 0;
    for (const f of filled) {
      wordsBefore.push(acc);
      acc += tokens(paragraphTexts[f]).length;
    }
  }
  let prevFilled = -1;
  let prevPageWords = 0;

  /**
   * The paragraph (at or after the cursor) whose text, joined with the following ones, begins with
   * `head`. When several paragraphs begin the same way, the one that sits where the previous page
   * ended is chosen.
   */
  const find = (head: string, from: number): number => {
    const hits: number[] = [];
    for (let f = from; f < filled.length; f++) {
      let tail = '';
      for (let g = f; g < filled.length && tail.length < head.length; g++) tail += pn[filled[g]];
      if (tail.startsWith(head)) hits.push(f);
    }
    if (hits.length <= 1 || prevFilled < 0) return hits.length ? hits[0] : -1;
    const expected = wordsBefore[prevFilled] + prevPageWords;
    return hits.reduce((best, f) => (Math.abs(wordsBefore[f] - expected) < Math.abs(wordsBefore[best] - expected) ? f : best));
  };

  /** Position of every letter/digit of a paragraph in its raw text, so a match in normalized text maps back to a character position */
  const rawPositions = (text: string): { norm: string; at: number[] } => {
    let normText = '';
    const at: number[] = [];
    for (let i = 0; i < text.length; i++) {
      const piece = norm(text[i]);
      for (let k = 0; k < piece.length; k++) {
        normText += piece[k];
        at.push(i);
      }
    }
    return { norm: normText, at };
  };
  let prevMidPara = -1;
  let prevMidNormPos = -1;

  /** Same, but the page may start part-way into a paragraph (paragraph text merely contains `head`) */
  const findInside = (head: string, from: number): { f: number; offset: number } | null => {
    for (let f = Math.max(0, from); f < filled.length; f++) {
      if (!pn[filled[f]].includes(head)) continue;
      const rp = rawPositions(paragraphTexts[filled[f]]);
      const startAt = filled[f] === prevMidPara ? prevMidNormPos + 1 : 0;
      const pos = rp.norm.indexOf(head, startAt);
      if (pos < 0) continue;
      prevMidPara = filled[f];
      prevMidNormPos = pos;
      return { f, offset: rp.at[pos] };
    }
    return null;
  };

  pages.forEach((lines, k) => {
    if (lines.length === 0) {
      blankPages.push(k + 1);
      starts.push(null);
      mid.push(false);
      offsets.push(null);
      return;
    }
    let headFull = '';
    for (let l = 0; l < lines.length && l < 8 && headFull.length < 40; l++) headFull += norm(lines[l]);
    let found = -1;
    for (const len of [40, 24, 12]) {
      const head = headFull.slice(0, len);
      if (!head) continue;
      found = find(head, cursor);
      if (found >= 0 || headFull.length <= len) break;
    }
    if (found < 0) {
      const firstLine = norm(lines[0]);
      const inside = firstLine.length >= 4 ? findInside(firstLine.slice(0, 24), cursor - 1) : null;
      if (inside) {
        starts.push(filled[inside.f]);
        mid.push(true);
        offsets.push(inside.offset);
        prevFilled = inside.f;
        prevPageWords = tokens(lines.join(' ')).length;
        cursor = inside.f;
        return;
      }
      problems.push(`PDF page ${k + 1} (it starts with “${lines[0].slice(0, 50)}”) could not be found in the Word file.`);
      starts.push(null);
      mid.push(false);
      offsets.push(null);
      return;
    }
    starts.push(filled[found]);
    mid.push(false);
    offsets.push(null);
    prevFilled = found;
    prevPageWords = tokens(lines.join(' ')).length;
    cursor = found + 1;
  });

  // Sanity check by content: the words of each PDF page must be the words of the Word text between
  // its start and the next page's start. (Not used to find pages - only to catch a wrong match.)
  const matched = starts.map((s, k) => ({ s, k })).filter((x) => x.s !== null && !mid[x.k]) as { s: number; k: number }[];
  matched.forEach((m, n) => {
    const end = n + 1 < matched.length ? matched[n + 1].s : paragraphTexts.length;
    const segment = tokens(paragraphTexts.slice(m.s, end).join(' '));
    const pageWords = tokens(pages[m.k].join(' '));
    const share = overlap(pageWords, segment);
    if (share < 0.8) {
      problems.push(
        `PDF page ${m.k + 1} does not line up with the Word text (only ${Math.round(share * 100)}% of its words are there). ` +
          'Is the PDF made from this exact version of the document?'
      );
    }
  });

  return { starts, mid, offsets, blankPages, problems };
}
