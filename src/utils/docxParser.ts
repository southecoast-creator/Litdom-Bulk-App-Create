/**
 * Litdom Batch Studio - DOCX/OpenXML 27-Style Structure Parser & Adaptive Spreadsheet Engine
 * Inspects word/document.xml and word/styles.xml using JSZip.
 * Maps paragraph styles to 27 standard style categories, groups consecutive same-style content,
 * calculates maximum occurrences per page, and generates dynamic shared-column spreadsheets.
 */

import JSZip from 'jszip';
import { ColumnKey, orderColumnKeys } from './columnOrder';
import * as XLSX from 'xlsx';
import { alignPdfPages } from './pageAlign';
import {
  DOCX_STANDARD_STYLES,
  DocxBlock,
  DocxPageScan,
  DocxPageStart,
  DocxScanResult,
  DocxStyleCategory,
} from '../types';

/**
 * Standard Style Normalization Dictionary
 * Maps raw OpenXML style IDs and names to the official 27 Litdom categories.
 */
function normalizeStyleName(rawId: string, rawName: string): DocxStyleCategory {
  const combined = `${rawId} ${rawName}`.toLowerCase().replace(/[-_\s]+/g, '');

  if (combined.includes('title') && !combined.includes('subtitle') && !combined.includes('book')) {
    return 'Title';
  }
  if (combined.includes('subtitle')) return 'Subtitle';
  if (combined.includes('heading1')) return 'Heading 1';
  if (combined.includes('heading2')) return 'Heading 2';
  if (combined.includes('heading3')) return 'Heading 3';
  if (combined.includes('heading4')) return 'Heading 4';
  if (combined.includes('heading5')) return 'Heading 5';
  if (combined.includes('heading6')) return 'Heading 6';
  if (combined.includes('heading7')) return 'Heading 7';
  if (combined.includes('heading8')) return 'Heading 8';
  if (combined.includes('heading9')) return 'Heading 9';
  if (combined.includes('intensequote')) return 'Intense Quote';
  if (combined.includes('quote')) return 'Quote';
  if (combined.includes('blocktext')) return 'Block Text';
  if (combined.includes('bodytextfirstindent')) return 'Body Text First Indent';
  if (combined.includes('bodytextindent')) return 'Body Text Indent';
  if (combined.includes('bodytext2')) return 'Body Text 2';
  if (combined.includes('bodytext3')) return 'Body Text 3';
  if (combined.includes('bodytext')) return 'Body Text';
  if (combined.includes('caption')) return 'Caption';
  if (combined.includes('booktitle')) return 'Book Title';
  if (combined.includes('listbullet') || combined.includes('bullet')) return 'List Bullet';
  if (combined.includes('listnumber') || combined.includes('numbering')) return 'List Number';
  if (combined.includes('listparagraph') || combined.includes('list')) return 'List Paragraph';
  if (combined.includes('noteheading')) return 'Note Heading';
  if (combined.includes('plaintext')) return 'Plain Text';
  if (combined.includes('normal') || combined.includes('standard') || combined.includes('body')) {
    return 'Normal Text';
  }

  // Exact matches against 27 categories
  for (const std of DOCX_STANDARD_STYLES) {
    if (std.toLowerCase().replace(/[-_\s]+/g, '') === combined) {
      return std;
    }
  }

  return 'Normal Text';
}

/**
 * Parses word/styles.xml to create styleId -> styleName lookup
 */
function parseStylesXml(xmlStr: string): Record<string, string> {
  const map: Record<string, string> = {};
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlStr, 'application/xml');
    const styleNodes = doc.getElementsByTagName('w:style');

    for (let i = 0; i < styleNodes.length; i++) {
      const node = styleNodes[i];
      const styleId = node.getAttribute('w:styleId') || '';
      const nameNode = node.getElementsByTagName('w:name')[0];
      const nameVal = nameNode?.getAttribute('w:val') || styleId;
      if (styleId) {
        map[styleId] = nameVal;
      }
    }
  } catch (err) {
    console.warn('Failed to parse styles.xml:', err);
  }
  return map;
}

