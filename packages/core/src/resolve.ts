/**
 * Inheritance. A shape stores only what differs from its master shape, and a
 * master shape stores only what differs from its style sheets. A resolved
 * shape answers "what is the value of this cell?" by walking that chain:
 *
 *   shape -> master shape -> style sheet -> parent style sheet -> ...
 */
import type { Cell, Master, Row, Section, Shape, Sheet, TextRun, VisioDocument } from "./model.js";
import { ThemeEvaluator, type ThemeContext } from "./themeval.js";

type StyleKind = "line" | "fill" | "text";

const LINE_CELLS = new Set([
  "LineWeight",
  "LineColor",
  "LinePattern",
  "Rounding",
  "EndArrowSize",
  "BeginArrow",
  "EndArrow",
  "LineCap",
  "BeginArrowSize",
  "LineColorTrans",
  "CompoundType",
]);

function styleKindOf(cellName: string): StyleKind {
  if (LINE_CELLS.has(cellName)) return "line";
  if (cellName.startsWith("Fill") || cellName.startsWith("Shdw") || cellName.startsWith("Shape")) return "fill";
  return "text";
}

const SECTION_STYLE: Record<string, StyleKind> = {
  Character: "text",
  Paragraph: "text",
  Tabs: "text",
  FillGradient: "fill",
  LineGradient: "line",
};

export interface ResolvedShape {
  shape: Shape;
  /** The matching shape inside the master, if any. */
  masterShape?: Shape;
  /** The master in effect for this shape and its sub-shapes. */
  master?: Master;
  cell(name: string): Cell | undefined;
  /** Cached value of a cell; `undefined` when no level defines it. */
  value(name: string): string | undefined;
  /** Numeric cell value, or `fallback` when missing or not a number (e.g. "Themed"). */
  number(name: string, fallback: number): number;
  /** Geometry sections after merging with the master, ordered by index. */
  geometry(): Section[];
  /** A Character / Paragraph row, falling back to style sheets. */
  row(sectionName: string, ix: number): Map<string, Cell>;
  /** Indices of the rows of a section such as FillGradient, after merging every level. */
  rowIndices(sectionName: string): number[];
  /** The theme in effect, when the page has one. */
  theme?: ThemeEvaluator;
  text(): TextRun[] | undefined;
  children(): ResolvedShape[];
}

function mergeRows(base: Row[], local: Row[]): Row[] {
  const key = (row: Row, i: number) => (row.n !== undefined ? `n:${row.n}` : `i:${row.ix ?? i}`);
  const merged = new Map<string, Row>();
  base.forEach((row, i) => merged.set(key(row, i), row));
  local.forEach((row, i) => {
    const k = key(row, i);
    const below = merged.get(k);
    if (row.del) {
      merged.delete(k);
    } else if (below) {
      // A local row overrides single cells; it may also change the row type.
      const combined: Row = { ...below, ...row, cells: new Map([...below.cells, ...row.cells]) };
      merged.set(k, combined);
    } else {
      merged.set(k, row);
    }
  });
  return [...merged.values()].filter((r) => !r.del).sort((a, b) => (a.ix ?? 0) - (b.ix ?? 0));
}

function mergeSections(base: Section[], local: Section[], name: string): Section[] {
  const merged = new Map<number, Section>();
  for (const s of base) if (s.n === name && !s.del) merged.set(s.ix, s);
  for (const s of local) {
    if (s.n !== name) continue;
    const below = merged.get(s.ix);
    if (s.del) merged.delete(s.ix);
    else if (below) {
      merged.set(s.ix, {
        ...s,
        cells: new Map([...below.cells, ...s.cells]),
        rows: mergeRows(below.rows, s.rows),
      });
    } else merged.set(s.ix, { ...s, rows: mergeRows([], s.rows) });
  }
  return [...merged.values()].sort((a, b) => a.ix - b.ix);
}

function styleChain(doc: VisioDocument, startId: string | undefined, kind: StyleKind): Sheet[] {
  const chain: Sheet[] = [];
  const seen = new Set<string>();
  let id = startId;
  while (id !== undefined && !seen.has(id)) {
    seen.add(id);
    const sheet = doc.styleSheets.get(id);
    if (!sheet) break;
    chain.push(sheet);
    id = kind === "line" ? sheet.lineStyle : kind === "fill" ? sheet.fillStyle : sheet.textStyle;
  }
  return chain;
}

