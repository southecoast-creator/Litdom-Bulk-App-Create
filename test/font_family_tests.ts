import assert from 'node:assert';
import { readFontIdentity, nameNewFace, nameLegacyFaces, groupFontFamilies, primaryFace } from '../src/utils/fontFamilies';

const empty = new ArrayBuffer(0);
assert.deepStrictEqual(readFontIdentity(empty, 'Lato-BoldItalic.woff2'), { family: 'Lato', variant: 'Bold Italic' });

const library: any[] = [];
for (const file of ['Lato-Bold.woff', 'Lato-Italic.woff', 'Lato-Regular.woff', 'Lato-Light.woff']) {
  library.push({ id: file, fileName: file, ...nameNewFace(readFontIdentity(empty, file), file, library) });
}
assert.deepStrictEqual(library.map((f) => f.familyName), ['Lato Bold', 'Lato Italic', 'Lato', 'Lato Light']);
const groups = groupFontFamilies(library);
assert.strictEqual(groups.length, 1);
assert.deepStrictEqual(groups[0].faces.map((f) => f.variant), ['Light', 'Regular', 'Italic', 'Bold']);
assert.strictEqual(primaryFace(groups[0].faces).familyName, 'Lato');

// two files claiming the same version never share a name
const twin = nameNewFace({ family: 'Lato', variant: 'Regular' }, 'LatoAlt.ttf', library);
assert.ok(!library.some((f) => f.familyName === twin.familyName));

// older uploads all called "Lato": one keeps the name, the others get their own
const old = ['Bold', 'Regular', 'Italic'].map((v) => ({
  record: { id: v, familyName: 'Lato', fileName: `Lato-${v}.ttf` } as any,
  identity: { family: 'Lato', variant: v },
}));
const upgraded = nameLegacyFaces(old, []);
assert.strictEqual(upgraded.find((r) => r.id === 'Regular')!.familyName, 'Lato');
assert.deepStrictEqual(upgraded.map((r) => r.familyName).sort(), ['Lato', 'Lato Bold', 'Lato Italic']);
console.log('font family tests passed');
