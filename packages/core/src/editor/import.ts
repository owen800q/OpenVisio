/**
 * Builds an editable diagram from a parsed .vsdx document.
 *
 * Files written by OpenVisio come back exactly as they were saved. Files from
 * Visio are imported on a best-effort basis: groups are flattened, every
 * shape becomes a box with its outline, and 1D shapes become connectors.
 */
import { parseColor } from "../color.js";
import { buildGeometry, type Segment, type SubPath } from "../geometry.js";
import { apply, multiply, placement, type Matrix } from "../matrix.js";
import type { Page, Shape, VisioDocument } from "../model.js";
import { getPart, getRelationships } from "../opc.js";
import { resolveShape, type ResolvedShape } from "../resolve.js";
import { GEOMETRIES } from "./library.js";
import {
  DEFAULT_EDGE,
  DEFAULT_STYLE,
  PX_PER_INCH,
  createDiagram,
  newId,
  type Dash,
  type Diagram,
  type DiagramComment,
  type DiagramEdge,
  type DiagramNode,
  type DiagramPage,
  type EdgeEnd,
  type NodeStyle,
} from "./model.js";

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
};

function base64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function userValue(shape: Pick<Shape, "sections">, name: string): string | undefined {
  for (const section of shape.sections) {
    if (section.n !== "User" || section.del) continue;
    const row = section.rows.find((r) => r.n === name && !r.del);
    const value = row?.cells.get("Value")?.v;
    if (value !== undefined) return value;
  }
  return undefined;
}

function dashOf(pattern: string): Dash {
  if (pattern === "3" || pattern === "10") return "dotted";
  // Anything that is not a plain pattern number ("Themed", a missing value) is drawn solid.
  return /^\d+$/.test(pattern) && Number(pattern) > 1 ? "dashed" : "solid";
}

function hasArrow(value: string | undefined): boolean {
  return value !== undefined && /^\d+$/.test(value) && value !== "0";
}

