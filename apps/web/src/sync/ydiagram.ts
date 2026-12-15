/**
 * The shared form of a drawing: a Yjs document that several browsers edit
 * at once and that merges their changes.
 *
 * Layout of the document:
 *
 *   meta        Y.Map    name: the drawing's file name
 *   pageOrder   Y.Array  page ids, in tab order
 *   pages       Y.Map    page id -> Y.Map
 *                 name, width, height   plain values
 *                 nodes      Y.Map  node id -> Y.Map (one entry per node field)
 *                 nodeOrder  Y.Array node ids, back to front
 *                 edges      Y.Map  edge id -> Y.Map (one entry per edge field)
 *                 edgeOrder  Y.Array edge ids
 *                 comments   Y.Map  comment id -> Y.Map (one entry per field)
 *
 * Each field of a shape is its own entry, so two people who change different
 * things about the same shape (one moves it, one colours it) both keep their
 * change. For the same field, the later change wins.
 *
 * The editor itself keeps working on plain `Diagram` objects. `writeDiagram`
 * puts the difference between two diagrams into the document, and
 * `readDiagram` turns the document back into a diagram.
 */
import * as Y from "yjs";
import { DEFAULT_EDGE, DEFAULT_STYLE } from "@openvisio/core";
import type { Diagram, DiagramComment, DiagramEdge, DiagramNode, DiagramPage, EdgeEnd } from "@openvisio/core";

type Item = { id: string };

const meta = (doc: Y.Doc) => doc.getMap<unknown>("meta");
const pageOrder = (doc: Y.Doc) => doc.getArray<string>("pageOrder");
const pagesMap = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>("pages");

/** Values are plain JSON; compare them by content. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A JSON copy, so nothing in the document shares objects with the editor. */
function plain<T>(value: T): T {
  return typeof value === "object" && value !== null ? (JSON.parse(JSON.stringify(value)) as T) : value;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function child<T extends Y.AbstractType<any>>(map: Y.Map<unknown>, key: string, make: () => T): T {
  const existing = map.get(key);
  if (existing instanceof Y.AbstractType) return existing as T;
  const created = make();
  map.set(key, created);
  return created;
}

/** Set the fields of `next` on `target`, touching only what changed. */
function writeFields(target: Y.Map<unknown>, prev: object | undefined, next: object): void {
  const p = (prev ?? {}) as Record<string, unknown>;
  const n = next as Record<string, unknown>;
  for (const [key, value] of Object.entries(n)) {
    if (value === undefined) continue;
    if (prev && same(p[key], value) && target.has(key)) continue;
    if (!target.has(key) || !same(target.get(key), value)) target.set(key, plain(value));
  }
  // Only remove what this change removed, so a field someone else just added stays.
  const candidates = prev ? Object.keys(p) : [...target.keys()];
  for (const key of candidates) {
    if ((!(key in n) || n[key] === undefined) && target.has(key)) target.delete(key);
  }
}

/** `old` when it holds the same items, so unchanged lists keep their identity. */
function keepList<T>(old: readonly T[] | undefined, fresh: T[]): T[] {
  return old && old.length === fresh.length && old.every((item, i) => item === fresh[i]) ? (old as T[]) : fresh;
}

function readFields(map: Y.Map<unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of map.entries()) out[key] = value;
  return out;
}

/*
 * The document can hold a shape that lacks some of its fields. When one
 * person changes a shape while another deletes it, and the second then undoes
 * the delete, Yjs brings the shape back without the fields the first person
 * changed: their new values lived in the deleted copy. Other browsers, older
 * versions and bugs can also write odd values. The editor expects complete
 * shapes, so every item is completed here, and an item that cannot be made
 * sense of is left out, rather than letting one bad shape stop the page.
 */

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const size = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : fallback);
const str = (v: unknown, fallback: string): string => (typeof v === "string" ? v : fallback);
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === "boolean" ? v : fallback);

function fixNode(id: string, raw: Record<string, unknown>): DiagramNode {
  const node = {
    ...raw,
    id,
    type: str(raw.type, "rectangle"),
    name: str(raw.name, ""),
    x: num(raw.x, 0),
    y: num(raw.y, 0),
    w: size(raw.w, 120),
    h: size(raw.h, 60),
    angle: num(raw.angle, 0),
    text: str(raw.text, ""),
    style: { ...DEFAULT_STYLE, ...(isObject(raw.style) ? raw.style : {}) },
  } as DiagramNode & Record<string, unknown>;
  if (node.image !== undefined && !(isObject(node.image) && typeof node.image.dataUrl === "string")) delete node.image;
  if (node.path !== undefined && !Array.isArray(node.path)) delete node.path;
  if (node.runs !== undefined && !Array.isArray(node.runs)) delete node.runs;
  return node;
}

