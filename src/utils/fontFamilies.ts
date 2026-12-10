/**
 * Litdom Batch Studio - groups font files into families with versions (pure, no DOM).
 *
 * Every file keeps its own CSS name ("Lato", "Lato Bold", "Lato Light Italic"), so one version can
 * never overwrite another. "Lato" is the family; "Bold" is the version.
 */

import { StoredFontRecord } from '../types';

export interface FontIdentity {
  family: string;
  variant: string;
}

const WEIGHTS: [RegExp, number][] = [
  [/thin|hairline/i, 100],
  [/(extra|ultra)\s*light/i, 200],
  [/light/i, 300],
  [/medium/i, 500],
  [/(semi|demi)\s*bold/i, 600],
  [/(extra|ultra)\s*bold/i, 800],
  [/black|heavy/i, 900],
  [/bold/i, 700],
];

const STYLE_WORDS =
  /^((thin|hairline|extra|ultra|semi|demi|light|regular|medium|bold|black|heavy|italic|oblique|book|variable|variablefont|wght|wdth|opsz|slnt|ital)\s*)+$/i;

const spaced = (s: string) =>
  s
    .replace(/[_]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();

const stem = (fileName: string) => fileName.replace(/\.[^/.]+$/, '');

/** Reads names from a .ttf / .otf 'name' table. Returns {} for other formats. */
function readNameTable(buffer: ArrayBuffer): Record<number, string> {
  const out: Record<number, string> = {};
  try {
    const view = new DataView(buffer);
    const version = view.getUint32(0);
    if (version !== 0x00010000 && version !== 0x74727565 && version !== 0x4f54544f) return out;
    let table = 0;
    for (let i = 0; i < view.getUint16(4); i++) {
      if (view.getUint32(12 + i * 16) === 0x6e616d65) table = view.getUint32(12 + i * 16 + 8);
    }
    if (!table) return out;
    const strings = table + view.getUint16(table + 4);
    const fromWindows = new Set<number>();
    for (let i = 0; i < view.getUint16(table + 2); i++) {
      const rec = table + 6 + i * 12;
      const platform = view.getUint16(rec);
      const language = view.getUint16(rec + 4);
      const id = view.getUint16(rec + 6);
      const length = view.getUint16(rec + 8);
      const at = strings + view.getUint16(rec + 10);
      let text = '';
      if (platform === 3 || platform === 0) {
        for (let j = 0; j + 1 < length; j += 2) text += String.fromCharCode(view.getUint16(at + j));
      } else {
        for (let j = 0; j < length; j++) text += String.fromCharCode(view.getUint8(at + j));
      }
      text = text.trim();
      if (!text) continue;
      const english = platform === 3 && language === 0x0409;
      if (!out[id] || (english && !fromWindows.has(id))) out[id] = text;
      if (english) fromWindows.add(id);
    }
  } catch {
    // unreadable table: the file name is used instead
  }
  return out;
}

/** Family and version of a font file: from inside the file, else from its name. */
export function readFontIdentity(buffer: ArrayBuffer, fileName: string): FontIdentity {
  const names = readNameTable(buffer);
  const parts = stem(fileName).split('-');
  const tail = parts.length > 1 ? spaced(parts[parts.length - 1].replace(/Italic$/, ' Italic')) : '';
  const tailIsStyle = STYLE_WORDS.test(tail);

  const family = (names[16] || names[1] || spaced(tailIsStyle ? parts.slice(0, -1).join(' ') : stem(fileName).replace(/-/g, ' ')))
    .replace(/["\\]/g, '')
    .trim();
  let variant = spaced((names[17] || names[2] || (tailIsStyle ? tail : '') || 'Regular').replace(/Italic$/, ' Italic'));

  if (/variablefont|\[.*\]/i.test(fileName)) {
    variant = /italic/i.test(fileName) ? 'Variable Italic' : 'Variable';
  }
  return { family: family || 'Custom Font', variant };
}

/** Sort position: thin to black, upright before italic. */
export function variantRank(variant: string): number {
  const weight = WEIGHTS.find(([re]) => re.test(variant))?.[1] ?? 400;
  return weight * 10 + (/italic|oblique/i.test(variant) ? 1 : 0) + (/variable|\(/i.test(variant) ? 2 : 0);
}

/** The version used when the family name itself is tapped: the closest to Regular. */
export function primaryFace<T extends { variant?: string }>(faces: T[]): T {
  const distance = (f: T) => Math.abs(variantRank(f.variant || 'Regular') - 4000);
  return faces.reduce((a, b) => (distance(b) < distance(a) ? b : a));
}

const faceName = (family: string, variant: string) => (variant === 'Regular' ? family : `${family} ${variant}`);

/** Gives a new file a version label and CSS name that no other stored file is using. */
export function nameNewFace(
  identity: FontIdentity,
  fileName: string,
  existing: StoredFontRecord[]
): { familyName: string; family: string; variant: string } {
  const { family } = identity;
  const taken = new Set(existing.map((r) => r.familyName.toLowerCase()));
  let variant = identity.variant;
  if (taken.has(faceName(family, variant).toLowerCase())) {
    variant = `${identity.variant} (${stem(fileName).replace(/["\\]/g, '')})`;
    for (let n = 2; taken.has(faceName(family, variant).toLowerCase()); n++) variant = `${identity.variant} (${n})`;
  }
  return { family, variant, familyName: faceName(family, variant) };
}

/**
 * Names fonts uploaded before versions existed (they could all be called "Lato"). One of each
 * family keeps the plain name, so designs that already use it still find a font.
 */
export function nameLegacyFaces(
  legacy: { record: StoredFontRecord; identity: FontIdentity }[],
  named: StoredFontRecord[]
): StoredFontRecord[] {
  const done: StoredFontRecord[] = [];
  const ordered = [...legacy].sort((a, b) => variantRank(a.identity.variant) - variantRank(b.identity.variant));
  const groups = new Map<string, typeof legacy>();
  for (const item of ordered) {
    // A name the user typed by hand is kept as its own family
    const stored = item.record.familyName;
    const family = legacy.filter((l) => l.record.familyName === stored).length > 1 || stored === item.identity.family
      ? item.identity.family
      : stored;
    const list = groups.get(family) || [];
    list.push({ record: item.record, identity: { family, variant: item.identity.variant } });
    groups.set(family, list);
  }
  for (const [family, items] of groups) {
    const plainTaken = named.some((r) => r.familyName === family);
    const keeper = plainTaken ? null : primaryFace(items.map((i) => ({ ...i, variant: i.identity.variant })));
    if (keeper) done.push({ ...keeper.record, family, variant: keeper.identity.variant, familyName: family });
    for (const item of items) {
      if (keeper && item.record.id === keeper.record.id) continue;
      done.push({ ...item.record, ...nameNewFace(item.identity, item.record.fileName, [...named, ...done]) });
    }
  }
  return done;
}

export function groupFontFamilies(records: StoredFontRecord[]): { family: string; faces: StoredFontRecord[] }[] {
  const groups = new Map<string, StoredFontRecord[]>();
  for (const r of records) {
    const key = r.family || r.familyName;
    groups.set(key, [...(groups.get(key) || []), r]);
  }
  return Array.from(groups, ([family, faces]) => ({
    family,
    faces: faces.sort((a, b) => variantRank(a.variant || 'Regular') - variantRank(b.variant || 'Regular')),
  })).sort((a, b) => a.family.localeCompare(b.family));
}