function textOf(rs: ResolvedShape): string {
  const runs = rs.text();
  if (!runs) return "";
  return runs
    .map((r) => r.text)
    .join("")
    .replace(/\r\n|\r|\u2028/g, "\n")
    .replace(/\n+$/, "");
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

interface PageContext {
  doc: VisioDocument;
  nodes: DiagramNode[];
  /** Visio shape id to the node that stands for it. */
  nodeByShape: Map<string, string>;
  connectors: { rs: ResolvedShape; parent: Matrix }[];
  usedIds: Set<string>;
  imageTargets: Map<string, string>;
}

/** The id the shape had in OpenVisio, when it is still free; a new one otherwise. */
function idOf(ctx: PageContext, shape: Shape, prefix: string): string {
  const saved = userValue(shape, "OpenVisioId");
  const id = saved && /^[\w-]{1,64}$/.test(saved) && !ctx.usedIds.has(saved) ? saved : newId(prefix);
  ctx.usedIds.add(id);
  return id;
}

function styleOf(ctx: PageContext, rs: ResolvedShape): NodeStyle {
  const fillPattern = rs.value("FillPattern") ?? "1";
  const linePattern = rs.value("LinePattern") ?? "1";
  const firstRun = rs.text()?.[0];
  const char = rs.row("Character", firstRun?.cp ?? 0);
  const para = rs.row("Paragraph", firstRun?.pp ?? 0);
  const sizeIn = Number(char.get("Size")?.v);
  const bits = Number(char.get("Style")?.v ?? "0") || 0;
  const font = char.get("Font")?.v;
  const hAlign = para.get("HorzAlign")?.v ?? "1";
  const vAlign = rs.value("VerticalAlign") ?? "1";
  return {
    fill: fillPattern === "0" ? "none" : (parseColor(ctx.doc, rs.value("FillForegnd")) ?? "#ffffff"),
    stroke: linePattern === "0" ? "none" : (parseColor(ctx.doc, rs.value("LineColor")) ?? "#000000"),
    strokeWidth: round(Math.max(0.5, rs.number("LineWeight", 0.75 / 72) * PX_PER_INCH)),
    dash: dashOf(linePattern),
    fontFamily: font && !/^\d+$/.test(font) && font !== "Themed" ? font : DEFAULT_STYLE.fontFamily,
    fontSize: round((Number.isFinite(sizeIn) && sizeIn > 0 ? sizeIn : 8 / 72) * PX_PER_INCH),
    textColor: parseColor(ctx.doc, char.get("Color")?.v) ?? "#000000",
    bold: (bits & 1) !== 0,
    italic: (bits & 2) !== 0,
    underline: (bits & 4) !== 0,
    align: hAlign === "0" || hAlign === "3" ? "left" : hAlign === "2" ? "right" : "center",
    verticalAlign: vAlign === "0" ? "top" : vAlign === "2" ? "bottom" : "middle",
  };
}

/** Is the outline exactly the shape's own rectangle? */
function isBoxOutline(path: SubPath[]): boolean {
  if (path.length !== 1) return false;
  const sub = path[0];
  if (!sub || !sub.closed || sub.segments.some((s) => s.k === "C")) return false;
  const corners = new Set<string>();
  for (const s of sub.segments) {
    const onX = Math.abs(s.x) < 1e-6 || Math.abs(s.x - 1) < 1e-6;
    const onY = Math.abs(s.y) < 1e-6 || Math.abs(s.y - 1) < 1e-6;
    if (!onX || !onY) return false;
    corners.add(`${Math.round(s.x)},${Math.round(s.y)}`);
  }
  return corners.size === 4;
}

function imageDataUrl(ctx: PageContext, rs: ResolvedShape): string | undefined {
  const saved = userValue(rs.shape, "OpenVisioImage");
  if (saved?.startsWith("data:image/")) return saved;
  const foreign = rs.shape.foreign ?? rs.masterShape?.foreign;
  const target = foreign?.relId ? ctx.imageTargets.get(foreign.relId) : undefined;
  const bytes = target ? getPart(ctx.doc.pkg, target) : undefined;
  const mime = target ? IMAGE_TYPES[target.slice(target.lastIndexOf(".") + 1).toLowerCase()] : undefined;
  return bytes && mime ? `data:${mime};base64,${base64(bytes)}` : undefined;
}

function visit(ctx: PageContext, rs: ResolvedShape, parent: Matrix): void {
  const { shape } = rs;
  if (shape.type === "Guide") return;
  const savedType = userValue(shape, "OpenVisioType");
  if (savedType === "connector" || (savedType === undefined && rs.cell("BeginX") && rs.cell("EndX"))) {
    ctx.connectors.push({ rs, parent });
    return;
  }

  const width = rs.number("Width", 0);
  const height = rs.number("Height", 0);
  const m = multiply(
    parent,
    placement(
      rs.number("PinX", 0),
      rs.number("PinY", 0),
      rs.number("Angle", 0),
      rs.value("FlipX") === "1",
      rs.value("FlipY") === "1",
      rs.number("LocPinX", width / 2),
      rs.number("LocPinY", height / 2),
    ),
  );

  const [ox, oy] = apply(m, 0, 0);
  const [ax, ay] = apply(m, 1, 0);
  const [bx, by] = apply(m, 0, 1);
  const ux: [number, number] = [ax - ox, ay - oy];
  const uy: [number, number] = [bx - ox, by - oy];
  // With the page's y flip an unmirrored shape has a negative determinant.
  const mirrored = ux[0] * uy[1] - ux[1] * uy[0] > 0;
  const w = Math.max(1, width * Math.hypot(ux[0], ux[1]));
  const h = Math.max(1, height * Math.hypot(uy[0], uy[1]));
  const [cx, cy] = apply(m, width / 2, height / 2);
  let angle = (Math.atan2(ux[1], ux[0]) * 180) / Math.PI;
  if (Math.abs(angle) < 0.01) angle = 0;

  const text = textOf(rs);
  const base = {
    id: idOf(ctx, shape, "n"),
    x: round(cx - w / 2),
    y: round(cy - h / 2),
    w: round(w),
    h: round(h),
    angle: round(angle),
    text,
    style: styleOf(ctx, rs),
  };
  const savedName = userValue(shape, "OpenVisioName");
  const name = savedName ?? (shape.name ?? rs.master?.name ?? "Shape").replace(/\.\d+$/, "");

  let node: DiagramNode | undefined;
  if (savedType !== undefined && savedType !== "custom" && (savedType in GEOMETRIES || savedType === "image")) {
    node = { ...base, type: savedType, name };
    if (savedType === "image") {
      const dataUrl = imageDataUrl(ctx, rs);
      if (dataUrl) node.image = { dataUrl };
    }
  } else if (shape.type === "Foreign" || shape.foreign) {
    const dataUrl = imageDataUrl(ctx, rs);
    node = { ...base, type: "image", name: savedName ?? "Picture" };
    if (dataUrl) node.image = { dataUrl };
  } else {
    const nx = (x: number) => (width > 0 ? x / width : 0);
    const ny = (y: number) => (height > 0 ? (mirrored ? y / height : 1 - y / height) : 0);
    const path: SubPath[] = [];
    for (const g of buildGeometry(rs.geometry(), width, height)) {
      if (g.noShow) continue;
      for (const sub of g.subPaths) {
        if (sub.segments.length < 2) continue;
        path.push({
          // Only closed sub-paths are filled, so "no fill" is kept by opening the path.
          closed: sub.closed && !g.noFill,
          segments: sub.segments.map((s): Segment =>
            s.k === "C"
              ? { k: "C", x1: nx(s.x1), y1: ny(s.y1), x2: nx(s.x2), y2: ny(s.y2), x: nx(s.x), y: ny(s.y) }
              : { k: s.k, x: nx(s.x), y: ny(s.y) },
          ),
        });
      }
    }
    if (path.length > 0) {
      node = isBoxOutline(path) ? { ...base, type: "rect", name } : { ...base, type: "custom", name, path };
    } else if (text.trim() !== "") {
      node = { ...base, type: "text", name: savedName ?? "Text" };
    }
  }

  if (node) {
    ctx.nodes.push(node);
    ctx.nodeByShape.set(shape.id, node.id);
  }
  const before = ctx.nodes.length;
  for (const sub of rs.children()) visit(ctx, sub, m);
  // A group without a body of its own is stood for by its first part, so glue to the group survives.
  const firstChild = ctx.nodes[before];
  if (!node && firstChild) ctx.nodeByShape.set(shape.id, firstChild.id);
}

function importConnector(ctx: PageContext, page: Page, rs: ResolvedShape, parent: Matrix): DiagramEdge {
  const { shape } = rs;
  const point = (xName: string, yName: string): EdgeEnd => {
    const [x, y] = apply(parent, rs.number(xName, 0), rs.number(yName, 0));
    return { x: round(x), y: round(y) };
  };
  const glued = (prefix: string): EdgeEnd | undefined => {
    const connect = page.connects.find((c) => c.fromSheet === shape.id && c.fromCell.startsWith(prefix));
    const node = connect ? ctx.nodeByShape.get(connect.toSheet) : undefined;
    return node ? { node } : undefined;
  };
  const linePattern = rs.value("LinePattern") ?? "1";
  const savedRouting = userValue(shape, "OpenVisioRouting");
  const rows = rs.geometry().reduce((count, section) => count + section.rows.length, 0);
  return {
    ...DEFAULT_EDGE,
    id: idOf(ctx, shape, "e"),
    from: glued("Begin") ?? point("BeginX", "BeginY"),
    to: glued("End") ?? point("EndX", "EndY"),
    routing:
      savedRouting === "straight" || savedRouting === "orthogonal"
        ? savedRouting
        : rows > 2 || rs.value("ObjType") === "2" || /connector/i.test(shape.name ?? rs.master?.name ?? "")
          ? "orthogonal"
          : "straight",
    text: textOf(rs),
    stroke: parseColor(ctx.doc, rs.value("LineColor")) ?? "#000000",
    strokeWidth: round(Math.max(0.5, rs.number("LineWeight", 0.75 / 72) * PX_PER_INCH)),
    dash: dashOf(linePattern),
    startArrow: hasArrow(rs.value("BeginArrow")),
    endArrow: hasArrow(rs.value("EndArrow")),
  };
}

function importComments(json: string | undefined, nodeIds: Set<string>): DiagramComment[] {
  if (!json) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const comments: DiagramComment[] = [];
  for (const item of raw as Record<string, unknown>[]) {
    if (!item || typeof item !== "object" || typeof item["text"] !== "string") continue;
    const n = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
    const comment: DiagramComment = {
      id: newId("c"),
      n: n(item["n"], comments.length + 1),
      kind: item["kind"] === "note" ? "note" : "ai",
      text: item["text"],
      x: n(item["x"], 0),
      y: n(item["y"], 0),
      resolved: item["resolved"] === true,
      created: n(item["created"], 0),
    };
    if (typeof item["reply"] === "string") comment.reply = item["reply"];
    if (typeof item["target"] === "string" && nodeIds.has(item["target"])) comment.target = item["target"];
    comments.push(comment);
  }
  return comments;
}

function importPage(doc: VisioDocument, page: Page): DiagramPage {
  const width = page.width * PX_PER_INCH;
  const height = page.height * PX_PER_INCH;
  const pageMatrix: Matrix = [PX_PER_INCH, 0, 0, -PX_PER_INCH, 0, height];
  const ctx: PageContext = {
    doc,
    nodes: [],
    nodeByShape: new Map(),
    connectors: [],
    usedIds: new Set(),
    imageTargets: new Map(getRelationships(doc.pkg, page.partName).map((r) => [r.id, r.target])),
  };
  for (const shape of page.shapes) visit(ctx, resolveShape(doc, shape), pageMatrix);
  const edges = ctx.connectors.map(({ rs, parent }) => importConnector(ctx, page, rs, parent));
  const result: DiagramPage = { id: newId("p"), name: page.name, width: round(width), height: round(height), nodes: ctx.nodes, edges };
  const comments = importComments(userValue(page.sheet, "OpenVisioComments"), new Set(ctx.nodes.map((n) => n.id)));
  if (comments.length > 0) result.comments = comments;
  return result;
}

export function importVsdx(doc: VisioDocument): Diagram {
  const pages = doc.pages.filter((p) => !p.background).map((p) => importPage(doc, p));
  return pages.length > 0 ? { pages } : createDiagram();
}
