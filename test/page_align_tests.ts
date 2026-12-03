import assert from 'node:assert';
import { alignPdfPages, cleanPdfPages } from '../src/utils/pageAlign';

// Word text: 6 paragraphs; the PDF splits them over 3 pages, with a running header and page numbers
const paras = ['TITLE ONE', 'Alpha beta gamma delta.', 'Second heading', 'Epsilon zeta eta theta iota kappa lambda mu.', 'Third heading', 'Final words here.'];
const pdf = [
  ['Lit Auditor', 'TITLE ONE', 'Alpha beta gamma delta.', '1'],
  ['Lit Auditor', 'Second heading', 'Epsilon zeta eta theta iota', '2'],
  ['Lit Auditor', 'kappa lambda mu.', 'Third heading', 'Final words here.', '3'],
];
let r = alignPdfPages(paras, pdf);
assert.deepStrictEqual(r.problems, []);
assert.strictEqual(r.starts[0], 0);
assert.strictEqual(r.starts[1], 2); // a page that starts at a paragraph
assert.strictEqual(r.starts[2], 3); // a page that starts in the middle of paragraph 3
assert.ok(r.mid[2]);
assert.strictEqual(paras[3].slice(r.offsets[2]!).startsWith('kappa'), true); // cut at the right word

// header and page-number lines are not mistaken for page text
const cleaned = cleanPdfPages(pdf);
assert.strictEqual(cleaned[1][0], 'Second heading');

// identical repeated paragraphs: the one where the previous page ended is chosen
const rep = ['Yes', 'Intro line one', 'Yes', 'Intro line two', 'Yes'];
r = alignPdfPages(rep, [['Yes', 'Intro line one'], ['Yes', 'Intro line two'], ['Yes']]);
assert.deepStrictEqual(r.starts, [0, 2, 4]);

// a page that is not in the Word file is reported, never silently skipped
r = alignPdfPages(paras, [['TITLE ONE', 'Alpha beta gamma delta.'], ['Something else entirely that is not here']]);
assert.ok(r.problems.length > 0);

// blank PDF page is reported as blank
r = alignPdfPages(paras, [['TITLE ONE', 'Alpha beta gamma delta.'], [], ['Second heading']]);
assert.deepStrictEqual(r.blankPages, [2]);
console.log('page align tests passed');
