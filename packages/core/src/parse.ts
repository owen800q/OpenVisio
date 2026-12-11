/** Reads a .vsdx package into the document model. */
import {
  child,
  children,
  getRelationships,
  openPackage,
  readXml,
  VsdxError,
  type Element,
  type OpcPackage,
} from "./opc.js";
import type {
  Cell,
  Connect,
  Layer,
  Master,
  Page,
  Row,
  Section,
  Shape,
  Sheet,
  StyleSheet,
  TextRun,
  VisioDocument,
} from "./model.js";
import { readTheme } from "./theme.js";

const REL_DOCUMENT = "http://schemas.microsoft.com/visio/2010/relationships/document";
const REL_PAGES = "http://schemas.microsoft.com/visio/2010/relationships/pages";
const REL_MASTERS = "http://schemas.microsoft.com/visio/2010/relationships/masters";
const REL_THEME = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme";
const NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function attr(el: Element, name: string): string | undefined {
  const value = el.getAttribute(name);
  return value === null || value === "" ? undefined : value;
}

function parseCell(el: Element): Cell {
  const cell: Cell = {};
  const v = el.getAttribute("V");
  const f = el.getAttribute("F");
  const u = el.getAttribute("U");
  if (v !== null) cell.v = v;
  if (f !== null) cell.f = f;
  if (u !== null) cell.u = u;
  return cell;
}

function parseCells(parent: Element): Map<string, Cell> {
  const cells = new Map<string, Cell>();
  for (const el of children(parent, "Cell")) {
    const name = el.getAttribute("N");
    if (name) cells.set(name, parseCell(el));
  }
  return cells;
}

function parseSections(parent: Element): Section[] {
  return children(parent, "Section").map((el) => {
    const rows: Row[] = children(el, "Row").map((rowEl) => {
      const ix = attr(rowEl, "IX");
      const row: Row = { del: rowEl.getAttribute("Del") === "1", cells: parseCells(rowEl) };
      if (ix !== undefined) row.ix = Number(ix);
      const n = attr(rowEl, "N");
      const t = attr(rowEl, "T");
      if (n !== undefined) row.n = n;
      if (t !== undefined) row.t = t;
      return row;
    });
    return {
      n: el.getAttribute("N") ?? "",
      ix: Number(el.getAttribute("IX") ?? "0"),
      del: el.getAttribute("Del") === "1",
      cells: parseCells(el),
      rows,
    };
  });
}

function parseSheet(el: Element): Sheet {
  const sheet: Sheet = { cells: parseCells(el), sections: parseSections(el) };
  const line = attr(el, "LineStyle");
  const fill = attr(el, "FillStyle");
  const text = attr(el, "TextStyle");
  if (line !== undefined) sheet.lineStyle = line;
  if (fill !== undefined) sheet.fillStyle = fill;
  if (text !== undefined) sheet.textStyle = text;
  return sheet;
}

/**
 * The Text element mixes character data with `cp`, `pp` and `tp` markers that
 * switch the Character / Paragraph / Tabs row for the text that follows, and
 * `fld` elements that hold the cached result of a text field.
 */
function parseText(el: Element): TextRun[] {
  const runs: TextRun[] = [];
  let cp = 0;
  let pp = 0;
  const push = (text: string) => {
    if (!text) return;
    const last = runs[runs.length - 1];
    if (last && last.cp === cp && last.pp === pp) last.text += text;
    else runs.push({ text, cp, pp });
  };
  for (let node = el.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 3 || node.nodeType === 4) {
      push(node.nodeValue ?? "");
    } else if (node.nodeType === 1) {
      const e = node as Element;
      if (e.localName === "cp") cp = Number(e.getAttribute("IX") ?? "0");
      else if (e.localName === "pp") pp = Number(e.getAttribute("IX") ?? "0");
      else if (e.localName === "fld") push(e.textContent ?? "");
    }
  }
  return runs;
}

function parseShape(el: Element): Shape {
  const shape: Shape = {
    ...parseSheet(el),
    id: el.getAttribute("ID") ?? "",
    type: el.getAttribute("Type") ?? "Shape",
    shapes: [],
  };
  const name = attr(el, "NameU") ?? attr(el, "Name");
  const master = attr(el, "Master");
  const masterShape = attr(el, "MasterShape");
  if (name !== undefined) shape.name = name;
  if (master !== undefined) shape.masterId = master;
  if (masterShape !== undefined) shape.masterShapeId = masterShape;

  const textEl = child(el, "Text");
  if (textEl) shape.text = parseText(textEl);

  const foreignEl = child(el, "ForeignData");
  if (foreignEl) {
    shape.foreign = { foreignType: foreignEl.getAttribute("ForeignType") ?? "" };
    const compression = attr(foreignEl, "CompressionType");
    if (compression !== undefined) shape.foreign.compressionType = compression;
    const rel = child(foreignEl, "Rel");
    const relId = rel?.getAttributeNS(NS_REL, "id") ?? rel?.getAttribute("r:id");
    if (relId) shape.foreign.relId = relId;
  }

  const shapesEl = child(el, "Shapes");
  if (shapesEl) shape.shapes = children(shapesEl, "Shape").map(parseShape);
  return shape;
}

