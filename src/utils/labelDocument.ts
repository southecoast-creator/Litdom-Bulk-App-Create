/**
 * Litdom Batch Studio - labelled document -> sheet for image projects (pure, no DOM).
 *
 * The person writes "Title: ...", "List 1: ...", "Explanation 1: ..." in Word / Docs, one page per
 * design. Each label that matches a placeholder becomes a column, each page becomes one row.
 * Nothing is guessed: anything that does not line up is reported with its page number.
 */

import { ColumnKey, orderColumnKeys } from './columnOrder';
import { parseMarkdownRuns } from './spreadsheetEngine';
import type { DocxPageScan, TextRun } from '../types';

export interface LabelSheet {
  headers: string[];
  rows: Record<string, string>[];
  /** Must be fixed in the document before a sheet can be downloaded */
  errors: string[];
  /** Worth checking, but the sheet is still correct for what the document says */
  warnings: string[];
}

const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Words that are clearly meant as a field name, so a typo is reported instead of becoming text */
const FIELD_WORDS = /^(title|subtitle|heading|subheading|list|explanation|paragraph|cta|footer|body|text|point|item|step|tip)\s*\d*$/i;

const EXCEL_CELL_LIMIT = 32767;

/** Cut the first n characters off formatted text and write the rest back with its markers */
function markdownFrom(runs: TextRun[], n: number): string {
  let skip = n;
  const rest: TextRun[] = [];
  for (const r of runs) {
    if (skip >= r.text.length) {
      skip -= r.text.length;
      continue;
    }
    rest.push({ ...r, text: r.text.slice(skip) });
    skip = 0;
  }
  return rest
    .map((r) => {
      const core = r.text.trim();
      const mark = r.bold ? '**' : r.italic ? '*' : r.underline ? '__' : r.strike ? '~~' : '';
      if (!core || !mark) return r.text;
      return r.text.replace(core, () => `${mark}${core}${mark}`);
    })
    .join('')
    .trim();
}

/**
 * pages: the pages of the scanned Word file.
 * placeholdersPerImage: the placeholder names on each uploaded image, in image order.
 */
export function buildLabelSheet(pages: DocxPageScan[], placeholdersPerImage: string[][]): LabelSheet {
  const errors: string[] = [];
  const warnings: string[] = [];
  const known = new Map<string, string>();
  for (const names of placeholdersPerImage) {
    for (const name of names) if (norm(name) && !known.has(norm(name))) known.set(norm(name), name);
  }

  const records: Record<string, string>[] = [];
  const sequences: ColumnKey[][] = [];

  pages.forEach((page, index) => {
    const at = `Page ${index + 1}`;
    const values: Record<string, string> = {};
    const order: string[] = [];
    let current: string | null = null;

    for (const block of page.blocks) {
      block.text.split('\n').forEach((line, lineIndex) => {
        const { plainText, runs } = parseMarkdownRuns(line);
        if (!plainText.trim()) return;
        const m = /^\s*([^:：]{1,40})[:：]/.exec(plainText);
        const label = m ? m[1].trim() : '';
        const field = label ? known.get(norm(label)) : undefined;

        if (m && field) {
          if (values[field] !== undefined) errors.push(`${at}: the label "${field}" appears twice.`);
          else order.push(field);
          const text = markdownFrom(runs, m[0].length);
          values[field] = values[field] ? `${values[field]}\n${text}` : text;
          current = field;
        } else if (m && FIELD_WORDS.test(label)) {
          errors.push(`${at}: "${label}:" does not match any placeholder on your images.`);
          current = null;
        } else if (current) {
          // Text under a label belongs to it. A new paragraph block keeps its blank line.
          const gap = !values[current] ? '' : lineIndex === 0 && block.afterBlank ? '\n\n' : '\n';
          values[current] += gap + line.trim();
        } else {
          errors.push(`${at}: "${plainText.trim().slice(0, 40)}" has no label in front of it.`);
        }
      });
    }

    // Row N is filled into image N (extra rows are copies of the last image)
    const own = placeholdersPerImage[Math.min(index, placeholdersPerImage.length - 1)] || [];
    const ownKeys = new Set(own.map(norm));
    if (order.length === 0 && page.blocks.length === 0) {
      warnings.push(`${at} is blank. It stays as an empty row.`);
    } else {
      for (const field of order) {
        if (!ownKeys.has(norm(field))) errors.push(`${at}: image ${index + 1} has no "${field}" placeholder.`);
        if (!values[field]) warnings.push(`${at}: "${field}" is empty.`);
      }
      const missing = own.filter((name) => values[known.get(norm(name)) as string] === undefined);
      if (missing.length) warnings.push(`${at}: nothing written for ${missing.join(', ')} (left empty).`);
      const imageOrder = own.map((n) => known.get(norm(n)) as string).filter((n) => order.includes(n));
      const written = order.filter((n) => ownKeys.has(norm(n)));
      if (imageOrder.join('|') !== written.join('|')) {
        warnings.push(`${at}: labels are in a different order from the placeholders. Each still goes to its own name.`);
      }
    }

    for (const field of order) {
      if (values[field].length > EXCEL_CELL_LIMIT) errors.push(`${at}: "${field}" is too long for one spreadsheet cell.`);
    }
    records.push(values);
    sequences.push(order.map((style) => ({ style, n: 0 })));
  });

  const headers = orderColumnKeys(sequences).map((k) => k.style);
  if (headers.length === 0) {
    errors.push(`No labels were found. Write each one like "${Array.from(known.values())[0] || 'Title'}: your text".`);
  }
  if (pages.length !== placeholdersPerImage.length) {
    warnings.push(`The document has ${pages.length} page(s) and you have ${placeholdersPerImage.length} design(s).`);
  }

  const rows = records.map((values) => Object.fromEntries(headers.map((h) => [h, values[h] ?? ''])));
  return { headers, rows, errors, warnings };
}
