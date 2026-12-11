/**
 * Extra text thickness that works with any font: the letters get an outline in their own colour.
 */
export const MAX_BOLDNESS = 10;

export const clampBoldness = (n: number) => Math.max(0, Math.min(MAX_BOLDNESS, Math.round(n)));

/** Outline width in pixels for a given level and font size. */
export const boldStrokeWidth = (level: number | undefined, fontSizePx: number) =>
  clampBoldness(level || 0) * 0.006 * fontSizePx;