/**
 * Paragraph spacing (twips; 20 twips = 1pt). A gap of about a line or more between two paragraphs
 * means "new paragraph = new text box". Plain Enter with Word's small default spacing does not.
 */
const PARAGRAPH_GAP_TWIPS = 200; // 10pt, a bit less than one line of body text
const LINE_TWIPS = 240;
const AUTO_SPACING_TWIPS = 280;

interface Spacing {
  before?: number;
  after?: number;
  contextual?: boolean;
  /** Word's "Page break before" paragraph setting (directly on the paragraph or inherited from its style) */
  pageBreakBefore?: boolean;
}
interface StyleSpacingInfo {
  defaults: Spacing;
  styles: Record<string, { basedOn?: string; sp: Spacing }>;
}

/** Reads <w:spacing> and <w:contextualSpacing> out of a paragraph-properties element */
function readSpacing(pPr: Element | undefined | null): Spacing {
  const out: Spacing = {};
  if (!pPr) return out;
  const el = pPr.getElementsByTagName('w:spacing')[0];
  if (el) {
    const side = (name: 'before' | 'after') => {
      const auto = el.getAttribute(`w:${name}Autospacing`);
      if (auto === '1' || auto === 'true') return AUTO_SPACING_TWIPS;
      const lines = el.getAttribute(`w:${name}Lines`);
      if (lines !== null && lines !== '' && !isNaN(Number(lines))) return (Number(lines) / 100) * LINE_TWIPS;
      const tw = el.getAttribute(`w:${name}`);
      if (tw !== null && tw !== '' && !isNaN(Number(tw))) return Number(tw);
      return undefined;
    };
    out.before = side('before');
    out.after = side('after');
  }
  const ctx = pPr.getElementsByTagName('w:contextualSpacing')[0];
  if (ctx) {
    const v = (ctx.getAttribute('w:val') || '').toLowerCase();
    out.contextual = !(v === '0' || v === 'false');
  }
  const pbb = pPr.getElementsByTagName('w:pageBreakBefore')[0];
  if (pbb) {
    const v = (pbb.getAttribute('w:val') || '').toLowerCase();
    out.pageBreakBefore = !(v === '0' || v === 'false');
  }
  return out;
}

function parseStyleSpacing(xmlStr: string): StyleSpacingInfo {
  const info: StyleSpacingInfo = { defaults: {}, styles: {} };
  try {
    const doc = new DOMParser().parseFromString(xmlStr, 'application/xml');
    const dd = doc.getElementsByTagName('w:pPrDefault')[0];
    if (dd) info.defaults = readSpacing(dd.getElementsByTagName('w:pPr')[0]);
    const nodes = doc.getElementsByTagName('w:style');
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const id = n.getAttribute('w:styleId') || '';
      if (!id) continue;
      const basedOn = n.getElementsByTagName('w:basedOn')[0]?.getAttribute('w:val') || undefined;
      // only the style's own paragraph properties (not its table/run properties)
      let pPr: Element | undefined;
      for (let c = 0; c < n.childNodes.length; c++) {
        if (n.childNodes[c].nodeName === 'w:pPr') pPr = n.childNodes[c] as Element;
      }
      info.styles[id] = { basedOn, sp: readSpacing(pPr) };
    }
  } catch (err) {
    console.warn('Failed to read paragraph spacing from styles.xml:', err);
  }
  return info;
}

/** The spacing a paragraph really has: its own settings, else its style chain, else the defaults */
function resolveSpacing(pPr: Element | undefined | null, styleId: string, info: StyleSpacingInfo): Required<Spacing> {
  const direct = readSpacing(pPr);
  let before = direct.before;
  let after = direct.after;
  let contextual = direct.contextual;
  let pageBreakBefore = direct.pageBreakBefore;
  let id: string | undefined = styleId;
  const seen = new Set<string>();
  while (id && !seen.has(id) && info.styles[id]) {
    seen.add(id);
    const st = info.styles[id];
    if (before === undefined) before = st.sp.before;
    if (after === undefined) after = st.sp.after;
    if (contextual === undefined) contextual = st.sp.contextual;
    if (pageBreakBefore === undefined) pageBreakBefore = st.sp.pageBreakBefore;
    id = st.basedOn;
  }
  if (before === undefined) before = info.defaults.before;
  if (after === undefined) after = info.defaults.after;
  return {
    before: before ?? 0,
    after: after ?? 0,
    contextual: contextual ?? false,
    pageBreakBefore: pageBreakBefore ?? false,
  };
}

