import type { VisioDocument } from "./model.js";

/** Visio's built-in colour table (indices 0 to 23). */
const INDEXED = [
  "#000000", "#ffffff", "#ff0000", "#00ff00", "#0000ff", "#ffff00", "#ff00ff", "#00ffff",
  "#800000", "#008000", "#000080", "#808000", "#800080", "#008080", "#c0c0c0", "#e6e6e6",
  "#cdcdcd", "#b3b3b3", "#9a9a9a", "#808080", "#666666", "#4d4d4d", "#333333", "#1a1a1a",
];

/**
 * Turn a cached colour cell value into a CSS colour.
 * Returns `undefined` for values that need the theme ("Themed") or that are
 * not understood, so the caller can pick a default.
 */
export function parseColor(doc: Pick<VisioDocument, "colors">, value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const v = value.trim();
  if (/^#[0-9a-f]{6}$/i.test(v)) return v.toLowerCase();
  if (/^\d+$/.test(v)) {
    const index = Number(v);
    return doc.colors.get(index) ?? INDEXED[index];
  }
  const rgb = /^RGB\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i.exec(v);
  if (rgb) {
    const hex = (s: string | undefined) => Math.min(255, Number(s)).toString(16).padStart(2, "0");
    return `#${hex(rgb[1])}${hex(rgb[2])}${hex(rgb[3])}`;
  }
  return undefined;
}
