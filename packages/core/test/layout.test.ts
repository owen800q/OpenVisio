import { describe, expect, it } from "vitest";
import { closestInOrder, freeSpot, layeredLayout, type LayoutItem } from "../src/index.js";

const item = (id: string, x = 0, y = 0, w = 144, h = 72): LayoutItem => ({ id, x, y, w, h });
const options = { direction: "down" as const, gap: 48, rankGap: 72, grid: 24 };

function boxes(items: LayoutItem[], at: Map<string, [number, number]>) {
  return items.map((i) => ({ id: i.id, x0: at.get(i.id)![0], y0: at.get(i.id)![1], x1: at.get(i.id)![0] + i.w, y1: at.get(i.id)![1] + i.h }));
}

function noOverlaps(items: LayoutItem[], at: Map<string, [number, number]>) {
  const b = boxes(items, at);
  for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++) {
    const p = b[i]!;
    const q = b[j]!;
    expect(p.x1 <= q.x0 || q.x1 <= p.x0 || p.y1 <= q.y0 || q.y1 <= p.y0, `${p.id} and ${q.id} overlap`).toBe(true);
  }
}

describe("closestInOrder", () => {
  it("keeps the order and the spacing, as close as possible to what is wanted", () => {
    expect(closestInOrder([0, 0, 0], [0, 10, 10])).toEqual([-10, 0, 10]);
    expect(closestInOrder([0, 100, 200], [0, 10, 10])).toEqual([0, 100, 200]);
    expect(closestInOrder([50, 0], [0, 20])).toEqual([15, 35]);
  });
});

describe("layeredLayout", () => {
  it("survives cycles and leaves nothing overlapping", () => {
    const items = [item("a", 0, 0), item("b", 300, 0), item("c", 0, 300)];
    const at = layeredLayout(items, [["a", "b"], ["b", "c"], ["c", "a"]], options);
    expect(at.size).toBe(3);
    noOverlaps(items, at);
    expect(new Set(items.map((i) => at.get(i.id)![1])).size).toBe(3);
  });

  it("untangles crossing links", () => {
    const items = [item("a1", 0, 0), item("a2", 200, 0), item("b1", 0, 200), item("b2", 200, 200)];
    const at = layeredLayout(items, [["a1", "b2"], ["a2", "b1"]], options);
    const x = (id: string) => at.get(id)![0];
    expect((x("a1") - x("a2")) * (x("b2") - x("b1"))).toBeGreaterThan(0);
  });

  it("centres a parent over its children and keeps the origin", () => {
    const items = [item("root", 96, 96), item("l"), item("m"), item("r")];
    const at = layeredLayout(items, [["root", "l"], ["root", "m"], ["root", "r"]], { ...options, origin: [96, 96] });
    const centre = (id: string) => at.get(id)![0] + 72;
    expect(centre("root")).toBe(centre("m"));
    expect(Math.min(...[...at.values()].map((p) => p[0]))).toBe(96);
    expect(Math.min(...[...at.values()].map((p) => p[1]))).toBe(96);
    noOverlaps(items, at);
  });

  it("sets shapes without links out in rows after the flow", () => {
    const items = [item("a"), item("b"), item("x", 0, 0, 64, 64), item("y", 0, 0, 64, 64)];
    const at = layeredLayout(items, [["a", "b"]], options);
    expect(at.get("x")![1]).toBeGreaterThan(at.get("b")![1] + 72);
    expect(at.get("x")![1]).toBe(at.get("y")![1]);
    noOverlaps(items, at);
  });
});

describe("freeSpot", () => {
  const anchor = { x0: 96, y0: 96, x1: 240, y1: 168 };
  it("goes straight out from the anchor when there is room", () => {
    expect(freeSpot({ w: 144, h: 72 }, anchor, "below", [anchor], { gap: 48, grid: 24 })).toEqual([96, 216]);
    expect(freeSpot({ w: 144, h: 72 }, anchor, "right", [anchor], { gap: 48, grid: 24 })).toEqual([288, 96]);
  });

  it("goes beside what is already there rather than further out", () => {
    const taken = { x0: 96, y0: 216, x1: 240, y1: 288 };
    expect(freeSpot({ w: 144, h: 72 }, anchor, "below", [anchor, taken], { gap: 48, grid: 24 })).toEqual([288, 216]);
  });
});
