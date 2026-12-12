import assert from 'node:assert';
import { buildLabelSheet } from '../src/utils/labelDocument';
import { sortByName } from '../src/utils/imageOrder';
import type { DocxPageScan } from '../src/types';

const page = (...lines: string[]): DocxPageScan => ({
  pageNumber: 1,
  blocks: lines.map((text) => ({ style: 'Normal Text', text })),
  occurrences: {},
});

const five = ['Title', 'Subtitle', ...[1, 2, 3, 4, 5].flatMap((n) => [`List ${n}`, `Explanation ${n}`])];
const pin = (t: string) => page(...five.map((f) => `${f}: ${t} ${f}`));

// five-item explanation listicle, 50 pages = 50 rows, columns in order
let r = buildLabelSheet(Array.from({ length: 50 }, (_, i) => pin(`p${i}`)), Array(50).fill(five));
assert.deepStrictEqual(r.errors, []);
assert.deepStrictEqual(r.headers, five);
assert.strictEqual(r.rows.length, 50);
assert.strictEqual(r.rows[49]['Explanation 5'], 'p49 Explanation 5');

// title + subtitle, bold labels, text continuing on the next line, colon inside the value
r = buildLabelSheet([page('**Title:** Grow: fast', '**Subtitle: Five ways**', 'and one more')], [['Title', 'Subtitle']]);
assert.deepStrictEqual(r.errors, []);
assert.strictEqual(r.rows[0].Title, 'Grow: fast');
assert.strictEqual(r.rows[0].Subtitle, '**Five ways**\nand one more');

// duplicate, unknown, unlabelled
r = buildLabelSheet([page('Intro words', 'Title: A', 'Title: B', 'List 9: x')], [['Title']]);
assert.strictEqual(r.errors.length, 3);

// missing, wrong order, empty value, blank page
r = buildLabelSheet([page('Subtitle: s', 'Title:'), page()], [['Title', 'Subtitle'], ['Title', 'Subtitle']]);
assert.deepStrictEqual(r.errors, []);
assert.ok(r.warnings.some((w) => w.includes('different order')));
assert.ok(r.warnings.some((w) => w.includes('is empty')));
assert.ok(r.warnings.some((w) => w.includes('blank')));
assert.strictEqual(r.rows.length, 2);

// different structures per image; a label on the wrong image is an error
r = buildLabelSheet([page('Title: a'), page('Title: b', 'CTA: go')], [['Title', 'CTA'], ['Title']]);
assert.ok(r.errors.some((e) => e.includes('image 2 has no "CTA"')));

assert.deepStrictEqual(sortByName([{ name: 'pin 10' }, { name: 'pin 2' }, { name: 'pin 1' }]).map((f) => f.name), ['pin 1', 'pin 2', 'pin 10']);
console.log('label document tests passed');
