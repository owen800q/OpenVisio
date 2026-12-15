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
import { gradientGeometry, gradientStops } from "../render.js";
import { charFormat, type CharFormat } from "../richtext.js";
import { pageThemeContext } from "../themeval.js";
import { GEOMETRIES } from "./library.js";
import {
  DEFAULT_EDGE,
  DEFAULT_STYLE,
  EDGE_LABEL_SIZE,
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
  type FillGradient,
  type NodeStyle,
  type TextRunStyle,
} from "./model.js";
import { edgeLabel, routeEdge, toLocal } from "./routing.js";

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
  /** Edge id to where Visio put the centre of its label on the page. */
  labels: Map<string, [number, number]>;
  /** Every node by id, once all shapes are visited. */
  nodeById: Map<string, DiagramNode>;
}

/** The id the shape had in OpenVisio, when it is still free; a new one otherwise. */
function idOf(ctx: PageContext, shape: Shape, prefix: string): string {
  const saved = userValue(shape, "OpenVisioId");
  const id = saved && /^[\w-]{1,64}$/.test(saved) && !ctx.usedIds.has(saved) ? saved : newId(prefix);
  ctx.usedIds.add(id);
  return id;
}

interface TextFormat {
  /** The format most of the text has; it becomes the node style. */
  main: CharFormat;
  /** Runs that differ from it, when the text mixes formats. */
  runs?: TextRunStyle[];
}

function sameFormat(a: CharFormat, b: CharFormat): boolean {
  return (
    a.size === b.size &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.color === b.color &&
    a.font === b.font
  );
}

/** Formatting of the shape's text: the main format, plus runs when it is mixed. */
function textFormat(ctx: PageContext, rs: ResolvedShape, text: string): TextFormat {
  const runs = rs.text() ?? [];
  const formats = new Map<number, CharFormat>();
  const formatOf = (cp: number) => {
    let f = formats.get(cp);
    if (!f) {
      f = charFormat(ctx.doc, rs, cp, PX_PER_INCH);
      formats.set(cp, f);
    }
    return f;
  };
  // The text as the node keeps it, cut into runs that keep their format.
  const pieces: { text: string; format: CharFormat }[] = [];
  let remaining = text.length;
  for (const run of runs) {
    if (remaining <= 0) break;
    const t = run.text.replace(/\r\n|\r|\u2028/g, "\n").slice(0, remaining);
    remaining -= t.length;
    if (t === "") continue;
    const format = formatOf(run.cp);
    const last = pieces[pieces.length - 1];
    if (last && sameFormat(last.format, format)) last.text += t;
    else pieces.push({ text: t, format });
  }
  const first = pieces[0]?.format ?? formatOf(runs[0]?.cp ?? 0);
  if (pieces.length <= 1) return { main: first };
  // The main format is the one with the most visible characters.
  const weight = new Map<CharFormat, number>();
  for (const p of pieces) {
    const key = [...weight.keys()].find((k) => sameFormat(k, p.format)) ?? p.format;
    weight.set(key, (weight.get(key) ?? 0) + p.text.replace(/\s/g, "").length);
  }
  const main = [...weight].sort((a, b) => b[1] - a[1])[0]?.[0] ?? first;
  const textRuns = pieces.map((p) => {
    const r: TextRunStyle = { text: p.text };
    const f = p.format;
    if (f.bold !== main.bold) r.bold = f.bold;
    if (f.italic !== main.italic) r.italic = f.italic;
    if (f.underline !== main.underline) r.underline = f.underline;
    if (f.color !== main.color) r.color = f.color;
    if (f.size !== main.size) r.fontSize = round(f.size);
    if (f.font !== main.font) r.fontFamily = f.font ?? DEFAULT_STYLE.fontFamily;
    return r;
  });
  return { main, runs: textRuns };
}

