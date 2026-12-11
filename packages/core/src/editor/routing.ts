/** Where connectors attach to shapes and which path they take. */
import { flatten, nodeOutline } from "./library.js";
import { isNodeEnd, type DiagramEdge, type DiagramNode, type DiagramPage, type EdgeEnd } from "./model.js";

export type Point = [number, number];

export function nodeCenter(node: Pick<DiagramNode, "x" | "y" | "w" | "h">): Point {
  return [node.x + node.w / 2, node.y + node.h / 2];
}

function rotate(point: Point, center: Point, degrees: number): Point {
  if (degrees === 0) return point;
  const a = (degrees * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const dx = point[0] - center[0];
  const dy = point[1] - center[1];
  return [center[0] + dx * cos - dy * sin, center[1] + dx * sin + dy * cos];
}

/** Page point for a point given in the node's own box coordinates. */
export function toPage(node: DiagramNode, local: Point): Point {
  return rotate([node.x + local[0], node.y + local[1]], nodeCenter(node), node.angle);
}

/** Box coordinates of a page point. */
export function toLocal(node: DiagramNode, page: Point): Point {
  const p = rotate(page, nodeCenter(node), -node.angle);
  return [p[0] - node.x, p[1] - node.y];
}

/** Is the page point inside the node's (rotated) box? */
export function hitNode(node: DiagramNode, point: Point, margin = 0): boolean {
  const [lx, ly] = toLocal(node, point);
  return lx >= -margin && ly >= -margin && lx <= node.w + margin && ly <= node.h + margin;
}

/**
 * The point where a ray from the node's centre towards `target` leaves the
 * node's outline. Falls back to the centre for degenerate shapes.
 */
export function borderPoint(node: DiagramNode, target: Point): Point {
  const center: Point = [node.w / 2, node.h / 2];
  const [tx, ty] = toLocal(node, target);
  const dx = tx - center[0];
  const dy = ty - center[1];
  if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return nodeCenter(node);
  let best = -1;
  // Only the first sub-path is the outer outline; later ones are inner detail.
  const outline = flatten(nodeOutline(node).filter((s) => s.closed).slice(0, 1))[0] ?? [];
  for (let i = 0; i + 1 < outline.length; i++) {
    const a = outline[i] as Point;
    const b = outline[i + 1] as Point;
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const denom = dx * ey - dy * ex;
    if (Math.abs(denom) < 1e-12) continue;
    const t = ((a[0] - center[0]) * ey - (a[1] - center[1]) * ex) / denom;
    const u = ((a[0] - center[0]) * dy - (a[1] - center[1]) * dx) / denom;
    if (t > 0 && u >= -1e-9 && u <= 1 + 1e-9 && t > best) best = t;
  }
  if (best < 0) return nodeCenter(node);
  return toPage(node, [center[0] + dx * best, center[1] + dy * best]);
}

interface ResolvedEnd {
  center: Point;
  node?: DiagramNode;
}

function resolveEnd(end: EdgeEnd, nodes: Map<string, DiagramNode>): ResolvedEnd | undefined {
  if (!isNodeEnd(end)) return { center: [end.x, end.y] };
  const node = nodes.get(end.node);
  return node ? { center: nodeCenter(node), node } : undefined;
}

function attach(end: ResolvedEnd, toward: Point): Point {
  return end.node ? borderPoint(end.node, toward) : end.center;
}

/**
 * Points of a connector in page coordinates, or `undefined` when a node it
 * is glued to no longer exists.
 */
export function routeEdge(edge: DiagramEdge, nodes: Map<string, DiagramNode>): Point[] | undefined {
  const a = resolveEnd(edge.from, nodes);
  const b = resolveEnd(edge.to, nodes);
  if (!a || !b) return undefined;
  if (edge.routing === "straight") {
    return [attach(a, b.center), attach(b, a.center)];
  }
  const dx = b.center[0] - a.center[0];
  const dy = b.center[1] - a.center[1];
  const far = 1e6;
  if (Math.abs(dx) >= Math.abs(dy)) {
    const sign = dx >= 0 ? 1 : -1;
    const start = attach(a, [a.center[0] + sign * far, a.center[1]]);
    const end = attach(b, [b.center[0] - sign * far, b.center[1]]);
    if (Math.abs(start[1] - end[1]) < 0.5) return [start, [end[0], start[1]]];
    const mid = (start[0] + end[0]) / 2;
    return [start, [mid, start[1]], [mid, end[1]], end];
  }
  const sign = dy >= 0 ? 1 : -1;
  const start = attach(a, [a.center[0], a.center[1] + sign * far]);
  const end = attach(b, [b.center[0], b.center[1] - sign * far]);
  if (Math.abs(start[0] - end[0]) < 0.5) return [start, [start[0], end[1]]];
  const mid = (start[1] + end[1]) / 2;
  return [start, [start[0], mid], [end[0], mid], end];
}

/** Routes of every edge on a page, keyed by edge id. */
export function routePage(page: DiagramPage): Map<string, Point[]> {
  const nodes = new Map(page.nodes.map((n) => [n.id, n]));
  const routes = new Map<string, Point[]>();
  for (const edge of page.edges) {
    const route = routeEdge(edge, nodes);
    if (route) routes.set(edge.id, route);
  }
  return routes;
}

/** The point halfway along a polyline, for placing a label. */
export function midpoint(points: Point[]): Point {
  let total = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    total += Math.hypot((points[i + 1] as Point)[0] - (points[i] as Point)[0], (points[i + 1] as Point)[1] - (points[i] as Point)[1]);
  }
  let remaining = total / 2;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i] as Point;
    const b = points[i + 1] as Point;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (remaining <= length && length > 0) {
      const t = remaining / length;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    remaining -= length;
  }
  return points[0] ?? [0, 0];
}

/** Distance from a point to a polyline. */
export function distanceToPolyline(points: Point[], p: Point): number {
  let best = Infinity;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i] as Point;
    const b = points[i + 1] as Point;
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const len2 = ex * ex + ey * ey;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / len2));
    best = Math.min(best, Math.hypot(p[0] - (a[0] + ex * t), p[1] - (a[1] + ey * t)));
  }
  return best;
}
