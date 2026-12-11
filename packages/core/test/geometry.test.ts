import { describe, expect, it } from "vitest";
import { buildGeometry, parseColor, type Cell, type Row, type Section } from "../src/index.js";

function row(t: string, values: Record<string, string>, ix: number): Row {
  const cells = new Map<string, Cell>();
  for (const [k, v] of Object.entries(values)) cells.set(k, { v });
  return { t, ix, del: false, cells };
}

function section(rows: Row[], flags: Record<string, string> = {}): Section {
  const cells = new Map<string, Cell>();
  for (const [k, v] of Object.entries(flags)) cells.set(k, { v });
  return { n: "Geometry", ix: 0, del: false, cells, rows };
}

/** Point on a cubic Bézier at t. */
function bezier(p0: number[], s: { x1: number; y1: number; x2: number; y2: number; x: number; y: number }, t: number) {
  const u = 1 - t;
  const [x0 = 0, y0 = 0] = p0;
  return [
    u * u * u * x0 + 3 * u * u * t * s.x1 + 3 * u * t * t * s.x2 + t * t * t * s.x,
    u * u * u * y0 + 3 * u * u * t * s.y1 + 3 * u * t * t * s.y2 + t * t * t * s.y,
  ];
}

describe("buildGeometry", () => {
  it("scales relative rows by width and height and detects closed paths", () => {
    const [path] = buildGeometry(
      [
        section([
          row("RelMoveTo", { X: "0", Y: "0" }, 1),
          row("RelLineTo", { X: "1", Y: "0" }, 2),
          row("RelLineTo", { X: "1", Y: "1" }, 3),
          row("RelLineTo", { X: "0", Y: "1" }, 4),
          row("RelLineTo", { X: "0", Y: "0" }, 5),
        ]),
      ],
      4,
      2,
    );
    expect(path?.subPaths).toHaveLength(1);
    expect(path?.subPaths[0]?.closed).toBe(true);
    expect(path?.subPaths[0]?.segments[2]).toEqual({ k: "L", x: 4, y: 2 });
  });

  it("leaves an open polyline open, so it is never filled", () => {
    const [path] = buildGeometry(
      [section([row("MoveTo", { X: "0", Y: "0" }, 1), row("LineTo", { X: "1", Y: "0" }, 2), row("LineTo", { X: "1", Y: "1" }, 3)])],
      1,
      1,
    );
    expect(path?.subPaths[0]?.closed).toBe(false);
  });

  it("reads the section flags", () => {
    const [path] = buildGeometry([section([], { NoFill: "1", NoLine: "0", NoShow: "1" })], 1, 1);
    expect(path).toMatchObject({ noFill: true, noLine: false, noShow: true });
  });

  it("draws ArcTo through the point the bow describes", () => {
    // Chord from (0,0) to (2,0) with bow 1: a half circle of radius 1 around (1,0).
    // A positive bow is counter-clockwise, so the arc dips below the chord.
    const [path] = buildGeometry(
      [section([row("MoveTo", { X: "0", Y: "0" }, 1), row("ArcTo", { X: "2", Y: "0", A: "1" }, 2)])],
      2,
      2,
    );
    const segments = path?.subPaths[0]?.segments ?? [];
    const last = segments[segments.length - 1];
    expect(last?.x).toBeCloseTo(2);
    expect(last?.y).toBeCloseTo(0);
    let previous = [0, 0];
    for (const s of segments.slice(1)) {
      if (s.k !== "C") throw new Error("expected curves");
      const [mx = 0, my = 0] = bezier(previous, s, 0.5);
      expect(Math.hypot(mx - 1, my)).toBeCloseTo(1, 2);
      expect(my).toBeLessThan(0);
      previous = [s.x, s.y];
    }
  });

  it("draws a full Ellipse as a closed path on the ellipse", () => {
    const [path] = buildGeometry(
      [section([row("Ellipse", { X: "2", Y: "1", A: "4", B: "1", C: "2", D: "2" }, 1)])],
      4,
      2,
    );
    const sub = path?.subPaths[0];
    expect(sub?.closed).toBe(true);
    for (const s of sub?.segments ?? []) {
      // (x-2)^2/4 + (y-1)^2 = 1
      expect(((s.x - 2) / 2) ** 2 + (s.y - 1) ** 2).toBeCloseTo(1, 6);
    }
  });

  it("draws EllipticalArcTo through its control point", () => {
    // Quarter of the circle x^2 + y^2 = 1 from (1,0) to (0,1) via (cos45, sin45).
    const h = String(Math.SQRT1_2);
    const [path] = buildGeometry(
      [section([row("MoveTo", { X: "1", Y: "0" }, 1), row("EllipticalArcTo", { X: "0", Y: "1", A: h, B: h, C: "0", D: "1" }, 2)])],
      1,
      1,
    );
    const segments = path?.subPaths[0]?.segments ?? [];
    expect(segments).toHaveLength(2);
    const s = segments[1];
    if (s?.k !== "C") throw new Error("expected a curve");
    const [mx = 0, my = 0] = bezier([1, 0], s, 0.5);
    expect(mx).toBeCloseTo(Math.SQRT1_2, 3);
    expect(my).toBeCloseTo(Math.SQRT1_2, 3);
  });

  it("expands PolylineTo formulas", () => {
    const cells = new Map<string, Cell>([
      ["X", { v: "3" }],
      ["Y", { v: "0" }],
      ["A", { v: "POLYLINE(0, 0, 0.5,1, 1,0.5)" }],
    ]);
    const [path] = buildGeometry(
      [section([row("MoveTo", { X: "0", Y: "0" }, 1), { t: "PolylineTo", ix: 2, del: false, cells }])],
      2,
      4,
    );
    expect(path?.subPaths[0]?.segments).toEqual([
      { k: "M", x: 0, y: 0 },
      { k: "L", x: 1, y: 4 },
      { k: "L", x: 2, y: 2 },
      { k: "L", x: 3, y: 0 },
    ]);
  });
});

describe("parseColor", () => {
  const doc = { colors: new Map([[24, "#7f7f7f"]]) };
  it("understands the forms Visio writes", () => {
    expect(parseColor(doc, "#FF0000")).toBe("#ff0000");
    expect(parseColor(doc, "0")).toBe("#000000");
    expect(parseColor(doc, "1")).toBe("#ffffff");
    expect(parseColor(doc, "24")).toBe("#7f7f7f");
    expect(parseColor(doc, "RGB(255, 255, 0)")).toBe("#ffff00");
  });
  it("returns undefined for theme-driven values", () => {
    expect(parseColor(doc, "Themed")).toBeUndefined();
    expect(parseColor(doc, undefined)).toBeUndefined();
  });
});
