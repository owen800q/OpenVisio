/**
 * Built-in shape geometry. Each geometry returns its outline for a box of
 * `w` by `h` pixels, with the origin at the top-left corner and y down.
 */
import { roundCorners, type Segment, type SubPath } from "../geometry.js";
import type { DiagramNode } from "./model.js";

const K = 0.5522847498; // circle approximation constant for cubic Béziers

function poly(points: [number, number][], closed = true): SubPath {
  const segments: Segment[] = points.map(([x, y], i) => ({ k: i === 0 ? "M" : "L", x, y }));
  const first = points[0];
  if (closed && first) segments.push({ k: "L", x: first[0], y: first[1] });
  return { segments, closed };
}

function roundedRect(w: number, h: number, radius: number): SubPath {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  if (r === 0) return poly([[0, 0], [w, 0], [w, h], [0, h]]);
  const c = r * (1 - K);
  return {
    closed: true,
    segments: [
      { k: "M", x: r, y: 0 },
      { k: "L", x: w - r, y: 0 },
      { k: "C", x1: w - c, y1: 0, x2: w, y2: c, x: w, y: r },
      { k: "L", x: w, y: h - r },
      { k: "C", x1: w, y1: h - c, x2: w - c, y2: h, x: w - r, y: h },
      { k: "L", x: r, y: h },
      { k: "C", x1: c, y1: h, x2: 0, y2: h - c, x: 0, y: h - r },
      { k: "L", x: 0, y: r },
      { k: "C", x1: 0, y1: c, x2: c, y2: 0, x: r, y: 0 },
    ],
  };
}

function ellipse(cx: number, cy: number, rx: number, ry: number): SubPath {
  const kx = rx * K;
  const ky = ry * K;
  return {
    closed: true,
    segments: [
      { k: "M", x: cx + rx, y: cy },
      { k: "C", x1: cx + rx, y1: cy + ky, x2: cx + kx, y2: cy + ry, x: cx, y: cy + ry },
      { k: "C", x1: cx - kx, y1: cy + ry, x2: cx - rx, y2: cy + ky, x: cx - rx, y: cy },
      { k: "C", x1: cx - rx, y1: cy - ky, x2: cx - kx, y2: cy - ry, x: cx, y: cy - ry },
      { k: "C", x1: cx + kx, y1: cy - ry, x2: cx + rx, y2: cy - ky, x: cx + rx, y: cy },
    ],
  };
}

type GeometryFn = (w: number, h: number) => SubPath[];

export const GEOMETRIES: Record<string, GeometryFn> = {
  rect: (w, h) => [roundedRect(w, h, 0)],
  rounded: (w, h) => [roundedRect(w, h, Math.min(w, h) * 0.18)],
  terminator: (w, h) => [roundedRect(w, h, Math.min(w, h) / 2)],
  ellipse: (w, h) => [ellipse(w / 2, h / 2, w / 2, h / 2)],
  diamond: (w, h) => [poly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]])],
  triangle: (w, h) => [poly([[w / 2, 0], [w, h], [0, h]])],
  hexagon: (w, h) => {
    const d = Math.min(w * 0.25, h * 0.5);
    return [poly([[d, 0], [w - d, 0], [w, h / 2], [w - d, h], [d, h], [0, h / 2]])];
  },
  parallelogram: (w, h) => {
    const d = Math.min(w * 0.2, h * 0.6);
    return [poly([[d, 0], [w, 0], [w - d, h], [0, h]])];
  },
  document: (w, h) => {
    const wave = h * 0.16;
    return [
      {
        closed: true,
        segments: [
          { k: "M", x: 0, y: 0 },
          { k: "L", x: w, y: 0 },
          { k: "L", x: w, y: h - wave },
          { k: "C", x1: w * 0.75, y1: h - wave * 2.4, x2: w * 0.6, y2: h - wave * 0.2, x: w * 0.5, y: h - wave * 0.6 },
          { k: "C", x1: w * 0.35, y1: h + wave * 0.2, x2: w * 0.2, y2: h + wave * 0.6, x: 0, y: h - wave },
          { k: "L", x: 0, y: 0 },
        ],
      },
    ];
  },
  subprocess: (w, h) => {
    const d = Math.min(w * 0.1, 14);
    return [roundedRect(w, h, 0), poly([[d, 0], [d, h]], false), poly([[w - d, 0], [w - d, h]], false)];
  },
  cylinder: (w, h) => {
    const ry = Math.min(h * 0.14, w * 0.25);
    const ky = ry * K;
    const kx = (w / 2) * K;
    return [
      {
        closed: true,
        segments: [
          { k: "M", x: 0, y: ry },
          { k: "C", x1: 0, y1: ry - ky, x2: w / 2 - kx, y2: 0, x: w / 2, y: 0 },
          { k: "C", x1: w / 2 + kx, y1: 0, x2: w, y2: ry - ky, x: w, y: ry },
          { k: "L", x: w, y: h - ry },
          { k: "C", x1: w, y1: h - ry + ky, x2: w / 2 + kx, y2: h, x: w / 2, y: h },
          { k: "C", x1: w / 2 - kx, y1: h, x2: 0, y2: h - ry + ky, x: 0, y: h - ry },
          { k: "L", x: 0, y: ry },
        ],
      },
      {
        closed: false,
        segments: [
          { k: "M", x: 0, y: ry },
          { k: "C", x1: 0, y1: ry + ky, x2: w / 2 - kx, y2: ry * 2, x: w / 2, y: ry * 2 },
          { k: "C", x1: w / 2 + kx, y1: ry * 2, x2: w, y2: ry + ky, x: w, y: ry },
        ],
      },
    ];
  },
  // Text boxes and pictures have a plain rectangular outline for hit-testing and glue.
  text: (w, h) => [roundedRect(w, h, 0)],
  image: (w, h) => [roundedRect(w, h, 0)],
};

