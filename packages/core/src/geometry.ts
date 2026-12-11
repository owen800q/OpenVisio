/**
 * Converts ShapeSheet Geometry sections into path segments in the shape's
 * local coordinate system (inches, y axis pointing up). Arcs, ellipses and
 * NURBS are converted to cubic Béziers or polylines so that any affine
 * transform can be applied to the points afterwards.
 */
import type { Cell, Section } from "./model.js";

export type Segment =
  | { k: "M"; x: number; y: number }
  | { k: "L"; x: number; y: number }
  | { k: "C"; x1: number; y1: number; x2: number; y2: number; x: number; y: number };

export interface SubPath {
  segments: Segment[];
  closed: boolean;
}

export interface GeometryPath {
  ix: number;
  noFill: boolean;
  noLine: boolean;
  noShow: boolean;
  subPaths: SubPath[];
}

function n(cells: Map<string, Cell>, name: string, fallback = 0): number {
  const v = cells.get(name)?.v;
  if (v === undefined || v === "") return fallback;
  const value = Number(v);
  return Number.isFinite(value) ? value : fallback;
}

/** Arguments of a `NAME(a, b, c)` formula as numbers. */
function formulaArgs(cell: Cell | undefined, name: string): number[] | undefined {
  const source = [cell?.v, cell?.f].find((s) => s !== undefined && s.toUpperCase().includes(name + "("));
  if (!source) return undefined;
  const open = source.indexOf("(");
  const close = source.lastIndexOf(")");
  if (open < 0 || close < open) return undefined;
  const args = source
    .slice(open + 1, close)
    .split(",")
    .map((s) => Number(s.trim()));
  return args.every((a) => Number.isFinite(a)) ? args : undefined;
}

/** Append Bézier segments for a circular arc in a space mapped by `map`. */
function arcSegments(
  out: Segment[],
  cx: number,
  cy: number,
  r: number,
  a0: number,
  sweep: number,
  map: (x: number, y: number) => [number, number],
): void {
  const pieces = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const step = sweep / pieces;
  const k = (4 / 3) * Math.tan(step / 4);
  for (let i = 0; i < pieces; i++) {
    const t0 = a0 + i * step;
    const t1 = t0 + step;
    const [x1, y1] = map(cx + r * (Math.cos(t0) - k * Math.sin(t0)), cy + r * (Math.sin(t0) + k * Math.cos(t0)));
    const [x2, y2] = map(cx + r * (Math.cos(t1) + k * Math.sin(t1)), cy + r * (Math.sin(t1) - k * Math.cos(t1)));
    const [x, y] = map(cx + r * Math.cos(t1), cy + r * Math.sin(t1));
    out.push({ k: "C", x1, y1, x2, y2, x, y });
  }
}

const identity = (x: number, y: number): [number, number] => [x, y];

/** Circle through three points, or undefined when they are collinear. */
function circleThrough(
  x0: number, y0: number, x1: number, y1: number, x2: number, y2: number,
): { cx: number; cy: number; r: number } | undefined {
  const d = 2 * (x0 * (y1 - y2) + x1 * (y2 - y0) + x2 * (y0 - y1));
  if (Math.abs(d) < 1e-12) return undefined;
  const s0 = x0 * x0 + y0 * y0;
  const s1 = x1 * x1 + y1 * y1;
  const s2 = x2 * x2 + y2 * y2;
  const cx = (s0 * (y1 - y2) + s1 * (y2 - y0) + s2 * (y0 - y1)) / d;
  const cy = (s0 * (x2 - x1) + s1 * (x0 - x2) + s2 * (x1 - x0)) / d;
  return { cx, cy, r: Math.hypot(x0 - cx, y0 - cy) };
}

/** Arc from p0 to p1 that passes through `via`, all in circle space. */
function arcVia(
  out: Segment[],
  x0: number, y0: number, vx: number, vy: number, x1: number, y1: number,
  map: (x: number, y: number) => [number, number],
): boolean {
  const circle = circleThrough(x0, y0, vx, vy, x1, y1);
  if (!circle) return false;
  const { cx, cy, r } = circle;
  const a0 = Math.atan2(y0 - cy, x0 - cx);
  const av = Math.atan2(vy - cy, vx - cx);
  const a1 = Math.atan2(y1 - cy, x1 - cx);
  const ccw = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  // Go counter-clockwise if the via point is met before the end point.
  const sweep = ccw(av - a0) <= ccw(a1 - a0) ? ccw(a1 - a0) : ccw(a1 - a0) - 2 * Math.PI;
  arcSegments(out, cx, cy, r, a0, sweep, map);
  return true;
}