function parseShapesPart(pkg: OpcPackage, partName: string): { shapes: Shape[]; connects: Connect[] } {
  const root = readXml(pkg, partName)?.documentElement;
  const shapesEl = root ? child(root, "Shapes") : undefined;
  const connectsEl = root ? child(root, "Connects") : undefined;
  return {
    shapes: shapesEl ? children(shapesEl, "Shape").map(parseShape) : [],
    connects: connectsEl
      ? children(connectsEl, "Connect").map((el) => ({
          fromSheet: el.getAttribute("FromSheet") ?? "",
          fromCell: el.getAttribute("FromCell") ?? "",
          toSheet: el.getAttribute("ToSheet") ?? "",
        }))
      : [],
  };
}

function relId(el: Element): string | undefined {
  const rel = child(el, "Rel");
  return rel?.getAttributeNS(NS_REL, "id") ?? rel?.getAttribute("r:id") ?? undefined;
}

function num(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function parseLayers(sheet: Sheet): Layer[] {
  const section = sheet.sections.find((s) => s.n === "Layer");
  if (!section) return [];
  return section.rows.map((row, i) => ({
    ix: row.ix ?? i,
    name: row.cells.get("Name")?.v ?? "",
    visible: row.cells.get("Visible")?.v !== "0",
  }));
}

function parseMasters(pkg: OpcPackage, mastersPart: string): Map<string, Master> {
  const masters = new Map<string, Master>();
  const doc = readXml(pkg, mastersPart);
  if (!doc?.documentElement) return masters;
  const rels = new Map(getRelationships(pkg, mastersPart).map((r) => [r.id, r.target]));
  for (const el of children(doc.documentElement, "Master")) {
    const id = el.getAttribute("ID") ?? "";
    const partName = rels.get(relId(el) ?? "");
    if (!partName) continue;
    const { shapes } = parseShapesPart(pkg, partName);
    const shapeById = new Map<string, Shape>();
    const index = (list: Shape[]) => {
      for (const s of list) {
        shapeById.set(s.id, s);
        index(s.shapes);
      }
    };
    index(shapes);
    masters.set(id, {
      id,
      name: attr(el, "NameU") ?? attr(el, "Name") ?? `Master ${id}`,
      partName,
      shapes,
      shapeById,
    });
  }
  return masters;
}

function parsePages(pkg: OpcPackage, pagesPart: string): Page[] {
  const doc = readXml(pkg, pagesPart);
  if (!doc?.documentElement) return [];
  const rels = new Map(getRelationships(pkg, pagesPart).map((r) => [r.id, r.target]));
  const pages: Page[] = [];
  for (const el of children(doc.documentElement, "Page")) {
    const partName = rels.get(relId(el) ?? "");
    if (!partName) continue;
    const sheetEl = child(el, "PageSheet");
    const sheet: Sheet = sheetEl ? parseSheet(sheetEl) : { cells: new Map(), sections: [] };
    const page: Page = {
      id: el.getAttribute("ID") ?? "",
      name: attr(el, "Name") ?? attr(el, "NameU") ?? `Page ${pages.length + 1}`,
      partName,
      background: el.getAttribute("Background") === "1",
      sheet,
      width: num(sheet.cells.get("PageWidth")?.v, 8.5),
      height: num(sheet.cells.get("PageHeight")?.v, 11),
      layers: parseLayers(sheet),
      ...parseShapesPart(pkg, partName),
    };
    const back = attr(el, "BackPage");
    if (back !== undefined) page.backPageId = back;
    pages.push(page);
  }
  return pages;
}

function parseDocumentPart(pkg: OpcPackage, documentPart: string) {
  const styleSheets = new Map<string, StyleSheet>();
  const colors = new Map<number, string>();
  const doc = readXml(pkg, documentPart);
  const root = doc?.documentElement;
  if (!root) return { styleSheets, colors };
  const sheetsEl = child(root, "StyleSheets");
  if (sheetsEl) {
    for (const el of children(sheetsEl, "StyleSheet")) {
      const id = el.getAttribute("ID") ?? "";
      styleSheets.set(id, {
        ...parseSheet(el),
        id,
        name: attr(el, "NameU") ?? attr(el, "Name") ?? "",
      });
    }
  }
  const colorsEl = child(root, "Colors");
  if (colorsEl) {
    for (const el of children(colorsEl, "ColorEntry")) {
      const rgb = el.getAttribute("RGB");
      if (rgb) colors.set(Number(el.getAttribute("IX") ?? "0"), rgb.toLowerCase());
    }
  }
  return { styleSheets, colors };
}

/** Parse the bytes of a .vsdx / .vsdm / .vssx / .vstx file. */
export function openVsdx(bytes: Uint8Array): VisioDocument {
  const pkg = openPackage(bytes);
  const documentRel = getRelationships(pkg, "").find((r) => r.type === REL_DOCUMENT);
  if (!documentRel) {
    throw new VsdxError("This ZIP package is not a Visio document (no Visio document part found).");
  }
  const documentPart = documentRel.target;
  const rels = getRelationships(pkg, documentPart);
  const pagesRel = rels.find((r) => r.type === REL_PAGES);
  const mastersRel = rels.find((r) => r.type === REL_MASTERS);
  const { styleSheets, colors } = parseDocumentPart(pkg, documentPart);
  const doc: VisioDocument = {
    pkg,
    pages: pagesRel ? parsePages(pkg, pagesRel.target) : [],
    masters: mastersRel ? parseMasters(pkg, mastersRel.target) : new Map(),
    styleSheets,
    colors,
    hasTheme: rels.some((r) => r.type === REL_THEME),
  };
  const theme = readTheme(pkg, documentPart);
  if (theme) doc.theme = theme;
  return doc;
}