function fillGradient(ctx: PageContext, rs: ResolvedShape): FillGradient | undefined {
  if (rs.value("FillGradientEnabled") !== "1") return undefined;
  const stops = gradientStops(ctx.doc, rs);
  if (stops.length < 2) return undefined;
  const dir = rs.number("FillGradientDir", 0);
  const angle = rs.number("FillGradientAngle", 0);
  const width = rs.number("Width", 1) || 1;
  const height = rs.number("Height", 1) || 1;
  const g = gradientGeometry(dir, angle, width, height);
  const gradient: FillGradient = {
    kind: g.kind,
    angle: g.kind === "linear" ? round((angle * 180) / Math.PI) : 0,
    stops: stops.map((s) => (s.opacity < 1 ? { offset: s.pos, color: s.color, opacity: s.opacity } : { offset: s.pos, color: s.color })),
  };
  // Local coordinates have y up; the editor's box has y down.
  if (g.kind === "radial") gradient.origin = [round(g.cx / width), round(1 - g.cy / height)];
  return gradient;
}

function styleOf(ctx: PageContext, rs: ResolvedShape, format: TextFormat): NodeStyle {
  const fillPattern = rs.value("FillPattern") ?? "1";
  const linePattern = rs.value("LinePattern") ?? "1";
  const firstRun = rs.text()?.[0];
  const para = rs.row("Paragraph", firstRun?.pp ?? 0);
  const hAlign = para.get("HorzAlign")?.v ?? "1";
  const vAlign = rs.value("VerticalAlign") ?? "1";
  const f = format.main;
  const style: NodeStyle = {
    fill: fillPattern === "0" ? "none" : (parseColor(ctx.doc, rs.value("FillForegnd")) ?? "#ffffff"),
    stroke: linePattern === "0" ? "none" : (parseColor(ctx.doc, rs.value("LineColor")) ?? "#000000"),
    strokeWidth: round(Math.max(0.5, rs.number("LineWeight", 0.75 / 72) * PX_PER_INCH)),
    dash: dashOf(linePattern),
    fontFamily: f.font ?? DEFAULT_STYLE.fontFamily,
    fontSize: round(f.size),
    textColor: f.color,
    bold: f.bold,
    italic: f.italic,
    underline: f.underline,
    align: hAlign === "0" || hAlign === "3" ? "left" : hAlign === "2" ? "right" : "center",
    verticalAlign: vAlign === "0" ? "top" : vAlign === "2" ? "bottom" : "middle",
  };
  const gradient = style.fill !== "none" ? fillGradient(ctx, rs) : undefined;
  if (gradient) style.gradient = gradient;
  const rounding = rs.number("Rounding", 0);
  if (rounding > 0) style.rounding = round(rounding * PX_PER_INCH);
  return style;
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

/** The editor's box for a Visio box of `width` by `height` placed by `m`. */
function boxOf(m: Matrix, width: number, height: number) {
  const [ox, oy] = apply(m, 0, 0);
  const [ax, ay] = apply(m, 1, 0);
  const [bx, by] = apply(m, 0, 1);
  const ux: [number, number] = [ax - ox, ay - oy];
  const uy: [number, number] = [bx - ox, by - oy];
  const w = Math.max(1, width * Math.hypot(ux[0], ux[1]));
  const h = Math.max(1, height * Math.hypot(uy[0], uy[1]));
  const [cx, cy] = apply(m, width / 2, height / 2);
  let angle = (Math.atan2(ux[1], ux[0]) * 180) / Math.PI;
  if (Math.abs(angle) < 0.01) angle = 0;
  // With the page's y flip an unmirrored shape has a negative determinant.
  const mirrored = ux[0] * uy[1] - ux[1] * uy[0] > 0;
  return { x: round(cx - w / 2), y: round(cy - h / 2), w: round(w), h: round(h), angle: round(angle), mirrored };
}

/** Where the shape's text block sits in the shape's own coordinates, and its size. */
function textBlock(rs: ResolvedShape, width: number, height: number): { m: Matrix; w: number; h: number } {
  const w = rs.number("TxtWidth", width);
  const h = rs.number("TxtHeight", height);
  const m = placement(
    rs.number("TxtPinX", width / 2),
    rs.number("TxtPinY", height / 2),
    rs.number("TxtAngle", 0),
    false,
    false,
    rs.number("TxtLocPinX", w / 2),
    rs.number("TxtLocPinY", h / 2),
  );
  return { m, w, h };
}

/** Matrix from the shape's own coordinates to the page. */
function shapeMatrix(rs: ResolvedShape, parent: Matrix): Matrix {
  const width = rs.number("Width", 0);
  const height = rs.number("Height", 0);
  return multiply(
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
  const m = shapeMatrix(rs, parent);
  const { mirrored, ...box } = boxOf(m, width, height);
  const allText = textOf(rs);
  const format = textFormat(ctx, rs, allText);
  // Text Visio places outside the shape, like a caption under an icon, becomes a node of its own.
  const block = savedType === undefined && allText.trim() !== "" ? textBlock(rs, width, height) : undefined;
  const [tcx, tcy] = block ? apply(block.m, block.w / 2, block.h / 2) : [width / 2, height / 2];
  const outside = tcx < 0 || tcx > width || tcy < 0 || tcy > height;
  const text = outside ? "" : allText;
  const base = {
    id: idOf(ctx, shape, "n"),
    ...box,
    text,
    style: styleOf(ctx, rs, format),
    ...(format.runs && !outside ? { runs: format.runs } : {}),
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
  // A group without a body of its own is stood for by its largest part, so glue to the group survives.
  const largest = ctx.nodes
    .slice(before)
    .filter((n) => n.type !== "text")
    .reduce<DiagramNode | undefined>((a, b) => (a && a.w * a.h >= b.w * b.h ? a : b), undefined);
  if (!node && largest) ctx.nodeByShape.set(shape.id, largest.id);
  if (outside && block) {
    const { mirrored: _mirrored, ...labelBox } = boxOf(multiply(m, block.m), block.w, block.h);
    // Drawn in front of the group's parts, as Visio draws a group's text.
    const label: DiagramNode = {
      ...base,
      ...labelBox,
      id: node || largest ? newId("n") : base.id,
      type: "text",
      name: "Text",
      text: allText,
      ...(format.runs ? { runs: format.runs } : {}),
    };
    ctx.nodes.push(label);
    if (!node && !largest) ctx.nodeByShape.set(shape.id, label.id);
  }
}

function importConnector(ctx: PageContext, page: Page, rs: ResolvedShape, parent: Matrix): DiagramEdge {
  const { shape } = rs;
  const point = (xName: string, yName: string): { x: number; y: number } => {
    const [x, y] = apply(parent, rs.number(xName, 0), rs.number(yName, 0));
    return { x: round(x), y: round(y) };
  };
  const savedRouting = userValue(shape, "OpenVisioRouting");
  // What to take from the saved path: all of it for Visio connectors, what OpenVisio marked for its own.
  const keep = savedRouting === undefined ? ["waypoints", "begin", "end"] : (userValue(shape, "OpenVisioKeep") ?? "").split(" ");
  const glued = (prefix: string, xName: string, yName: string): EdgeEnd | undefined => {
    const connect = page.connects.find((c) => c.fromSheet === shape.id && c.fromCell.startsWith(prefix));
    const id = connect ? ctx.nodeByShape.get(connect.toSheet) : undefined;
    const node = id ? ctx.nodeById.get(id) : undefined;
    if (!id || !node) return undefined;
    if (!keep.includes(prefix.toLowerCase())) return { node: id };
    // The end stays on the point where it was saved, such as a connection point.
    const p = point(xName, yName);
    const [lx, ly] = toLocal(node, [p.x, p.y]);
    const fraction = (v: number) => Math.round(v * 10000) / 10000;
    return { node: id, at: { x: fraction(lx / node.w), y: fraction(ly / node.h) } };
  };
  const linePattern = rs.value("LinePattern") ?? "1";
  const m = shapeMatrix(rs, parent);
  // The path as saved, on the page. Visio's own drawing decides how the connector runs.
  const path: [number, number][] = [];
  for (const section of rs.geometry()) {
    if (section.del) continue;
    for (const row of section.rows) {
      const x = Number(row.cells.get("X")?.v);
      const y = Number(row.cells.get("Y")?.v);
      if (!row.del && Number.isFinite(x) && Number.isFinite(y)) path.push(apply(m, x, y));
    }
  }
  const bends = bendsOf(path);
  const square = path.every((p, i) => i === 0 || Math.abs(p[0] - path[i - 1]![0]) < 0.5 || Math.abs(p[1] - path[i - 1]![1]) < 0.5);
  const text = textOf(rs);
  const edge: DiagramEdge = {
    ...DEFAULT_EDGE,
    id: idOf(ctx, shape, "e"),
    from: glued("Begin", "BeginX", "BeginY") ?? point("BeginX", "BeginY"),
    to: glued("End", "EndX", "EndY") ?? point("EndX", "EndY"),
    routing:
      savedRouting === "straight" || savedRouting === "orthogonal"
        ? savedRouting
        : bends.length > 0 && square
          ? "orthogonal"
          : "straight",
    text,
    stroke: parseColor(ctx.doc, rs.value("LineColor")) ?? "#000000",
    strokeWidth: round(Math.max(0.5, rs.number("LineWeight", 0.75 / 72) * PX_PER_INCH)),
    dash: dashOf(linePattern),
    startArrow: hasArrow(rs.value("BeginArrow")),
    endArrow: hasArrow(rs.value("EndArrow")),
  };
  if (keep.includes("waypoints") && bends.length > 0) edge.waypoints = bends.map(([x, y]) => ({ x: round(x), y: round(y) }));
  if (text.trim() !== "") {
    const size = round(charFormat(ctx.doc, rs, rs.text()?.[0]?.cp ?? 0, PX_PER_INCH).size);
    if (Math.abs(size - EDGE_LABEL_SIZE) > 0.05) edge.fontSize = size;
    const block = textBlock(rs, rs.number("Width", 0), rs.number("Height", 0));
    ctx.labels.set(edge.id, apply(multiply(m, block.m), block.w / 2, block.h / 2));
  }
  return edge;
}

/** Corners of a saved path, leaving out its ends and points on a straight run (such as line jumps). */
function bendsOf(path: [number, number][]): [number, number][] {
  const bends: [number, number][] = [];
  for (let i = 1; i + 1 < path.length; i++) {
    const prev = bends[bends.length - 1] ?? path[0]!;
    const [x, y] = path[i]!;
    const next = path[i + 1]!;
    const ax = x - prev[0];
    const ay = y - prev[1];
    const bx = next[0] - x;
    const by = next[1] - y;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    // Within half a pixel of the line through its neighbours: not a corner.
    if (la < 0.5 || lb < 0.5 || (Math.abs(ax * by - ay * bx) / Math.max(la, lb) < 0.5 && ax * bx + ay * by > 0)) continue;
    bends.push([x, y]);
  }
  return bends;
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
    labels: new Map(),
    nodeById: new Map(),
  };
  const theme = pageThemeContext(doc, page);
  for (const shape of page.shapes) visit(ctx, resolveShape(doc, shape, undefined, theme), pageMatrix);
  for (const n of ctx.nodes) ctx.nodeById.set(n.id, n);
  const edges = ctx.connectors.map(({ rs, parent }) => importConnector(ctx, page, rs, parent));
  // Labels keep their place as an offset from the middle of the route, so they follow when shapes move.
  for (const edge of edges) {
    const at = ctx.labels.get(edge.id);
    const route = at ? routeEdge(edge, ctx.nodeById) : undefined;
    if (!at || !route) continue;
    const mid = edgeLabel({}, route);
    const offset = { x: round(at[0] - mid.x), y: round(at[1] - mid.y) };
    if (Math.hypot(offset.x, offset.y) > 0.5) edge.labelOffset = offset;
  }
  const result: DiagramPage = { id: newId("p"), name: page.name, width: round(width), height: round(height), nodes: ctx.nodes, edges };
  const comments = importComments(userValue(page.sheet, "OpenVisioComments"), new Set(ctx.nodes.map((n) => n.id)));
  if (comments.length > 0) result.comments = comments;
  return result;
}

export function importVsdx(doc: VisioDocument): Diagram {
  const pages = doc.pages.filter((p) => !p.background).map((p) => importPage(doc, p));
  return pages.length > 0 ? { pages } : createDiagram();
}
