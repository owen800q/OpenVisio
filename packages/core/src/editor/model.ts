/**
 * The editor's own diagram model.
 *
 * It is deliberately simpler than a Visio ShapeSheet: nodes are boxes with a
 * geometry type, edges are connectors between nodes. Units are pixels at
 * 96 per inch with the y axis pointing down, as on screen. `write.ts` turns
 * the model into a .vsdx package and `import.ts` builds it from one.
 *
 * Every value is plain JSON, and updates never mutate: each change produces
 * new objects, so undo is a list of earlier diagrams.
 */
import type { SubPath } from "../geometry.js";

export type Dash = "solid" | "dashed" | "dotted";
export type Align = "left" | "center" | "right";
export type VerticalAlign = "top" | "middle" | "bottom";

export interface NodeStyle {
  /** CSS colour, or "none". */
  fill: string;
  stroke: string;
  /** Line width in pixels. */
  strokeWidth: number;
  dash: Dash;
  fontFamily: string;
  /** Font size in pixels. */
  fontSize: number;
  textColor: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  align: Align;
  /** Where the text sits in the box. Drawings saved before this existed have none: middle. */
  verticalAlign?: VerticalAlign;
  /** A gradient that replaces the plain fill colour. */
  gradient?: FillGradient;
  /** Corner radius in pixels, applied to every corner of the outline. */
  rounding?: number;
}

export interface GradientStop {
  /** 0 to 1. */
  offset: number;
  color: string;
  /** 0 to 1; 1 when left out. */
  opacity?: number;
}

export interface FillGradient {
  kind: "linear" | "radial";
  /** Linear: direction in degrees, clockwise on screen, 0 is left to right. */
  angle: number;
  /** Radial: start point as fractions of the box, from the top-left corner. */
  origin?: [number, number];
  stops: GradientStop[];
}

/**
 * Formatting of part of a node's text. Fields left out use the node style.
 * Runs only apply while their texts joined still equal the node's text, so
 * editing the text falls back to the node style.
 */
export interface TextRunStyle {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  color?: string;
  fontSize?: number;
  fontFamily?: string;
}

export interface NodeImage {
  /** `data:` URL of a PNG, JPEG, GIF or SVG image. */
  dataUrl: string;
}

export interface DiagramNode {
  id: string;
  /** Geometry id from the shape library, or "image" / "custom". */
  type: string;
  /** Display name of the kind of shape, e.g. "Process" or "Router". */
  name: string;
  /** Top-left corner of the unrotated box. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Rotation in degrees, clockwise on screen, around the box centre. */
  angle: number;
  text: string;
  style: NodeStyle;
  image?: NodeImage;
  /** For "custom": outline with coordinates as fractions of the box (0 to 1). */
  path?: SubPath[];
  /** Mixed formatting inside the text, e.g. a bold first line. */
  runs?: TextRunStyle[];
}

/** The node's text runs, or `undefined` when there are none or they no longer match its text. */
export function activeRuns(node: Pick<DiagramNode, "text" | "runs">): TextRunStyle[] | undefined {
  if (!node.runs || node.runs.length === 0) return undefined;
  return node.runs.map((r) => r.text).join("") === node.text ? node.runs : undefined;
}

const TEXT_STYLE_KEYS: (keyof NodeStyle)[] = ["fontFamily", "fontSize", "textColor", "bold", "italic", "underline"];

/**
 * Apply a style change to a node. A new fill colour replaces a gradient, and
 * a change to the text format applies to all of the text, so it replaces any
 * mixed formatting.
 */
export function restyleNode(node: DiagramNode, patch: Partial<NodeStyle>): DiagramNode {
  const style: NodeStyle = { ...node.style, ...patch };
  if ("fill" in patch && patch.fill !== node.style.fill && !("gradient" in patch)) delete style.gradient;
  const next: DiagramNode = { ...node, style };
  if (TEXT_STYLE_KEYS.some((k) => k in patch && patch[k] !== node.style[k])) delete next.runs;
  return next;
}

/**
 * A connector end: glued to a node, or a free page point. A glued end with
 * `at` sits on that point of the node, as fractions of its box from the
 * top-left corner (a Visio connection point); without it the end slides
 * along the outline.
 */