function fixEnd(v: unknown): EdgeEnd | undefined {
  if (!isObject(v)) return undefined;
  if (typeof v.node === "string") {
    const at = v.at;
    return isObject(at) && Number.isFinite(at.x) && Number.isFinite(at.y) ? { node: v.node, at: { x: at.x as number, y: at.y as number } } : { node: v.node };
  }
  if (typeof v.x === "number" && typeof v.y === "number" && Number.isFinite(v.x) && Number.isFinite(v.y)) return { x: v.x, y: v.y };
  return undefined;
}

/** A connector that has lost an end cannot be drawn, so it is left out. */
function fixEdge(id: string, raw: Record<string, unknown>): DiagramEdge | undefined {
  const from = fixEnd(raw.from);
  const to = fixEnd(raw.to);
  if (!from || !to) return undefined;
  const edge: DiagramEdge & Record<string, unknown> = {
    ...raw,
    id,
    from,
    to,
    routing: raw.routing === "straight" ? "straight" : "orthogonal",
    text: str(raw.text, DEFAULT_EDGE.text),
    stroke: str(raw.stroke, DEFAULT_EDGE.stroke),
    strokeWidth: num(raw.strokeWidth, DEFAULT_EDGE.strokeWidth),
    dash: raw.dash === "dashed" || raw.dash === "dotted" ? raw.dash : "solid",
    startArrow: bool(raw.startArrow, DEFAULT_EDGE.startArrow),
    endArrow: bool(raw.endArrow, DEFAULT_EDGE.endArrow),
  };
  const isPoint = (p: unknown) => isObject(p) && Number.isFinite(p.x) && Number.isFinite(p.y);
  if (edge.waypoints !== undefined && !(Array.isArray(edge.waypoints) && edge.waypoints.every(isPoint))) delete edge.waypoints;
  if (edge.labelOffset !== undefined && !isPoint(edge.labelOffset)) delete edge.labelOffset;
  if (edge.fontSize !== undefined && !(typeof edge.fontSize === "number" && edge.fontSize > 0)) delete edge.fontSize;
  return edge;
}

function fixComment(id: string, raw: Record<string, unknown>): DiagramComment {
  const comment: DiagramComment = {
    ...raw,
    id,
    n: num(raw.n, 0),
    kind: raw.kind === "ai" ? "ai" : "note",
    text: str(raw.text, ""),
    x: num(raw.x, 0),
    y: num(raw.y, 0),
    resolved: bool(raw.resolved, false),
    created: num(raw.created, 0),
  };
  if (comment.target !== undefined && typeof comment.target !== "string") delete comment.target;
  if (comment.reply !== undefined && typeof comment.reply !== "string") delete comment.reply;
  return comment;
}

/**
 * Bring an order array in line with `next`. Removals and additions at the end
 * become small edits, so they merge with other people's; anything else
 * (bring to front, send to back) rewrites the order.
 */
function writeOrder(order: Y.Array<string>, next: readonly string[]): void {
  const current = order.toArray();
  if (current.length === next.length && current.every((id, i) => id === next[i])) return;
  const keep = new Set(next);
  for (let i = current.length - 1; i >= 0; i--) {
    if (!keep.has(current[i] as string)) order.delete(i, 1);
  }
  const remaining = order.toArray();
  const isPrefix = remaining.length <= next.length && remaining.every((id, i) => id === next[i]);
  if (isPrefix) {
    if (next.length > remaining.length) order.push(next.slice(remaining.length));
    return;
  }
  order.delete(0, order.length);
  order.push([...next]);
}