/**
 * Parses word/numbering.xml -> "numId:ilvl" -> number format (bullet, decimal, lowerLetter ...).
 * Word's real bullet / numbered lists usually carry the generic "List Paragraph" style and
 * only reveal their kind through numbering.xml.
 */
function parseNumberingXml(xmlStr: string): Record<string, string> {
  const result: Record<string, string> = {};
  try {
    const doc = new DOMParser().parseFromString(xmlStr, 'application/xml');
    const abstractFmt: Record<string, Record<string, string>> = {};
    const abstracts = doc.getElementsByTagName('w:abstractNum');
    for (let i = 0; i < abstracts.length; i++) {
      const a = abstracts[i];
      const id = a.getAttribute('w:abstractNumId') || '';
      const lvls = a.getElementsByTagName('w:lvl');
      abstractFmt[id] = {};
      for (let l = 0; l < lvls.length; l++) {
        const ilvl = lvls[l].getAttribute('w:ilvl') || '0';
        const fmt = lvls[l].getElementsByTagName('w:numFmt')[0]?.getAttribute('w:val') || '';
        abstractFmt[id][ilvl] = fmt;
      }
    }
    const nums = doc.getElementsByTagName('w:num');
    for (let i = 0; i < nums.length; i++) {
      const numId = nums[i].getAttribute('w:numId') || '';
      const absId = nums[i].getElementsByTagName('w:abstractNumId')[0]?.getAttribute('w:val') || '';
      const levels = abstractFmt[absId] || {};
      for (const [ilvl, fmt] of Object.entries(levels)) result[`${numId}:${ilvl}`] = fmt;
    }
  } catch (err) {
    console.warn('Failed to parse numbering.xml:', err);
  }
  return result;
}

/** Elements of this tag that belong to the paragraph itself, not to a text box nested inside it */
function ownElements(p: Element, tag: string): Element[] {
  return Array.from(p.getElementsByTagName(tag)).filter((el) => {
    let up = el.parentNode;
    while (up && up.nodeName !== 'w:p') up = up.parentNode;
    return up === p;
  });
}

/** Text of one paragraph without the text of nested text boxes (those are paragraphs of their own) */
const ownText = (p: Element): string => ownElements(p, 'w:t').map((t) => t.textContent || '').join('');

const PLAIN_PARAGRAPH_CATEGORIES = new Set(['List Paragraph', 'Normal Text', 'Body Text', 'Plain Text']);

/**
 * Main DOCX File Parser:
 * Deterministic OpenXML structure inspection extracting paragraph styles and pages.
 */
export interface ParseDocxOptions {
  /** Text lines of every page of a PDF made from the same document. Decides where pages start. */
  pdfPageLines?: string[][];
}

