/**
 * Text measuring with the fonts the browser really draws with, so that
 * lines wrap where they will be shown. The core's own estimate is used
 * when no canvas is available.
 */
import { setTextMeasurer, type FontSpec } from "@openvisio/core";

const MAX_CACHE = 20000;

export function installCanvasMeasurer(): void {
  const canvas = typeof document !== "undefined" ? document.createElement("canvas") : undefined;
  const ctx = canvas?.getContext("2d");
  if (!ctx) return;
  const cache = new Map<string, number>();
  // Widths measured while a web font was still loading are stale once it arrives.
  document.fonts?.addEventListener?.("loadingdone", () => cache.clear());
  setTextMeasurer((text: string, font: FontSpec) => {
    const css = `${font.italic ? "italic " : ""}${font.bold ? "bold " : ""}${font.size}px ${font.family ?? "Calibri, Arial, sans-serif"}`;
    const key = `${css}\u0000${text}`;
    const known = cache.get(key);
    if (known !== undefined) return known;
    ctx.font = css;
    const width = ctx.measureText(text).width;
    if (cache.size >= MAX_CACHE) cache.clear();
    cache.set(key, width);
    return width;
  });
}