export type EdgeEnd = { node: string; at?: { x: number; y: number } } | { x: number; y: number };
export type Routing = "orthogonal" | "straight";

export interface DiagramEdge {
  id: string;
  from: EdgeEnd;
  to: EdgeEnd;
  routing: Routing;
  text: string;
  stroke: string;
  strokeWidth: number;
  dash: Dash;
  startArrow: boolean;
  endArrow: boolean;
  /** Bend points the route passes through, in page coordinates. Kept from Visio drawings. */
  waypoints?: { x: number; y: number }[];
  /** Label font size in pixels; EDGE_LABEL_SIZE when left out. */
  fontSize?: number;
  /** Where the label sits, as an offset from the middle of the route; the middle when left out. */
  labelOffset?: { x: number; y: number };
}

/** A review comment pinned to the page. */
export interface DiagramComment {
  id: string;
  /** Number shown on the pin. */
  n: number;
  /** "ai" comments may be sent to the AI agent; "note" comments never are. */
  kind: "ai" | "note";
  text: string;
  /** Position: an offset from the target node's corner, or a page point without a target. */
  x: number;
  y: number;
  /** Id of the node the pin is attached to. */
  target?: string;
  resolved: boolean;
  /** What was done about the comment, e.g. by the AI agent. */
  reply?: string;
  /** Milliseconds since 1970. */
  created: number;
}

export interface DiagramPage {
  id: string;
  name: string;
  width: number;
  height: number;
  /** Drawing order: later entries are in front. */
  nodes: DiagramNode[];
  edges: DiagramEdge[];
  comments?: DiagramComment[];
}

export interface Diagram {
  pages: DiagramPage[];
}

export const PX_PER_INCH = 96;

export const DEFAULT_STYLE: NodeStyle = {
  fill: "#ffffff",
  stroke: "#232a31",
  strokeWidth: 2,
  dash: "solid",
  fontFamily: "Calibri",
  fontSize: 14,
  textColor: "#232a31",
  bold: false,
  italic: false,
  underline: false,
  align: "center",
  verticalAlign: "middle",
};

/** Font size of connector labels, in pixels, unless the connector has its own. */
export const EDGE_LABEL_SIZE = 12;

export const DEFAULT_EDGE = {
  routing: "orthogonal" as Routing,
  text: "",
  stroke: "#6b7580",
  strokeWidth: 2,
  dash: "solid" as Dash,
  startArrow: false,
  endArrow: true,
};

let counter = 0;

/**
 * A new id, unique within this session and unlikely to clash with imported
 * ids, or with ids made at the same moment in someone else's browser while
 * both edit a shared drawing.
 */
