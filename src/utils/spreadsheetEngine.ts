/**
 * Litdom Batch Studio - Spreadsheet Engine
 * UTF-8 CSV & ArrayBuffer XLSX parsing with SheetJS.
 * Immediate 1:1 row-to-design mapping, fuzzy & alias matching, positional fallback,
 * and reconciliation.
 */

import { applyListMarkers, listKindFromLabel } from './listFormat';
import * as XLSX from 'xlsx';
import { TextBoxTemplate, DesignPage, TextRun } from '../types';

export interface ParsedSpreadsheet {
  filename: string;
  headers: string[];
  rows: Record<string, string>[];
}

export interface AutoMappingResult {
  mappings: Record<string, string>; // fieldLabel -> column header (or empty string if not mapped)
  usedHeaders: Set<string>;
  unusedHeaders: string[];
  matchedByName: boolean;
}

export interface PopulationResult {
  pages: DesignPage[];
  totalDesigns: number;
  totalRows: number;
  statusMessage: string;
  statusType: 'exact' | 'fewer_rows' | 'more_rows' | 'empty';
  excessRowCount: number;
  unfilledDesignStart: number;
}

// Canonical Aliases for Common Design Fields
const FIELD_ALIASES: Record<string, string[]> = {
  cta: ['cta', 'button', 'action', 'btn', 'calltoaction', 'link', 'bouton', 'url'],
  title: ['title', 'headline', 'heading', 'header', 'titre', 'maintitle', 'name', 'titre1'],
  subtitle: ['subtitle', 'subhead', 'subheadline', 'tagline', 'subtext', 'secondline', 'soustitre'],
  paragraph1: ['paragraph1', 'p1', 'paragraph', 'body', 'desc', 'description', 'copy', 'content', 'text', 'para1'],
  paragraph2: ['paragraph2', 'p2', 'body2', 'desc2', 'para2'],
  paragraph3: ['paragraph3', 'p3', 'body3', 'desc3', 'para3'],
  footer: ['footer', 'disclaimer', 'footnote', 'bottom', 'copyright', 'pieddepage'],
};

function normalizeString(str: string): string {
  return str.toLowerCase().replace(/[^a-z0-9]/g, '').trim();
}

/**
 * Make headers unique if duplicate columns exist
 */
function makeHeadersUnique(rawHeaders: string[]): string[] {
  const counts: Record<string, number> = {};
  return rawHeaders.map((h, i) => {
    const clean = (h || `Column_${i + 1}`).trim();
    if (counts[clean] === undefined) {
      counts[clean] = 1;
      return clean;
    } else {
      counts[clean] += 1;
      return `${clean}_${counts[clean]}`;
    }
  });
}

/**
 * Parse CSV (as UTF-8 text) or Excel file (.xlsx, .xls)
 */
export async function parseSpreadsheetFile(file: File): Promise<ParsedSpreadsheet> {
  const isCsv = file.name.toLowerCase().endsWith('.csv');
  let workbook: XLSX.WorkBook;

  if (isCsv) {
    // Read CSV as UTF-8 text so emoji, accents, and symbols survive
    const text = await file.text();
    workbook = XLSX.read(text, {
      type: 'string',
      raw: true,
      codepage: 65001, // UTF-8
    });
  } else {
    // Read Excel as ArrayBuffer
    const buffer = await file.arrayBuffer();
    workbook = XLSX.read(buffer, {
      type: 'array',
      raw: true,
      cellDates: true,
    });
  }

  const sheetName = workbook.SheetNames[0];
  if (!sheetName) {
    throw new Error('Spreadsheet contains no sheets or readable data.');
  }

  const sheet = workbook.Sheets[sheetName];
  const rawMatrix: any[][] = XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    defval: '',
    raw: true,
    blankrows: true,
  });

  if (!rawMatrix || rawMatrix.length === 0) {
    throw new Error('The spreadsheet is empty.');
  }

  // Find first non-empty row as header
  let headerRowIndex = -1;
  for (let r = 0; r < rawMatrix.length; r++) {
    const row = rawMatrix[r];
    if (Array.isArray(row) && row.some((cell) => cell !== null && cell !== undefined && String(cell).trim() !== '')) {
      headerRowIndex = r;
      break;
    }
  }

  if (headerRowIndex === -1) {
    throw new Error('No column headers could be found in the spreadsheet.');
  }

  const rawHeaders = rawMatrix[headerRowIndex].map((c) => String(c ?? '').trim());
  const headers = makeHeadersUnique(rawHeaders);

  const rows: Record<string, string>[] = [];
  for (let r = headerRowIndex + 1; r < rawMatrix.length; r++) {
    const rowData = rawMatrix[r];
    if (!Array.isArray(rowData)) continue;

    // Check if entire row is blank
    const isBlank = rowData.every(
      (c) => c === null || c === undefined || String(c).trim() === ''
    );
    // Blank rows in the middle are kept: a blank page in the document is a blank row here, and
    // dropping it would shift every later page up by one. Trailing blanks are trimmed below.
    void isBlank;

    const rowObj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const colName = headers[c];
      const cellValue = rowData[c];
      // Keep empty cells as clean empty strings
      rowObj[colName] =
        cellValue !== null && cellValue !== undefined ? String(cellValue).trim() : '';
    }
    rows.push(rowObj);
  }

  return {
    filename: file.name,
    headers,
    rows: trimTrailingBlankRows(rows),
  };
}