/** Ids in order, without repeats, limited to what exists, with anything missing at the end. */
function readOrder(order: Y.Array<string> | undefined, map: Y.Map<unknown>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of order?.toArray() ?? []) {
    if (!seen.has(id) && map.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  for (const id of [...map.keys()].sort()) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function writeItems<T extends Item>(
  page: Y.Map<unknown>,
  mapKey: string,
  orderKey: string | null,
  prev: readonly T[] | undefined,
  next: readonly T[],
): void {
  if (prev === next) return;
  const items = child(page, mapKey, () => new Y.Map<Y.Map<unknown>>()) as Y.Map<Y.Map<unknown>>;
  const before = new Map((prev ?? []).map((item) => [item.id, item]));
  const ids = new Set<string>();
  for (const item of next) {
    ids.add(item.id);
    const old = before.get(item.id);
    if (old === item) continue;
    let target = items.get(item.id);
    if (!(target instanceof Y.Map)) {
      target = new Y.Map<unknown>();
      items.set(item.id, target);
      writeFields(target, undefined, item);
    } else {
      writeFields(target, old, item);
    }
  }
  for (const id of prev ? before.keys() : [...items.keys()]) {
    if (!ids.has(id) && items.has(id)) items.delete(id);
  }
  if (orderKey) writeOrder(child(page, orderKey, () => new Y.Array<string>()), next.map((item) => item.id));
}

function writePage(pages: Y.Map<Y.Map<unknown>>, prev: DiagramPage | undefined, next: DiagramPage): void {
  if (prev === next) return;
  let page = pages.get(next.id);
  if (!(page instanceof Y.Map)) {
    page = new Y.Map<unknown>();
    pages.set(next.id, page);
    prev = undefined;
  }
  for (const key of ["name", "width", "height"] as const) {
    if (page.get(key) !== next[key]) page.set(key, next[key]);
  }
  writeItems(page, "nodes", "nodeOrder", prev?.nodes, next.nodes);
  writeItems(page, "edges", "edgeOrder", prev?.edges, next.edges);
  writeItems(page, "comments", null, prev?.comments, next.comments ?? []);
}

/**
 * Put the changes from `prev` to `next` into the document. `prev` must be the
 * diagram the document held, as `readDiagram` returned it or as last written;
 * with no `prev` every field is compared against the document.
 */
export function writeDiagram(doc: Y.Doc, prev: Diagram | undefined, next: Diagram, origin?: unknown): void {
  doc.transact(() => {
    const pages = pagesMap(doc);
    const before = new Map((prev?.pages ?? []).map((p) => [p.id, p]));
    for (const page of next.pages) writePage(pages, before.get(page.id), page);
    const keep = new Set(next.pages.map((p) => p.id));
    for (const id of prev ? before.keys() : [...pages.keys()]) {
      if (!keep.has(id) && pages.has(id)) pages.delete(id);
    }
    writeOrder(pageOrder(doc), next.pages.map((p) => p.id));
  }, origin);
}

/**
 * The diagram the document holds. Objects that have not changed since
 * `previous` are reused, so the editor redraws only what changed.
 */
export function readDiagram(doc: Y.Doc, previous?: Diagram): Diagram {
  const pages = pagesMap(doc);
  const oldPages = new Map((previous?.pages ?? []).map((p) => [p.id, p]));
  const out: DiagramPage[] = [];
  for (const id of readOrder(pageOrder(doc), pages as Y.Map<unknown>)) {
    const page = pages.get(id);
    if (!(page instanceof Y.Map)) continue;
    const old = oldPages.get(id);
    const readItems = <T extends Item>(
      mapKey: string,
      orderKey: string | null,
      oldItems: readonly T[] | undefined,
      fix: (id: string, raw: Record<string, unknown>) => T | undefined,
    ): T[] => {
      const items = page.get(mapKey);
      if (!(items instanceof Y.Map)) return [];
      const order = orderKey ? page.get(orderKey) : undefined;
      const ids = orderKey ? readOrder(order instanceof Y.Array ? (order as Y.Array<string>) : undefined, items) : [...items.keys()];
      const reuse = new Map((oldItems ?? []).map((item) => [item.id, item]));
      return ids.flatMap((itemId) => {
        const map = items.get(itemId);
        if (!(map instanceof Y.Map)) return [];
        const fresh = fix(itemId, readFields(map as Y.Map<unknown>));
        if (!fresh) return [];
        const prior = reuse.get(itemId);
        return [prior && same(prior, fresh) ? prior : fresh];
      });
    };
    const nodes = keepList(old?.nodes, readItems<DiagramNode>("nodes", "nodeOrder", old?.nodes, fixNode));
    const edges = keepList(old?.edges, readItems<DiagramEdge>("edges", "edgeOrder", old?.edges, fixEdge));
    const comments = keepList(
      old?.comments,
      readItems<DiagramComment>("comments", null, old?.comments, fixComment).sort((a, b) => a.n - b.n || a.created - b.created),
    );
    const next: DiagramPage = {
      id,
      name: str(page.get("name"), ""),
      width: size(page.get("width"), 1123),
      height: size(page.get("height"), 794),
      nodes,
      edges,
    };
    if (comments.length > 0 || old?.comments) next.comments = comments;
    const unchanged =
      old &&
      old.name === next.name &&
      old.width === next.width &&
      old.height === next.height &&
      old.nodes.length === nodes.length &&
      old.nodes.every((n, i) => n === nodes[i]) &&
      old.edges.length === edges.length &&
      old.edges.every((e, i) => e === edges[i]) &&
      (old.comments ?? []).length === comments.length &&
      (old.comments ?? []).every((c, i) => c === comments[i]);
    out.push(unchanged ? old : next);
  }
  if (previous && previous.pages.length === out.length && previous.pages.every((p, i) => p === out[i])) return previous;
  return { pages: out };
}

export function readName(doc: Y.Doc): string | undefined {
  const name = meta(doc).get("name");
  return typeof name === "string" ? name : undefined;
}

export function writeName(doc: Y.Doc, name: string, origin?: unknown): void {
  if (readName(doc) === name) return;
  doc.transact(() => meta(doc).set("name", name), origin);
}

/** A new document holding `diagram`, as one update to send to the server. */
export function encodeDiagram(diagram: Diagram, name: string): Uint8Array {
  const doc = new Y.Doc();
  writeDiagram(doc, undefined, diagram);
  writeName(doc, name);
  const update = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return update;
}