function scalePath(path: SubPath[], w: number, h: number): SubPath[] {
  return path.map((sub) => ({
    closed: sub.closed,
    segments: sub.segments.map((s): Segment =>
      s.k === "C"
        ? { k: "C", x1: s.x1 * w, y1: s.y1 * h, x2: s.x2 * w, y2: s.y2 * h, x: s.x * w, y: s.y * h }
        : { k: s.k, x: s.x * w, y: s.y * h },
    ),
  }));
}

/** Outline of a node in its own box coordinates (pixels, origin top-left). */
export function nodeOutline(
  node: Pick<DiagramNode, "type" | "w" | "h" | "path"> & { style?: { rounding?: number | undefined } },
  rounded = true,
): SubPath[] {
  let outline: SubPath[];
  if (node.type === "custom" && node.path) outline = scalePath(node.path, node.w, node.h);
  else {
    const geometry = GEOMETRIES[node.type] ?? GEOMETRIES["rect"];
    outline = geometry ? geometry(node.w, node.h) : [];
  }
  // Rounded corners, as Visio's Rounding cell draws them; straight outlines only.
  const r = node.style?.rounding ?? 0;
  return rounded && r > 0 ? outline.map((sub) => roundCorners(sub, r)) : outline;
}

/** SVG path data for sub-paths. */
export function pathData(subPaths: SubPath[]): string {
  const r = (v: number) => String(Math.round(v * 100) / 100);
  const parts: string[] = [];
  for (const sub of subPaths) {
    for (const s of sub.segments) {
      parts.push(
        s.k === "C" ? `C${r(s.x1)} ${r(s.y1)} ${r(s.x2)} ${r(s.y2)} ${r(s.x)} ${r(s.y)}` : `${s.k}${r(s.x)} ${r(s.y)}`,
      );
    }
    if (sub.closed) parts.push("Z");
  }
  return parts.join("");
}

/** Approximate sub-paths with straight segments. */
export function flatten(subPaths: SubPath[], steps = 10): [number, number][][] {
  return subPaths.map((sub) => {
    const points: [number, number][] = [];
    let px = 0;
    let py = 0;
    for (const s of sub.segments) {
      if (s.k === "C") {
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          const u = 1 - t;
          points.push([
            u * u * u * px + 3 * u * u * t * s.x1 + 3 * u * t * t * s.x2 + t * t * t * s.x,
            u * u * u * py + 3 * u * u * t * s.y1 + 3 * u * t * t * s.y2 + t * t * t * s.y,
          ]);
        }
      } else {
        points.push([s.x, s.y]);
      }
      px = s.x;
      py = s.y;
    }
    return points;
  });
}