function ellipticalArc(
  out: Segment[],
  x0: number, y0: number, x: number, y: number,
  ax: number, ay: number, angle: number, ratio: number,
): void {
  // Rotate by -angle and squash the major axis so the ellipse becomes a circle.
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const d = ratio === 0 ? 1 : ratio;
  const to = (px: number, py: number): [number, number] => [(px * cos + py * sin) / d, -px * sin + py * cos];
  const from = (px: number, py: number): [number, number] => [px * d * cos - py * sin, px * d * sin + py * cos];
  const [cx0, cy0] = to(x0, y0);
  const [cvx, cvy] = to(ax, ay);
  const [cx1, cy1] = to(x, y);
  if (!arcVia(out, cx0, cy0, cvx, cvy, cx1, cy1, from)) out.push({ k: "L", x, y });
}

/** Evaluate a rational B-spline and return points along it. */
function nurbsPoints(
  points: [number, number][],
  weights: number[],
  knots: number[],
  degree: number,
): [number, number][] {
  const count = points.length;
  const lo = knots[degree] ?? 0;
  const hi = knots[count] ?? 1;
  if (!(hi > lo)) return points.slice(1);
  const basis = (i: number, p: number, t: number): number => {
    const ki = knots[i] ?? 0;
    const ki1 = knots[i + 1] ?? 0;
    if (p === 0) return (t >= ki && t < ki1) || (t === hi && ki < ki1 && ki1 === hi) ? 1 : 0;
    const kip = knots[i + p] ?? 0;
    const kip1 = knots[i + p + 1] ?? 0;
    const left = kip > ki ? ((t - ki) / (kip - ki)) * basis(i, p - 1, t) : 0;
    const right = kip1 > ki1 ? ((kip1 - t) / (kip1 - ki1)) * basis(i + 1, p - 1, t) : 0;
    return left + right;
  };
  const steps = Math.max(16, count * 12);
  const result: [number, number][] = [];
  for (let s = 1; s <= steps; s++) {
    const t = lo + ((hi - lo) * s) / steps;
    let x = 0;
    let y = 0;
    let w = 0;
    for (let i = 0; i < count; i++) {
      const b = basis(i, degree, t) * (weights[i] ?? 1);
      const p = points[i];
      if (!p) continue;
      x += b * p[0];
      y += b * p[1];
      w += b;
    }
    if (w !== 0) result.push([x / w, y / w]);
  }
  return result;
}