/**
 * Removes fully blank rows from the END only. Blank rows in the middle stand for blank pages and
 * must stay so that row N keeps matching page N.
 */
export function trimTrailingBlankRows<T extends Record<string, unknown>>(rows: T[]): T[] {
  let end = rows.length;
  while (
    end > 0 &&
    Object.values(rows[end - 1]).every((v) => v === null || v === undefined || String(v).trim() === '')
  ) {
    end--;
  }
  return rows.slice(0, end);
}

/**
 * The text fields that really exist on the designs, first page first. The shared template can
 * still list boxes that were deleted from the pages (an old CTA), so it is only a fallback.
 */
export function fieldsOnPages(pages: DesignPage[], template: TextBoxTemplate[] = []): TextBoxTemplate[] {
  const seen = new Map<string, TextBoxTemplate>();
  for (const box of pages.flatMap((p) => p.textBoxes || [])) {
    if (box.elementType && box.elementType !== 'text') continue;
    if (!seen.has(box.fieldLabel)) seen.set(box.fieldLabel, box);
  }
  return seen.size > 0 ? Array.from(seen.values()) : template;
}

/**
 * Only projects the app laid out itself (from a sheet or a Word document) may be re-stacked.
 * In image projects the user places every box, and filling must never move one.
 */
export function isAppLaidOut(projectId: string): boolean {
  return projectId.startsWith('proj_sheet_') || projectId.startsWith('proj_docx_');
}

/**
 * Auto-map headings to field labels:
 * 1-3. Same name, ignoring case, spaces and punctuation (all fields, before any alias)
 * 4. Aliases (e.g. Button -> CTA, Headline -> Title)
 * 5. If NOTHING matches by name, map by column order!
 */
export function calculateAutoMappings(
  template: TextBoxTemplate[],
  headers: string[]
): AutoMappingResult {
  const mappings: Record<string, string> = {};
  const usedHeaders = new Set<string>();

  let anyMatchedByName = false;

  // Same-name matches are claimed for EVERY field first, so a looser alias match on an earlier
  // box can never take the column that belongs to a later one.
  for (const box of template) {
    const header =
      headers.find((h) => !usedHeaders.has(h) && h === box.fieldLabel) ||
      headers.find((h) => !usedHeaders.has(h) && normalizeString(h) === normalizeString(box.fieldLabel));
    if (header) {
      mappings[box.fieldLabel] = header;
      usedHeaders.add(header);
      anyMatchedByName = true;
    }
  }

  for (const box of template) {
    const fieldLabel = box.fieldLabel;
    if (mappings[fieldLabel]) continue;
    const normField = normalizeString(fieldLabel);

    // 4. Aliases
    let aliasMatch: string | undefined;
    for (const [canonical, aliases] of Object.entries(FIELD_ALIASES)) {
      if (normField === canonical || aliases.includes(normField)) {
        aliasMatch = headers.find(
          (h) => !usedHeaders.has(h) && aliases.includes(normalizeString(h))
        );
        if (aliasMatch) break;
      }
    }

    if (aliasMatch) {
      mappings[fieldLabel] = aliasMatch;
      usedHeaders.add(aliasMatch);
      anyMatchedByName = true;
      continue;
    }

    mappings[fieldLabel] = '';
  }

  // 5. Positional fallback: If NOTHING matched by name at all, map by column order
  if (!anyMatchedByName && headers.length > 0) {
    template.forEach((box, idx) => {
      if (idx < headers.length) {
        mappings[box.fieldLabel] = headers[idx];
        usedHeaders.add(headers[idx]);
      }
    });
  }

  const unusedHeaders = headers.filter((h) => !usedHeaders.has(h));

  return {
    mappings,
    usedHeaders,
    unusedHeaders,
    matchedByName: anyMatchedByName,
  };
}

