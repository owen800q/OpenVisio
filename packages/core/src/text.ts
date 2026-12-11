/** Approximate text measuring and wrapping; no font metrics are available in the core. */

const NARROW = new Set("iljtfrI.,;:'|!()[]{} ".split(""));
const WIDE = new Set("mwMW@%".split(""));

/** Estimated advance width of a character, in em. */
function charWidth(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  if (code >= 0x2e80) return 1; // CJK and other full-width scripts
  if (NARROW.has(ch)) return 0.3;
  if (WIDE.has(ch)) return 0.85;
  if (ch >= "A" && ch <= "Z") return 0.65;
  return 0.52;
}

export interface FontSpec {
  /** Pixels. */
  size: number;
  bold?: boolean;
  italic?: boolean;
  /** CSS font-family list. */
  family?: string;
}

/** Measures text with real font metrics; returns `undefined` to use the estimate. */
export type TextMeasurer = (text: string, font: FontSpec) => number | undefined;

let measurer: TextMeasurer | undefined;

/**
 * Install a measurer with real font metrics, such as one that uses a canvas
 * in the browser. Without one, widths are estimated from character classes.
 */
export function setTextMeasurer(fn: TextMeasurer | undefined): void {
  measurer = fn;
}

export function measureText(text: string, fontSize: number, bold = false, family?: string, italic = false): number {
  if (measurer) {
    const font: FontSpec = { size: fontSize, bold, italic };
    if (family !== undefined) font.family = family;
    const width = measurer(text, font);
    if (width !== undefined && Number.isFinite(width)) return width;
  }
  let em = 0;
  for (const ch of text) em += charWidth(ch);
  return em * fontSize * (bold ? 1.06 : 1);
}

/** Break text into lines that fit `maxWidth` (pixels). Explicit newlines are kept. */
export function wrapText(text: string, maxWidth: number, fontSize: number, bold = false, family?: string): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r\n|\r|\n|\u2028/)) {
    if (!(maxWidth > 0) || measureText(paragraph, fontSize, bold, family) <= maxWidth) {
      lines.push(paragraph);
      continue;
    }
    // Tokens: runs of non-space characters, single full-width characters, spaces.
    const tokens = paragraph.match(/[\u2e80-\uffff]|[^\s\u2e80-\uffff]+|\s+/g) ?? [];
    let line = "";
    for (const token of tokens) {
      const candidate = line + token;
      if (line !== "" && measureText(candidate.trimEnd(), fontSize, bold, family) > maxWidth) {
        lines.push(line.trimEnd());
        line = token.trim() === "" ? "" : token;
      } else {
        line = candidate;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}