export async function parseDocxFile(
  file: File | Blob,
  filename: string = 'document.docx',
  options: ParseDocxOptions = {}
): Promise<DocxScanResult> {
  const zip = new JSZip();
  const loadedZip = await zip.loadAsync(file);

  const documentXmlEntry = loadedZip.file('word/document.xml');
  if (!documentXmlEntry) {
    throw new Error('Invalid DOCX file: word/document.xml missing.');
  }

  const stylesXmlEntry = loadedZip.file('word/styles.xml');
  let styleMap: Record<string, string> = {};
  let styleSpacing: StyleSpacingInfo = { defaults: {}, styles: {} };
  if (stylesXmlEntry) {
    const stylesXml = await stylesXmlEntry.async('string');
    styleMap = parseStylesXml(stylesXml);
    styleSpacing = parseStyleSpacing(stylesXml);
  }

  const numberingEntry = loadedZip.file('word/numbering.xml');
  const numberingMap: Record<string, string> = numberingEntry
    ? parseNumberingXml(await numberingEntry.async('string'))
    : {};

  // The page count Word itself saved in the file (docProps/app.xml). Not every app writes it
  // (Google Docs exports usually don't), so it is only used as a cross-check when it is there.
  let declaredPageCount: number | null = null;
  const appXmlEntry = loadedZip.file('docProps/app.xml');
  if (appXmlEntry) {
    const m = (await appXmlEntry.async('string')).match(/<Pages>\s*(\d+)\s*<\/Pages>/);
    if (m && Number(m[1]) > 0) declaredPageCount = Number(m[1]);
  }

  const documentXml = await documentXmlEntry.async('string');
  const parser = new DOMParser();
  const doc = parser.parseFromString(documentXml, 'application/xml');

  // Word stores a text box twice (modern form + an old "fallback" copy). Keep one.
  Array.from(doc.getElementsByTagName('mc:Fallback')).forEach((el) => el.parentNode?.removeChild(el));

  const paragraphs = doc.getElementsByTagName('w:p');

  // A section's type says how THAT section begins, so the break at the end of one section is
  // decided by the settings of the NEXT one.
  const sections = Array.from(doc.getElementsByTagName('w:sectPr')).filter(
    (el) => el.parentNode?.nodeName === 'w:pPr' || el.parentNode?.nodeName === 'w:body'
  );

  // With a PDF of the same document: line its pages up with the Word paragraphs by text. The
  // paragraphs a PDF page starts with become page starts (where the text ran over by itself).
  let forcedStarts = new Set<number>();
  // Pages that start part-way into a paragraph: paragraph index -> character positions in its text
  const forcedMid = new Map<number, number[]>();
  let pdfInfo: { pageCount: number; blankPages: number[]; problems: string[] } | null = null;
  if (options.pdfPageLines) {
    const texts: string[] = [];
    for (let i = 0; i < paragraphs.length; i++) {
      texts.push(ownText(paragraphs[i]));
    }
    const aligned = alignPdfPages(texts, options.pdfPageLines);
    aligned.starts.forEach((s, k) => {
      if (s === null || k === 0) return;
      if (!aligned.mid[k]) forcedStarts.add(s);
      else if (aligned.offsets[k] !== null && aligned.offsets[k]! > 0) {
        forcedMid.set(s, [...(forcedMid.get(s) || []), aligned.offsets[k]!].sort((a, b) => a - b));
      }
    });
    pdfInfo = { pageCount: options.pdfPageLines.length, blankPages: aligned.blankPages, problems: aligned.problems };
  }

  const rawPages: DocxBlock[][] = [[]];
  // What started each page (index = page - 1) - shown to the user so every row can be traced back
  const pageStarts: DocxPageStart[] = ['document start'];
  const boundaries = { pageBreak: 0, pageBreakBefore: 0, sectionBreak: 0, renderedBreak: 0, pdfStart: 0 };
  // A PDF page starts at the paragraph being read; the new page begins at its first text
  let forcePending = false;
  // Character positions (in the current paragraph's text) where a PDF page starts, and how much of the text is behind us
  let midOffsets: number[] = [];
  let rawConsumed = 0;
  // True once something (text, picture, table cell or even an empty paragraph) sits on the current
  // page. A "page break before" or Word's saved "rendered page break" marker at the very top of a
  // page that was already started by another boundary is NOT a second page.
  let pageHasStuff = false;
  // True once real words (letters or digits) or a picture are on the current page. Empty paragraphs and stray punctuation do not count.
  let pageHasText = false;
  let currentPageIndex = 0;

  // Every explicit page break starts a new page, even when the current page has no text.
  // That keeps "1 page in the document = 1 row in the sheet", exactly like Word / Docs count pages.
  // A blank line (empty paragraph) in Word means "new paragraph": the next block starts its own
  // sheet column instead of being glued onto the previous one.
  let sawBlank = false;
  // Spacing of the previous paragraph, to measure the gap before the next one
  let prevAfter = 0;
  let prevStyleId = '';
  let prevContextual = false;
  const startNewPage = (reason: DocxPageStart) => {
    pageHasStuff = false;
    pageHasText = false;
    pageStarts[currentPageIndex + 1] = reason;
    if (reason === 'page break') boundaries.pageBreak++;
    else if (reason === 'page break before') boundaries.pageBreakBefore++;
    else if (reason === 'section break') boundaries.sectionBreak++;
    else if (reason === 'rendered page break') boundaries.renderedBreak++;
    else if (reason === 'pdf page start') boundaries.pdfStart++;
    sawBlank = false;
    prevAfter = 0;
    prevStyleId = '';
    prevContextual = false;
    currentPageIndex++;
    rawPages[currentPageIndex] = [];
  };

  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i];

    // Determine paragraph style
    const pPr = ownElements(p, 'w:pPr')[0];
    const pStyle = pPr?.getElementsByTagName('w:pStyle')[0];
    const styleId = pStyle?.getAttribute('w:val') || 'Normal';
    const styleName = styleMap[styleId] || styleId;
    let category = normalizeStyleName(styleId, styleName);
    const spacing = resolveSpacing(pPr, styleId, styleSpacing);

    forcePending = forcedStarts.has(i);
    midOffsets = (forcedMid.get(i) || []).slice();
    rawConsumed = 0;

    // "Page break before" (paragraph setting or style setting): this paragraph starts a new page,
    // unless it is already at the top of one.
    if (spacing.pageBreakBefore && pageHasStuff) {
      startNewPage('page break before');
    }

    // Real Word bullet / numbered lists (w:numPr) -> List Bullet / List Number
    const numPr = pPr?.getElementsByTagName('w:numPr')[0];
    if (numPr && PLAIN_PARAGRAPH_CATEGORIES.has(String(category))) {
      const numId = numPr.getElementsByTagName('w:numId')[0]?.getAttribute('w:val') || '';
      const ilvl = numPr.getElementsByTagName('w:ilvl')[0]?.getAttribute('w:val') || '0';
      if (numId && numId !== '0') {
        const fmt = numberingMap[`${numId}:${ilvl}`] ?? numberingMap[`${numId}:0`];
        if (fmt === 'bullet') category = 'List Bullet';
        else if (fmt && fmt !== 'none') category = 'List Number';
      }
    }

    // Walk the runs in order. Text before a page break stays on the current page, text after it
    // goes to the next page (a break at the end of a paragraph must not drag its text forward).
    // Inline formatting is kept per run as markdown markers (**bold**, *italic*, __underline__)
    // so the sheet cell carries it and the template renders it at the same position.
    let segs: { text: string; b: boolean; i: boolean; u: boolean }[] = [];
    let isB = false;
    let isI = false;
    let isU = false;
    const flagOn = (el: Element | undefined) => {
      if (!el) return false;
      const v = (el.getAttribute('w:val') || '').toLowerCase();
      return !(v === '0' || v === 'false' || v === 'none');
    };

    const flush = () => {
      const plain = segs.map((s) => s.text).join('');
      const cleanText = plain.trim();
      if (cleanText) {
        const allSame = (k: 'b' | 'i' | 'u') => segs.every((s) => !s.text.trim() || s[k]);
        // A whole paragraph that is bold in a heading/title style is already bold by its style
        const keepWhole = !/title|heading|quote/i.test(String(category));
        const wrap = (t: string, s: { b: boolean; i: boolean; u: boolean }) => {
          if (!t.trim()) return t;
          const lead = t.match(/^\s*/)![0];
          const trail = t.match(/\s*$/)![0];
          const core = t.trim();
          let m = core;
          if (s.b && (keepWhole || !allSame('b'))) m = `**${core}**`;
          else if (s.i && (keepWhole || !allSame('i'))) m = `*${core}*`;
          else if (s.u && (keepWhole || !allSame('u'))) m = `__${core}__`;
          return lead + m + trail;
        };
        // Merge neighbouring runs that share a format, then wrap each group
        const merged: typeof segs = [];
        for (const sg of segs) {
          const last = merged[merged.length - 1];
          if (last && last.b === sg.b && last.i === sg.i && last.u === sg.u) last.text += sg.text;
          else merged.push({ ...sg });
        }
        const md = merged.map((sg) => wrap(sg.text, sg)).join('').trim();
        rawPages[currentPageIndex].push({
          style: category,
          text: md,
          isBold: isB,
          isItalic: isI,
          isUnderline: isU,
          afterBlank:
            sawBlank ||
            (rawPages[currentPageIndex].length > 0 &&
              !(prevContextual && spacing.contextual && prevStyleId === styleId) &&
              prevAfter + spacing.before >= PARAGRAPH_GAP_TWIPS),
        });
        sawBlank = false;
      }
      segs = [];
      isB = false;
      isI = false;
      isU = false;
    };

    const runs = ownElements(p, 'w:r');
    for (let r = 0; r < runs.length; r++) {
      const run = runs[r];
      const rPr = run.getElementsByTagName('w:rPr')[0];
      const rb = flagOn(rPr?.getElementsByTagName('w:b')[0]);
      const ri = flagOn(rPr?.getElementsByTagName('w:i')[0]);
      const ru = flagOn(rPr?.getElementsByTagName('w:u')[0]);
      if (rb) isB = true;
      if (ri) isI = true;
      if (ru) isU = true;

      for (let c = 0; c < run.childNodes.length; c++) {
        const child = run.childNodes[c] as Element;
        const nodeName = child.nodeName;
        if (nodeName === 'w:t') {
          // The PDF says a page starts with this paragraph's text. If an explicit break in this
          // paragraph already started that page (pageHasStuff is false), nothing more to do.
          const hasWords = /[\p{L}\p{N}]/u.test(child.textContent || '');
          if (forcePending && hasWords) {
            forcePending = false;
            flush();
            if (pageHasText) startNewPage('pdf page start');
          }
          if ((child.textContent || '').trim()) {
            pageHasStuff = true;
          }
          let text = child.textContent || '';
          // A PDF page starts part-way into this paragraph: cut the text at that word and begin the new page there
          while (midOffsets.length > 0 && midOffsets[0] < rawConsumed + text.length) {
            const cut = Math.max(0, midOffsets.shift()! - rawConsumed);
            if (cut > 0) {
              segs.push({ text: text.slice(0, cut), b: rb, i: ri, u: ru });
              // a lone "." or "—" is not enough to say the page already has its content
              if (/[\p{L}\p{N}]/u.test(text.slice(0, cut))) pageHasText = true;
            }
            flush();
            if (pageHasText) startNewPage('pdf page start');
            if (rb) isB = true;
            if (ri) isI = true;
            if (ru) isU = true;
            text = text.slice(cut);
            rawConsumed += cut;
          }
          if (/[\p{L}\p{N}]/u.test(text)) pageHasText = true;
          rawConsumed += text.length;
          segs.push({ text, b: rb, i: ri, u: ru });
        } else if (
          nodeName === 'w:cr' ||
          (nodeName === 'w:br' && (child.getAttribute('w:type') || 'textWrapping') === 'textWrapping')
        ) {
          // Shift+Enter: a new line inside the same text box
          segs.push({ text: '\n', b: rb, i: ri, u: ru });
        } else if (nodeName === 'w:tab') {
          segs.push({ text: ' ', b: rb, i: ri, u: ru });
        } else if (nodeName === 'w:noBreakHyphen') {
          segs.push({ text: '-', b: rb, i: ri, u: ru });
        } else if (nodeName === 'w:br' && child.getAttribute('w:type') === 'page') {
          flush();
          startNewPage('page break');
          forcePending = false;
        } else if (nodeName === 'w:lastRenderedPageBreak' && pageHasStuff) {
          // Word saves this marker where a page ended on its own (text ran past the bottom). It is
          // a real page boundary of the document as Word laid it out, not an estimate.
          flush();
          startNewPage('rendered page break');
        }
      }
    }
    flush();

    // An empty paragraph (nothing in it, no page break, no picture) is a blank line
    if (
      (p.textContent || '').trim() === '' &&
      p.getElementsByTagName('w:br').length === 0 &&
      p.getElementsByTagName('w:drawing').length === 0 &&
      p.getElementsByTagName('w:pict').length === 0 &&
      rawPages[currentPageIndex].length > 0
    ) {
      sawBlank = true;
    }

    // Something now sits on the current page (a paragraph that only carried a page break does not:
    // after the break the new page is still empty)
    let carriedPageBreak = false;
    const brs = p.getElementsByTagName('w:br');
    for (let b = 0; b < brs.length; b++) if (brs[b].getAttribute('w:type') === 'page') carriedPageBreak = true;
    if (!carriedPageBreak || p.getElementsByTagName('w:drawing').length > 0 || p.getElementsByTagName('w:pict').length > 0) {
      pageHasStuff = true;
      if (p.getElementsByTagName('w:drawing').length > 0 || p.getElementsByTagName('w:pict').length > 0) pageHasText = true;
    }

    prevAfter = spacing.after;
    prevStyleId = styleId;
    prevContextual = spacing.contextual;

    // Section break at paragraph end. Only "next page" style breaks (the default, plus odd/even page)
    // start a new page; a "continuous" section break stays on the same page.
    const sectPr = pPr?.getElementsByTagName('w:sectPr')[0];
    if (sectPr && i < paragraphs.length - 1) {
      const next = sections[sections.indexOf(sectPr) + 1];
      const sectType = (next?.getElementsByTagName('w:type')[0]?.getAttribute('w:val') || 'nextPage').toLowerCase();
      if (sectType !== 'continuous') startNewPage('section break');
    }
  }

  // Blank pages are KEPT (as empty rows) so row N always matches page N. If nothing at all has
  // text, fall back to a single title page.
  const validPages = rawPages;
  if (!validPages.some((p) => p.length > 0)) {
    validPages.length = 0;
    validPages.push([
      {
        style: 'Title',
        text: filename.replace(/\.[^/.]+$/, ''),
      },
    ]);
  }
  const blankPages: number[] = [];
  validPages.forEach((p, idx) => {
    if (p.length === 0) blankPages.push(idx + 1);
  });

  // Group consecutive blocks of the same style on each page
  const pageScans: DocxPageScan[] = [];
  const detectedStylesSet = new Set<string>();
  const maxOccurrences: Record<string, number> = {};
  const pageSequences: ColumnKey[][] = [];

  validPages.forEach((pageBlocks, idx) => {
    const occurrences: Record<string, string[]> = {};
    const sequence: ColumnKey[] = [];
    let currentStyle: string | null = null;
    let currentText = '';

    const commitGroup = () => {
      if (currentStyle && currentText) {
        if (!occurrences[currentStyle]) occurrences[currentStyle] = [];
        occurrences[currentStyle].push(currentText);
        sequence.push({ style: currentStyle, n: occurrences[currentStyle].length - 1 });
        detectedStylesSet.add(currentStyle);
      }
      currentStyle = null;
      currentText = '';
    };

    for (const b of pageBlocks) {
      if (b.style === currentStyle && !b.afterBlank) {
        currentText += `\n${b.text}`;
      } else {
        commitGroup();
        currentStyle = b.style;
        currentText = b.text;
      }
    }
    commitGroup();

    // Update max occurrences across pages
    for (const [st, groups] of Object.entries(occurrences)) {
      maxOccurrences[st] = Math.max(maxOccurrences[st] || 0, groups.length);
    }

    pageSequences.push(sequence);
    pageScans.push({
      pageNumber: idx + 1,
      startedBy: pageStarts[idx] || 'page break',
      blocks: pageBlocks,
      occurrences,
    });
  });

  // Generate shared columns in natural order based on detected styles
  const detectedStylesList = Array.from(detectedStylesSet).sort((a, b) => {
    const idxA = DOCX_STANDARD_STYLES.indexOf(a as any);
    const idxB = DOCX_STANDARD_STYLES.indexOf(b as any);
    return (idxA >= 0 ? idxA : 999) - (idxB >= 0 ? idxB : 999);
  });

  // Columns follow the READING ORDER of the document (Heading 1, Paragraph, Heading 1 - 2,
  // Paragraph - 2 ...), not "all headings, then all paragraphs", so stacking text from the sheet
  // gives the same order as the Word page.
  const columnName = (k: ColumnKey) => ((maxOccurrences[k.style] || 1) === 1 ? k.style : `${k.style} - ${k.n + 1}`);
  const generatedColumns: string[] = orderColumnKeys(pageSequences).map(columnName);

  // Generate Spreadsheet Data rows: Row 1 = Headers (handled by xlsx), Row 2+ = Page 1, Page 2...
  const spreadsheetData: Record<string, string>[] = [];

  for (const scan of pageScans) {
    const row: Record<string, string> = {};
    for (const col of generatedColumns) {
      row[col] = '';
    }
    for (const [st, groups] of Object.entries(scan.occurrences)) {
      groups.forEach((text, c) => {
        row[columnName({ style: st, n: c })] = text;
      });
    }
    spreadsheetData.push(row);
  }

  return {
    filename,
    pages: pageScans,
    detectedStyles: detectedStylesList,
    maxOccurrences,
    generatedColumns,
    spreadsheetData,
    blankPages,
    pagination: { declaredPageCount, boundaries, pdf: pdfInfo },
  };
}