/**
 * Parse markdown cell markers into plain text and TextRun array:
 * **bold**, *italic*, __underline__, ~~strike~~
 */
export function parseMarkdownRuns(cellText: string): { plainText: string; runs: TextRun[] } {
  if (!cellText) {
    return { plainText: '', runs: [] };
  }

  // Regex for **bold**, *italic*, __underline__, ~~strike~~
  const regex = /(\*\*([^*]+?)\*\*|\*([^*]+?)\*|__([^_]+?)__|~~([^~]+?)~~)/g;
  const runs: TextRun[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(cellText)) !== null) {
    const matchIndex = match.index;
    if (matchIndex > lastIndex) {
      const textBefore = cellText.slice(lastIndex, matchIndex);
      if (textBefore) runs.push({ text: textBefore });
    }

    if (match[2] !== undefined) {
      // **bold**
      runs.push({ text: match[2], bold: true });
    } else if (match[3] !== undefined) {
      // *italic*
      runs.push({ text: match[3], italic: true });
    } else if (match[4] !== undefined) {
      // __underline__
      runs.push({ text: match[4], underline: true });
    } else if (match[5] !== undefined) {
      // ~~strike~~
      runs.push({ text: match[5], strike: true });
    }

    lastIndex = matchIndex + match[0].length;
  }

  if (lastIndex < cellText.length) {
    const remaining = cellText.slice(lastIndex);
    if (remaining) runs.push({ text: remaining });
  }

  if (runs.length === 0) {
    runs.push({ text: cellText });
  }

  const plainText = runs.map((r) => r.text).join('');
  return { plainText, runs };
}

/**
 * Apply mapped spreadsheet rows immediately to design pages:
 * Row 1 -> Design 1, Row 2 -> Design 2, etc.
 * Converts markdown markers (**bold**, *italic*, __underline__, ~~strike~~) into rich text runs.
 * Empty cells remain empty strings; text styles and background images are 100% preserved.
 */
