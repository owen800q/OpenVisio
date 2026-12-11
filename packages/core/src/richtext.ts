/**
 * Text with per-run formatting. A shape's text is split into runs by the
 * Character and Paragraph rows they use (`cp` / `pp` markers in the file);
 * each run keeps its own font, size, colour and style, and each paragraph its
 * own alignment.
 */
import { parseColor } from "./color.js";
import type { VisioDocument } from "./model.js";
import type { ResolvedShape } from "./resolve.js";
import { measureText } from "./text.js";

export interface CharFormat {
  /** Pixels. */
  size: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: string;
  /** Opacity, 0 to 1. */
  opacity: number;
  /** Font name as stored, without fallbacks; `undefined` for the default font. */
  font?: string;
  /** CSS font-family list, with fallbacks. */
  family: string;
}

export interface TextPiece {
  text: string;
  format: CharFormat;
}

export interface TextLine {
  pieces: TextPiece[];
  width: number;
  /** Largest font size on the line, in pixels. */
  size: number;
  /** 0 left, 1 centre, 2 right, 3 justify (drawn as left). */
  align: number;
}

const DEFAULT_FAMILY = "Calibri, Arial, sans-serif";

export function fontFamily(font: string | undefined): string {
  return font && !/^\d+$/.test(font) && font !== "Themed"
    ? `'${font.replace(/['"\\<>&]/g, "")}', ${DEFAULT_FAMILY}`
    : DEFAULT_FAMILY;
}

/** The formatting of one Character row. */
export function charFormat(doc: VisioDocument, rs: ResolvedShape, cp: number, pxPerInch: number): CharFormat {
  const char = rs.row("Character", cp);
  const sizeIn = Number(char.get("Size")?.v);
  const style = Number(char.get("Style")?.v ?? "0") || 0;
  const name = char.get("Font")?.v;
  const trans = Number(char.get("ColorTrans")?.v);
  const format: CharFormat = {
    size: (Number.isFinite(sizeIn) && sizeIn > 0 ? sizeIn : 8 / 72) * pxPerInch,
    bold: (style & 1) !== 0,
    italic: (style & 2) !== 0,
    underline: (style & 4) !== 0,
    strike: char.get("Strikethru")?.v === "1",
    color: parseColor(doc, char.get("Color")?.v) ?? "#000000",
    opacity: Number.isFinite(trans) && trans > 0 ? Math.max(0, 1 - trans) : 1,
    family: fontFamily(name),
  };
  if (name && !/^\d+$/.test(name) && name !== "Themed") format.font = name;
  return format;
}

interface Paragraph {
  pp: number;
  pieces: TextPiece[];
}

/** Split the shape's runs into paragraphs of formatted pieces. */
export function paragraphs(doc: VisioDocument, rs: ResolvedShape, pxPerInch: number): Paragraph[] {
  const runs = rs.text() ?? [];
  const formats = new Map<number, CharFormat>();
  const formatOf = (cp: number) => {
    let f = formats.get(cp);
    if (!f) {
      f = charFormat(doc, rs, cp, pxPerInch);
      formats.set(cp, f);
    }
    return f;
  };
  const result: Paragraph[] = [];
  let current: Paragraph | undefined;
  for (const run of runs) {
    const parts = run.text.split(/\r\n|\r|\n|\u2028|\u2029/);
    parts.forEach((part, i) => {
      if (i > 0 || !current) {
        current = { pp: run.pp, pieces: [] };
        result.push(current);
      }
      if (part !== "") current.pieces.push({ text: part, format: formatOf(run.cp) });
    });
  }
  // A final line break does not start an empty paragraph that is shown.
  while (result.length > 0 && result[result.length - 1]?.pieces.length === 0) result.pop();
  return result;
}

function pieceWidth(piece: TextPiece): number {
  const f = piece.format;
  return measureText(piece.text, f.size, f.bold, f.family, f.italic);
}

/** Wrap paragraphs into lines no wider than `maxWidth` pixels. */
export function layoutLines(paras: Paragraph[], maxWidth: number, alignOf: (pp: number) => number): TextLine[] {
  const lines: TextLine[] = [];
  // An empty line is as tall as the text before it (or after it, at the start).
  let lastSize = paras.flatMap((p) => p.pieces)[0]?.format.size ?? 0;
  for (const para of paras) {
    const align = alignOf(para.pp);
    // Tokens keep the formatting of the piece they come from.
    const tokens: TextPiece[] = [];
    for (const piece of para.pieces) {
      for (const t of piece.text.match(/[\u2e80-\uffff]|[^\s\u2e80-\uffff]+|\s+/g) ?? []) {
        tokens.push({ text: t, format: piece.format });
      }
    }
    let line: TextPiece[] = [];
    const flush = () => {
      // Drop trailing spaces, as Visio does not show them at a line end.
      while (line.length > 0 && line[line.length - 1]?.text.trim() === "") line.pop();
      const merged: TextPiece[] = [];
      for (const p of line) {
        const last = merged[merged.length - 1];
        if (last && last.format === p.format) last.text += p.text;
        else merged.push({ ...p });
      }
      const size = merged.length > 0 ? merged.reduce((s, p) => Math.max(s, p.format.size), 0) : lastSize;
      lastSize = size;
      lines.push({ pieces: merged, width: merged.reduce((w, p) => w + pieceWidth(p), 0), size, align });
      line = [];
    };
    // Width of the line without its trailing spaces, and of those spaces.
    let width = 0;
    let spaces = 0;
    let wrapped = false;
    for (const token of tokens) {
      const w = pieceWidth(token);
      if (token.text.trim() === "") {
        // A wrapped line does not start with the space it was broken at.
        if (wrapped && line.length === 0) continue;
        line.push(token);
        spaces += w;
        continue;
      }
      if (line.length > 0 && maxWidth > 0 && width + spaces + w > maxWidth && width > 0) {
        flush();
        wrapped = true;
        width = 0;
        spaces = 0;
      }
      line.push(token);
      width += spaces + w;
      spaces = 0;
    }
    flush();
  }
  return lines;
}

/** Lay out formatted pieces of text (newlines start paragraphs) with one alignment. */
export function layoutPieces(pieces: TextPiece[], maxWidth: number, align = 1): TextLine[] {
  const paras: Paragraph[] = [{ pp: 0, pieces: [] }];
  for (const piece of pieces) {
    piece.text.split(/\r\n|\r|\n|\u2028/).forEach((part, i) => {
      if (i > 0) paras.push({ pp: 0, pieces: [] });
      if (part !== "") paras[paras.length - 1]?.pieces.push({ text: part, format: piece.format });
    });
  }
  return layoutLines(paras, maxWidth, () => align);
}