export function buildGeometry(sections: Section[], width: number, height: number): GeometryPath[] {
  const paths: GeometryPath[] = [];
  for (const section of sections) {
    const flag = (name: string) => section.cells.get(name)?.v === "1";
    const subPaths: SubPath[] = [];
    let current: Segment[] | undefined;
    let x = 0;
    let y = 0;
    let startX = 0;
    let startY = 0;

    const finish = () => {
      if (current && current.length > 1) {
        const tolerance = 1e-6 * Math.max(1, width, height);
        subPaths.push({
          segments: current,
          closed: Math.abs(x - startX) <= tolerance && Math.abs(y - startY) <= tolerance,
        });
      }
      current = undefined;
    };
    const moveTo = (px: number, py: number) => {
      finish();
      current = [{ k: "M", x: px, y: py }];
      x = startX = px;
      y = startY = py;
    };
    const ensure = (): Segment[] => {
      if (!current) moveTo(x, y);
      return current as Segment[];
    };
    const lineTo = (px: number, py: number) => {
      ensure().push({ k: "L", x: px, y: py });
      x = px;
      y = py;
    };

    for (const row of section.rows) {
      const c = row.cells;
      switch (row.t) {
        case "MoveTo":
          moveTo(n(c, "X"), n(c, "Y"));
          break;
        case "RelMoveTo":
          moveTo(n(c, "X") * width, n(c, "Y") * height);
          break;
        case "LineTo":
          lineTo(n(c, "X"), n(c, "Y"));
          break;
        case "RelLineTo":
          lineTo(n(c, "X") * width, n(c, "Y") * height);
          break;
        case "ArcTo": {
          const ex = n(c, "X");
          const ey = n(c, "Y");
          const bow = n(c, "A");
          const chord = Math.hypot(ex - x, ey - y);
          if (Math.abs(bow) < 1e-9 || chord < 1e-12) {
            lineTo(ex, ey);
            break;
          }
          // The bow is the distance from the chord's midpoint to the arc's
          // midpoint; a positive bow draws the arc counter-clockwise.
          const nx = -(ey - y) / chord;
          const ny = (ex - x) / chord;
          const viaX = (x + ex) / 2 - nx * bow;
          const viaY = (y + ey) / 2 - ny * bow;
          if (!arcVia(ensure(), x, y, viaX, viaY, ex, ey, identity)) ensure().push({ k: "L", x: ex, y: ey });
          x = ex;
          y = ey;
          break;
        }
        case "EllipticalArcTo":
        case "RelEllipticalArcTo": {
          const rel = row.t === "RelEllipticalArcTo";
          const sx = rel ? width : 1;
          const sy = rel ? height : 1;
          const ex = n(c, "X") * sx;
          const ey = n(c, "Y") * sy;
          ellipticalArc(ensure(), x, y, ex, ey, n(c, "A") * sx, n(c, "B") * sy, n(c, "C"), n(c, "D", 1));
          x = ex;
          y = ey;
          break;
        }
        case "Ellipse": {
          const cx = n(c, "X");
          const cy = n(c, "Y");
          const ux = n(c, "A") - cx;
          const uy = n(c, "B") - cy;
          const vx = n(c, "C") - cx;
          const vy = n(c, "D") - cy;
          const map = (px: number, py: number): [number, number] => [cx + ux * px + vx * py, cy + uy * px + vy * py];
          finish();
          const segments: Segment[] = [{ k: "M", x: cx + ux, y: cy + uy }];
          arcSegments(segments, 0, 0, 1, 0, 2 * Math.PI, map);
          subPaths.push({ segments, closed: true });
          break;
        }
        case "RelCubBezTo": {
          const ex = n(c, "X") * width;
          const ey = n(c, "Y") * height;
          ensure().push({
            k: "C",
            x1: n(c, "A") * width,
            y1: n(c, "B") * height,
            x2: n(c, "C") * width,
            y2: n(c, "D") * height,
            x: ex,
            y: ey,
          });
          x = ex;
          y = ey;
          break;
        }
        case "RelQuadBezTo": {
          const ex = n(c, "X") * width;
          const ey = n(c, "Y") * height;
          const qx = n(c, "A") * width;
          const qy = n(c, "B") * height;
          ensure().push({
            k: "C",
            x1: x + (2 / 3) * (qx - x),
            y1: y + (2 / 3) * (qy - y),
            x2: ex + (2 / 3) * (qx - ex),
            y2: ey + (2 / 3) * (qy - ey),
            x: ex,
            y: ey,
          });
          x = ex;
          y = ey;
          break;
        }
        case "PolylineTo": {
          const ex = n(c, "X");
          const ey = n(c, "Y");
          const args = formulaArgs(c.get("A"), "POLYLINE");
          if (args && args.length >= 2) {
            const sx = args[0] === 0 ? width : 1;
            const sy = args[1] === 0 ? height : 1;
            for (let i = 2; i + 1 < args.length; i += 2) lineTo((args[i] ?? 0) * sx, (args[i + 1] ?? 0) * sy);
          }
          lineTo(ex, ey);
          break;
        }
        case "NURBSTo": {
          const ex = n(c, "X");
          const ey = n(c, "Y");
          const args = formulaArgs(c.get("E"), "NURBS");
          if (!args || args.length < 4) {
            lineTo(ex, ey);
            break;
          }
          const [lastKnot = 0, degree = 3, xType = 0, yType = 0] = args;
          const sx = xType === 0 ? width : 1;
          const sy = yType === 0 ? height : 1;
          const points: [number, number][] = [[x, y]];
          const weights = [n(c, "D", 1)];
          const knots = [n(c, "C")];
          for (let i = 4; i + 3 < args.length; i += 4) {
            points.push([(args[i] ?? 0) * sx, (args[i + 1] ?? 0) * sy]);
            knots.push(args[i + 2] ?? 0);
            weights.push(args[i + 3] ?? 1);
          }
          points.push([ex, ey]);
          knots.push(n(c, "A"));
          weights.push(n(c, "B", 1));
          while (knots.length < points.length + degree + 1) knots.push(lastKnot);
          for (const [px, py] of nurbsPoints(points, weights, knots, degree)) lineTo(px, py);
          lineTo(ex, ey);
          break;
        }
        case "SplineStart":
        case "SplineKnot":
          // Approximated with straight lines until spline support lands.
          lineTo(n(c, "X"), n(c, "Y"));
          break;
        default:
          // InfiniteLine (guides) and unknown row types draw nothing.
          break;
      }
    }
    finish();
    paths.push({
      ix: section.ix,
      noFill: flag("NoFill"),
      noLine: flag("NoLine"),
      noShow: flag("NoShow"),
      subPaths,
    });
  }
  return paths;
}

