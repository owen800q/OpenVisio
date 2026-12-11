/**
 * In-memory model of a Visio document, as stored in the file.
 *
 * Nothing here is resolved: a shape only holds the cells it stores locally.
 * Values that come from a master or a style sheet are looked up by
 * `resolve.ts`.
 */
import type { OpcPackage } from "./opc.js";
import type { Theme } from "./theme.js";

export interface Cell {
  /** Cached value, exactly as written in the file. */
  v?: string;
  /** Formula, when the file stores one. */
  f?: string;
  /** Unit hint (IN, MM, PT, ...). */
  u?: string;
}

export interface Row {
  /** Row index (`IX`); named rows use `n` instead. */
  ix?: number;
  n?: string;
  /** Row type, e.g. `LineTo` for geometry rows. */
  t?: string;
  del: boolean;
  cells: Map<string, Cell>;
}

export interface Section {
  n: string;
  ix: number;
  del: boolean;
  /** Cells that sit directly on the section (Geometry: NoFill, NoLine, ...). */
  cells: Map<string, Cell>;
  rows: Row[];
}

export interface Sheet {
  cells: Map<string, Cell>;
  sections: Section[];
  lineStyle?: string;
  fillStyle?: string;
  textStyle?: string;
}

export interface TextRun {
  text: string;
  /** Index of the Character row that formats this run. */
  cp: number;
  /** Index of the Paragraph row that formats this run. */
  pp: number;
}

export interface ForeignData {
  foreignType: string;
  compressionType?: string;
  relId?: string;
}

export interface Shape extends Sheet {
  id: string;
  type: string;
  name?: string;
  /** `Master` attribute: the master this instance was dropped from. */
  masterId?: string;
  /** `MasterShape` attribute: the shape inside the master this sub-shape mirrors. */
  masterShapeId?: string;
  /** `undefined` when the shape has no Text element of its own. */
  text?: TextRun[];
  foreign?: ForeignData;
  shapes: Shape[];
}

export interface Master {
  id: string;
  name: string;
  partName: string;
  shapes: Shape[];
  shapeById: Map<string, Shape>;
}

export interface StyleSheet extends Sheet {
  id: string;
  name: string;
}

export interface Layer {
  ix: number;
  name: string;
  visible: boolean;
}

/** A glue record: a connector end attached to another shape. */
export interface Connect {
  fromSheet: string;
  /** `BeginX` or `EndX`. */
  fromCell: string;
  toSheet: string;
}

export interface Page {
  id: string;
  name: string;
  partName: string;
  background: boolean;
  /** ID of the background page drawn behind this one. */
  backPageId?: string;
  sheet: Sheet;
  /** Size in inches (Visio's internal unit). */
  width: number;
  height: number;
  layers: Layer[];
  shapes: Shape[];
  connects: Connect[];
}

export interface VisioDocument {
  pkg: OpcPackage;
  pages: Page[];
  masters: Map<string, Master>;
  styleSheets: Map<string, StyleSheet>;
  /** Document colour table entries (index to #rrggbb). */
  colors: Map<number, string>;
  hasTheme: boolean;
  /** The document theme, used for cells stored as "Themed". */
  theme?: Theme;
}

export function cellValue(sheet: { cells: Map<string, Cell> }, name: string): string | undefined {
  return sheet.cells.get(name)?.v;
}

/** Iterate a shape tree depth-first. */
export function* walkShapes(shapes: Shape[]): Generator<Shape> {
  for (const shape of shapes) {
    yield shape;
    yield* walkShapes(shape.shapes);
  }
}
