import assert from 'node:assert';
import { checkPagination } from '../src/utils/docxParser';
import type { DocxScanResult } from '../src/types';

const scan = (pages: number, declared: number | null): DocxScanResult => ({
  filename: 't.docx',
  pages: Array.from({ length: pages }, (_, i) => ({ pageNumber: i + 1, blocks: [], occurrences: {} })),
  detectedStyles: [],
  maxOccurrences: {},
  generatedColumns: [],
  spreadsheetData: [],
  pagination: { declaredPageCount: declared, boundaries: { pageBreak: 0, pageBreakBefore: 0, sectionBreak: 0, renderedBreak: 0 } },
});

// 26 pages, 26 records -> ok
let c = checkPagination(scan(26, 26), 26);
assert.ok(c.ok);
assert.strictEqual(c.missingRecords, 0);

// 26 pages but only 19 records -> blocked, 7 missing
c = checkPagination(scan(26, null), 19);
assert.ok(!c.ok);
assert.strictEqual(c.missingRecords, 7);
assert.ok(c.problems[0].includes('7 page(s) would be missing'));

// the file says 26 pages but only 19 were found -> blocked
c = checkPagination(scan(19, 26), 19);
assert.ok(!c.ok);

// a stale, too-small page count in the file proves nothing
c = checkPagination(scan(26, 1), 26);
assert.ok(c.ok);

// extra rows are reported too
c = checkPagination(scan(3, null), 5);
assert.ok(!c.ok);
console.log('docx pagination tests passed');