const ROUND_KAPPA = 0.5522847498;

/** Round the corners of a straight-line path, as the Rounding cell asks (radius in the units of the path). */
export function roundCorners(sub: SubPath, radius: number): SubPath {
  if (radius <= 0 || sub.segments.some((s) => s.k === "C")) return sub;
  const pts = sub.segments.map((s) => [s.x, s.y] as [number, number]);
  // Drop repeated points; a closed path repeats its start at the end.
  const clean: [number, number][] = [];
  for (const p of pts) {
    const last = clean[clean.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-9) clean.push(p);
  }
  if (sub.closed && clean.length > 1) {
    const first = clean[0] as [number, number];
    const last = clean[clean.length - 1] as [number, number];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-9) clean.pop();
  }
  const n = clean.length;
  if (n < 3) return sub;
  const at = (i: number) => clean[((i % n) + n) % n] as [number, number];
  const corner = (i: number) => {
    const p = at(i);
    const a = at(i - 1);
    const b = at(i + 1);
    const la = Math.hypot(a[0] - p[0], a[1] - p[1]);
    const lb = Math.hypot(b[0] - p[0], b[1] - p[1]);
    const cut = Math.min(radius, la / 2, lb / 2);
    const ua: [number, number] = [(a[0] - p[0]) / la, (a[1] - p[1]) / la];
    const ub: [number, number] = [(b[0] - p[0]) / lb, (b[1] - p[1]) / lb];
    // Straight continuations need no rounding.
    if (Math.abs(ua[0] * ub[1] - ua[1] * ub[0]) < 1e-6) return undefined;
    const start: [number, number] = [p[0] + ua[0] * cut, p[1] + ua[1] * cut];
    const end: [number, number] = [p[0] + ub[0] * cut, p[1] + ub[1] * cut];
    const k = cut * (1 - ROUND_KAPPA);
    return {
      start,
      seg: {
        k: "C" as const,
        x1: start[0] - ua[0] * (cut - k),
        y1: start[1] - ua[1] * (cut - k),
        x2: end[0] - ub[0] * (cut - k),
        y2: end[1] - ub[1] * (cut - k),
        x: end[0],
        y: end[1],
      },
    };
  };
  const segments: Segment[] = [];
  if (sub.closed) {
    for (let i = 0; i < n; i++) {
      const c = corner(i);
      const p = at(i);
      const start = c ? c.start : p;
      segments.push({ k: i === 0 ? "M" : "L", x: start[0], y: start[1] });
      if (c) segments.push(c.seg);
    }
    const first = segments[0];
    if (first) segments.push({ k: "L", x: first.x, y: first.y });
  } else {
    const first = at(0);
    segments.push({ k: "M", x: first[0], y: first[1] });
    for (let i = 1; i < n - 1; i++) {
      const c = corner(i);
      const p = at(i);
      const start = c ? c.start : p;
      segments.push({ k: "L", x: start[0], y: start[1] });
      if (c) segments.push(c.seg);
    }
    const last = at(n - 1);
    segments.push({ k: "L", x: last[0], y: last[1] });
  }
  return { segments, closed: sub.closed };
}