export function newId(prefix = "n"): string {
  counter += 1;
  const random = Math.floor(Math.random() * 36 ** 4).toString(36).padStart(4, "0");
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}${random}`;
}

/** A4 portrait at 96 dpi. */
export const PAGE_SIZES = {
  "A4 portrait": { width: 794, height: 1123 },
  "A4 landscape": { width: 1123, height: 794 },
  "A3 landscape": { width: 1587, height: 1123 },
  "Letter portrait": { width: 816, height: 1056 },
  "Letter landscape": { width: 1056, height: 816 },
} as const;

export function createPage(name: string, size: { width: number; height: number } = PAGE_SIZES["A4 landscape"]): DiagramPage {
  return { id: newId("p"), name, width: size.width, height: size.height, nodes: [], edges: [] };
}

export function createDiagram(): Diagram {
  return { pages: [createPage("Page-1")] };
}

export function isNodeEnd(end: EdgeEnd): end is { node: string; at?: { x: number; y: number } } {
  return "node" in end;
}

/** Remove nodes and edges by id; edges glued to a removed node go with it. */
export function removeItems(page: DiagramPage, ids: ReadonlySet<string>): DiagramPage {
  const nodes = page.nodes.filter((n) => !ids.has(n.id));
  const edges = page.edges.filter(
    (e) =>
      !ids.has(e.id) &&
      !(isNodeEnd(e.from) && ids.has(e.from.node)) &&
      !(isNodeEnd(e.to) && ids.has(e.to.node)),
  );
  const next: DiagramPage = { ...page, nodes, edges };
  if (page.comments) {
    // Comments outlive the shape they were pinned to; they stay where they were.
    next.comments = page.comments.map((c) => {
      const node = c.target !== undefined && ids.has(c.target) ? page.nodes.find((n) => n.id === c.target) : undefined;
      if (!node) return c;
      const { target: _target, ...rest } = c;
      return { ...rest, x: node.x + c.x, y: node.y + c.y };
    });
  }
  return next;
}

/** Where a comment's pin sits on the page. */
export function commentPosition(page: DiagramPage, comment: DiagramComment): [number, number] {
  const node = comment.target !== undefined ? page.nodes.find((n) => n.id === comment.target) : undefined;
  return node ? [node.x + comment.x, node.y + comment.y] : [comment.x, comment.y];
}

/**
 * Keep connectors' bend points in step with a change: they move along when
 * both ends move by the same amount, and are dropped when the ends move apart,
 * so the connector is routed afresh.
 */
export function followWaypoints(prev: DiagramPage, next: DiagramPage): DiagramPage {
  if (next === prev || !next.edges.some((e) => e.waypoints)) return next;
  const before = new Map(prev.nodes.map((n) => [n.id, n]));
  const after = new Map(next.nodes.map((n) => [n.id, n]));
  const shift = (a: EdgeEnd, b: EdgeEnd): [number, number] | undefined => {
    if (!isNodeEnd(a) || !isNodeEnd(b)) return isNodeEnd(a) || isNodeEnd(b) ? undefined : [b.x - a.x, b.y - a.y];
    const n = before.get(a.node);
    const m = after.get(b.node);
    if (a.node !== b.node || !n || !m || n.w !== m.w || n.h !== m.h || n.angle !== m.angle) return undefined;
    return [m.x - n.x, m.y - n.y];
  };
  const old = new Map(prev.edges.map((e) => [e.id, e]));
  let changed = false;
  const edges = next.edges.map((e) => {
    const o = old.get(e.id);
    if (!e.waypoints || !o) return e;
    const s = shift(o.from, e.from);
    const t = shift(o.to, e.to);
    if (s && t && s[0] === 0 && s[1] === 0 && t[0] === 0 && t[1] === 0) return e;
    changed = true;
    if (s && t && Math.abs(s[0] - t[0]) < 1e-6 && Math.abs(s[1] - t[1]) < 1e-6) {
      return { ...e, waypoints: e.waypoints.map((p) => ({ x: p.x + s[0], y: p.y + s[1] })) };
    }
    const { waypoints: _waypoints, ...rest } = e;
    return rest;
  });
  return changed ? { ...next, edges } : next;
}

/** Copy nodes, and the edges that run between them, with fresh ids and an offset. */
export function duplicateItems(
  page: DiagramPage,
  ids: ReadonlySet<string>,
  offset = 24,
): { nodes: DiagramNode[]; edges: DiagramEdge[] } {
  const map = new Map<string, string>();
  const nodes = page.nodes
    .filter((n) => ids.has(n.id))
    .map((n) => {
      const id = newId();
      map.set(n.id, id);
      return { ...n, id, x: n.x + offset, y: n.y + offset };
    });
  const mapEnd = (end: EdgeEnd): EdgeEnd | undefined => {
    if (!isNodeEnd(end)) return { x: end.x + offset, y: end.y + offset };
    const id = map.get(end.node);
    return id ? { ...end, node: id } : undefined;
  };
  const edges: DiagramEdge[] = [];
  for (const e of page.edges) {
    const bothInside = [e.from, e.to].every((end) => !isNodeEnd(end) || map.has(end.node));
    if (!ids.has(e.id) && !(bothInside && isNodeEnd(e.from) && isNodeEnd(e.to))) continue;
    const from = mapEnd(e.from);
    const to = mapEnd(e.to);
    if (!from || !to) continue;
    const copy: DiagramEdge = { ...e, id: newId("e"), from, to };
    if (e.waypoints) copy.waypoints = e.waypoints.map((p) => ({ x: p.x + offset, y: p.y + offset }));
    edges.push(copy);
  }
  return { nodes, edges };
}