export interface PaginationCheck {
  ok: boolean;
  sourcePages: number;
  expectedRecords: number;
  actualRecords: number;
  missingRecords: number;
  /** Page count the Word file declares, when the file says (null otherwise) */
  declaredPageCount: number | null;
  /** Plain-language problems; empty when ok */
  problems: string[];
}

/**
 * SOURCE PAGES vs OUTPUT RECORDS. Used before an import completes: if the numbers differ the import
 * must not finish silently.
 */
export function checkPagination(scan: DocxScanResult, recordCount: number): PaginationCheck {
  const sourcePages = scan.pages.length;
  const declared = scan.pagination?.declaredPageCount ?? null;
  const problems: string[] = [];
  if (recordCount !== sourcePages) {
    problems.push(
      `The document has ${sourcePages} page(s) but the sheet has ${recordCount} record(s)` +
        (recordCount < sourcePages ? ` - ${sourcePages - recordCount} page(s) would be missing.` : ` - ${recordCount - sourcePages} extra row(s).`)
    );
  }
  const pdf = scan.pagination?.pdf;
  if (pdf) {
    if (pdf.pageCount !== sourcePages) {
      problems.push(
        `The PDF has ${pdf.pageCount} page(s) but the Word file was split into ${sourcePages} page(s) using it` +
          (pdf.problems.length ? ' (see below).' : '. Is the PDF made from this exact version of the document?')
      );
    }
    problems.push(...pdf.problems);
  }
  // Only a file that claims MORE pages than were found is a problem. (Some tools leave a stale,
  // too-small page count in the file, so a smaller number proves nothing.)
  if (declared !== null && declared > sourcePages) {
    problems.push(
      `Word says this file has ${declared} page(s), but only ${sourcePages} page boundary/boundaries were found in it. ` +
        'Some pages may not end with a real page break (text that just runs onto the next page). Put a page break at the end of each page and upload again.'
    );
  }
  return {
    ok: problems.length === 0,
    sourcePages,
    expectedRecords: sourcePages,
    actualRecords: recordCount,
    missingRecords: Math.max(0, sourcePages - recordCount),
    declaredPageCount: declared,
    problems,
  };
}

/**
 * Generates an actual Excel file (.xlsx) Blob from the scan result
 */
export function generateDocxSpreadsheetBlob(result: DocxScanResult): Blob {
  const ws = XLSX.utils.json_to_sheet(result.spreadsheetData, {
    header: result.generatedColumns,
  });

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Document Content');

  const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  return new Blob([wbout], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

/**
 * Triggers native download of the generated Excel spreadsheet
 */
export function downloadDocxSpreadsheet(result: DocxScanResult): void {
  const blob = generateDocxSpreadsheetBlob(result);
  const cleanName = result.filename.replace(/\.[^/.]+$/, '');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${cleanName}_spreadsheet.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