export function populateDesignsFromSpreadsheet(
  pages: DesignPage[],
  rows: Record<string, string>[],
  baseMappings: Record<string, string>,
  template: TextBoxTemplate[] = []
): PopulationResult {
  const totalDesigns = pages.length;
  const totalRows = rows.length;

  // Every sheet column that has no explicit mapping yet but exactly matches the label of a text
  // box on ANY page is mapped to that box. Without this, a box that exists on page 2 but not on
  // the shared template stays unmapped and never receives its row's text.
  const mappings: Record<string, string> = { ...baseMappings };
  if (totalRows > 0) {
    const sheetHeaders = Object.keys(rows[0]);
    const labelsOnPages = new Set<string>();
    for (const p of pages) for (const b of p.textBoxes || []) labelsOnPages.add(b.fieldLabel);
    for (const label of labelsOnPages) {
      if (label in mappings) continue; // respect explicit choices, including "not mapped"
      const header =
        sheetHeaders.find((h) => h === label) ||
        sheetHeaders.find((h) => normalizeString(h) === normalizeString(label));
      if (header) mappings[label] = header;
    }
  }

  // Donor boxes (geometry & style) for fields a page is missing: the shared template first,
  // otherwise the first page that has a box with that label.
  const donorFor = (label: string): TextBoxTemplate | undefined =>
    template.find((b) => b.fieldLabel === label) ||
    pages.flatMap((p) => p.textBoxes || []).find((b) => b.fieldLabel === label);

  if (totalDesigns === 0) {
    return {
      pages: [],
      totalDesigns: 0,
      totalRows,
      statusMessage: 'No design pages uploaded yet to populate.',
      statusType: 'empty',
      excessRowCount: totalRows,
      unfilledDesignStart: 1,
    };
  }

  const updatedPages: DesignPage[] = pages.map((page, idx) => {
    // If there is a corresponding row, update mapped fields
    if (idx < totalRows) {
      const row = rows[idx];
      const updatedValues = { ...page.values };
      const updatedRichValues = { ...(page.richValues || {}) };

      for (const [fieldLabel, colName] of Object.entries(mappings)) {
        if (colName && row[colName] !== undefined) {
          // "List Bullet" / "List Number" columns or fields get their markers automatically
          const listKind = listKindFromLabel(colName) || listKindFromLabel(fieldLabel);
          const rawCell = listKind ? applyListMarkers(row[colName] || '', listKind) : row[colName];
          const { plainText, runs: parsedRuns } = parseMarkdownRuns(rawCell);
          updatedValues[fieldLabel] = plainText;

          // Preserve existing word styling if word text stays the same
          const existingRuns = page.richValues?.[fieldLabel];
          if (existingRuns && existingRuns.length > 0) {
            const wordStyleMap = new Map<string, Partial<TextRun>>();
            for (const r of existingRuns) {
              const trimmed = r.text.trim();
              if (
                trimmed &&
                (r.bold || r.italic || r.underline || r.strike || r.color || r.fontFamily || r.fontSize || r.letterSpacing || r.boldness || r.effects)
              ) {
                wordStyleMap.set(trimmed.toLowerCase(), {
                  bold: r.bold,
                  italic: r.italic,
                  underline: r.underline,
                  strike: r.strike,
                  color: r.color,
                  fontFamily: r.fontFamily,
                  fontSize: r.fontSize,
                  letterSpacing: r.letterSpacing,
                  boldness: r.boldness,
                  effects: r.effects,
                });
              }
            }

            const preservedRuns: TextRun[] = [];
            for (const pr of parsedRuns) {
              const parts = pr.text.split(/(\s+)/);
              for (const part of parts) {
                if (!part) continue;
                const match = wordStyleMap.get(part.trim().toLowerCase());
                if (match && /\S/.test(part)) {
                  preservedRuns.push({
                    text: part,
                    ...match,
                    bold: pr.bold !== undefined ? pr.bold : match.bold,
                    italic: pr.italic !== undefined ? pr.italic : match.italic,
                    underline: pr.underline !== undefined ? pr.underline : match.underline,
                    strike: pr.strike !== undefined ? pr.strike : match.strike,
                  });
                } else {
                  preservedRuns.push({
                    text: part,
                    bold: pr.bold,
                    italic: pr.italic,
                    underline: pr.underline,
                    strike: pr.strike,
                  });
                }
              }
            }
            updatedRichValues[fieldLabel] = preservedRuns;
          } else {
            updatedRichValues[fieldLabel] = parsedRuns;
          }
        }
      }

      // A cell that just got text but whose box does not exist on this page gets a box, so the
      // sheet's content is never silently invisible. Boxes the user deleted on purpose (they
      // already had text) are not brought back.
      let updatedBoxes = page.textBoxes;
      if (page.textBoxes && page.textBoxes.length > 0) {
        const added: TextBoxTemplate[] = [];
        for (const [fieldLabel, colName] of Object.entries(mappings)) {
          if (!colName) continue;
          const cell = (row[colName] ?? '').trim();
          const hadText = (page.values?.[fieldLabel] ?? '').trim() !== '';
          const hasBox = page.textBoxes.some((b) => b.fieldLabel === fieldLabel);
          if (!cell || hadText || hasBox) continue;
          const donor = donorFor(fieldLabel);
          if (!donor || (donor.elementType && donor.elementType !== 'text')) continue;
          added.push({
            ...JSON.parse(JSON.stringify(donor)),
            id: `box_${page.id}_${added.length}_${Math.random().toString(36).substring(2, 6)}`,
          });
        }
        if (added.length > 0) updatedBoxes = [...page.textBoxes, ...added];
      }

      return {
        ...page,
        ...(updatedBoxes ? { textBoxes: updatedBoxes } : {}),
        values: updatedValues,
        richValues: updatedRichValues,
      };
    }

    // If fewer rows than designs, leave page unchanged
    return page;
  });

  let statusMessage = `${totalDesigns} designs · ${totalRows} rows`;
  let statusType: 'exact' | 'fewer_rows' | 'more_rows' = 'exact';
  let excessRowCount = 0;
  let unfilledDesignStart = totalRows + 1;

  if (totalRows < totalDesigns) {
    statusType = 'fewer_rows';
    statusMessage = `Designs ${totalRows + 1}–${totalDesigns} have no row and were left unchanged`;
  } else if (totalRows > totalDesigns) {
    excessRowCount = totalRows - totalDesigns;
    statusType = 'more_rows';
    statusMessage = `${excessRowCount} row${excessRowCount > 1 ? 's have' : ' has'} no design`;
  }

  return {
    pages: updatedPages,
    totalDesigns,
    totalRows,
    statusMessage,
    statusType,
    excessRowCount,
    unfilledDesignStart,
  };
}