export function resolveShape(
  doc: VisioDocument,
  shape: Shape,
  inheritedMaster?: Master,
  themeContext?: ThemeContext,
): ResolvedShape {
  const master = shape.masterId !== undefined ? doc.masters.get(shape.masterId) : inheritedMaster;
  let masterShape: Shape | undefined;
  if (master) {
    if (shape.masterShapeId !== undefined) masterShape = master.shapeById.get(shape.masterShapeId);
    else if (shape.masterId !== undefined) masterShape = master.shapes[0];
  }

  const chains = new Map<StyleKind, Sheet[]>();
  const chainFor = (kind: StyleKind): Sheet[] => {
    let chain = chains.get(kind);
    if (!chain) {
      const pick = (s: Shape | undefined) =>
        s && (kind === "line" ? s.lineStyle : kind === "fill" ? s.fillStyle : s.textStyle);
      chain = styleChain(doc, pick(shape) ?? pick(masterShape), kind);
      chains.set(kind, chain);
    }
    return chain;
  };

  const cell = (name: string): Cell | undefined => {
    const local = shape.cells.get(name) ?? masterShape?.cells.get(name);
    if (local) return local;
    for (const sheet of chainFor(styleKindOf(name))) {
      const c = sheet.cells.get(name);
      if (c) return c;
    }
    return undefined;
  };

  const raw = (name: string) => cell(name)?.v;
  const theme = themeContext
    ? new ThemeEvaluator(themeContext, raw, raw("BeginX") !== undefined && raw("EndX") !== undefined)
    : undefined;
  // Cells stored as "Themed" take their value from the theme, when the page has one.
  const value = (name: string) => {
    const v = raw(name);
    return v === "Themed" && theme ? (theme.value(name) ?? v) : v;
  };

  const levelsFor = (sectionName: string): Sheet[] => {
    // Lowest priority first, so that later levels override earlier ones.
    const levels: Sheet[] = [...chainFor(SECTION_STYLE[sectionName] ?? "text")].reverse();
    if (masterShape) levels.push(masterShape);
    levels.push(shape);
    return levels;
  };

  const resolved: ResolvedShape = {
    shape,
    cell,
    value,
    number(name, fallback) {
      const v = value(name);
      if (v === undefined || v === "") return fallback;
      const n = Number(v);
      return Number.isFinite(n) ? n : fallback;
    },
    geometry() {
      return mergeSections(masterShape?.sections ?? [], shape.sections, "Geometry");
    },
    row(sectionName, ix) {
      const cells = new Map<string, Cell>();
      for (const level of levelsFor(sectionName)) {
        const section = level.sections.find((s) => s.n === sectionName && !s.del);
        if (!section) continue;
        // Style sheets only carry row 0 of text sections; it is the default for every row.
        const row =
          section.rows.find((r) => (r.ix ?? 0) === ix) ??
          (sectionName === "Character" || sectionName === "Paragraph" ? section.rows.find((r) => (r.ix ?? 0) === 0) : undefined);
        if (row && !row.del) for (const [k, c] of row.cells) cells.set(k, c);
      }
      if (theme && (sectionName === "Character" || sectionName === "FillGradient")) {
        for (const [k, c] of cells) {
          if (c.v !== "Themed") continue;
          const v = theme.value(k, ix);
          if (v !== undefined) cells.set(k, { ...c, v });
        }
      }
      return cells;
    },
    rowIndices(sectionName) {
      // The most specific level that has the section decides which rows there are.
      const present = new Map<number, boolean>();
      const levels = levelsFor(sectionName);
      for (let i = levels.length - 1; i >= 0; i--) {
        const section = levels[i]?.sections.find((s) => s.n === sectionName && !s.del);
        if (!section) continue;
        section.rows.forEach((r, j) => present.set(r.ix ?? j, !r.del));
        break;
      }
      return [...present].filter(([, alive]) => alive).map(([ix]) => ix).sort((a, b) => a - b);
    },
    text() {
      return shape.text ?? masterShape?.text;
    },
    children() {
      // Sub-shapes live in the instance once it is a group; an instance that
      // stores none of its own shows the master's sub-shapes unchanged.
      if (shape.shapes.length > 0) return shape.shapes.map((s) => resolveShape(doc, s, master, themeContext));
      if (masterShape && masterShape.shapes.length > 0) {
        return masterShape.shapes.map((s) => resolveShape(doc, s, master, themeContext));
      }
      return [];
    },
  };
  if (theme) resolved.theme = theme;
  if (masterShape) resolved.masterShape = masterShape;
  if (master) resolved.master = master;
  return resolved;
}
