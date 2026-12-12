/**
 * Litdom Batch Studio - "does the text fit?" check. Report only: nothing is moved or shrunk.
 */

import { DesignPage, TextBoxTemplate } from '../types';
import { computeTextBoxLayout, preloadTemplateFonts } from './canvasEngine';

export async function findFitProblems(
  pages: DesignPage[],
  template: TextBoxTemplate[] = [],
  indices?: number[]
): Promise<string[]> {
  const problems: string[] = [];
  const ctx = document.createElement('canvas').getContext('2d');
  for (const idx of indices ?? pages.map((_, i) => i)) {
    const page = pages[idx];
    if (!page) continue;
    const boxes = page.textBoxes && page.textBoxes.length > 0 ? page.textBoxes : template;
    try {
      await preloadTemplateFonts(boxes, page.richValues);
    } catch {}
    const W = 1000;
    const H = Math.max(1, Math.round(W * ((page.height || 1920) / (page.width || 1080))));
    const placed: { label: string; x: number; y: number; w: number; h: number }[] = [];
    for (const box of boxes) {
      if (box.elementType && box.elementType !== 'text') continue;
      if (!(page.values?.[box.fieldLabel] ?? '').trim()) continue;
      const l = computeTextBoxLayout(ctx, box, page, W, H);
      const r = { label: box.fieldLabel, x: l.boxX, y: l.boxY, w: l.boxW, h: l.computedHeightPx };
      if (r.y + r.h > H + 2 || r.y < -2 || r.x < -2 || r.x + r.w > W + 2) {
        problems.push(`Page ${idx + 1}: "${r.label}" runs off the page.`);
      }
      for (const o of placed) {
        const across = Math.min(o.x + o.w, r.x + r.w) - Math.max(o.x, r.x);
        const down = Math.min(o.y + o.h, r.y + r.h) - Math.max(o.y, r.y);
        if (across > 4 && down > 4) problems.push(`Page ${idx + 1}: "${o.label}" and "${r.label}" overlap.`);
      }
      placed.push(r);
    }
  }
  return problems;
}
