import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_EDGE,
  DEFAULT_STYLE,
  borderPoint,
  createDiagram,
  duplicateItems,
  importVsdx,
  openVsdx,
  removeItems,
  renderPage,
  routeEdge,
  writeVsdx,
  type Diagram,
  type DiagramNode,
} from "../src/index.js";

const fixtures = fileURLToPath(new URL("../../../fixtures/vsdx/", import.meta.url));

function node(id: string, type: string, x: number, y: number, extra: Partial<DiagramNode> = {}): DiagramNode {
  return { id, type, name: type, x, y, w: 120, h: 60, angle: 0, text: id, style: { ...DEFAULT_STYLE }, ...extra };
}

// 1x1 transparent PNG
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

function sample(): Diagram {
  const diagram = createDiagram();
  const page = diagram.pages[0]!;
  page.nodes.push(
    node("a", "rounded", 100, 100, { style: { ...DEFAULT_STYLE, fill: "#dbe9f7", stroke: "#177dcc", bold: true, align: "left", verticalAlign: "top" } }),
    node("b", "diamond", 400, 300, { angle: 30, text: "Yes & <no>?" }),
    node("c", "image", 600, 100, { w: 64, h: 64, text: "Router", image: { dataUrl: PNG }, style: { ...DEFAULT_STYLE, fill: "none", stroke: "none" } }),
    node("d", "text", 100, 400, { text: "Line 1\nLine 2", style: { ...DEFAULT_STYLE, fill: "none", stroke: "none", verticalAlign: "bottom" } }),
  );
  page.edges.push(
    { ...DEFAULT_EDGE, id: "e1", from: { node: "a" }, to: { node: "b" }, text: "next" },
    { ...DEFAULT_EDGE, id: "e2", from: { node: "b" }, to: { x: 700, y: 500 }, routing: "straight", dash: "dashed", startArrow: true },
  );
  return diagram;
}

describe("routing", () => {
  it("attaches connectors to the outline", () => {
    const a = node("a", "rect", 0, 0);
    expect(borderPoint(a, [1000, 30])).toEqual([120, 30]);
    const round = node("r", "ellipse", 0, 0, { w: 100, h: 100 });
    const [x, y] = borderPoint(round, [1000, 1050]);
    expect(Math.hypot(x - 50, y - 50)).toBeCloseTo(50, 0);
  });

  it("routes orthogonal connectors with right angles", () => {
    const a = node("a", "rect", 0, 0);
    const b = node("b", "rect", 400, 200);
    const route = routeEdge({ ...DEFAULT_EDGE, id: "e", from: { node: "a" }, to: { node: "b" } }, new Map([["a", a], ["b", b]]))!;
    expect(route[0]).toEqual([120, 30]);
    expect(route[route.length - 1]).toEqual([400, 230]);
    for (let i = 0; i + 1 < route.length; i++) {
      const [p, q] = [route[i]!, route[i + 1]!];
      expect(p[0] === q[0] || p[1] === q[1]).toBe(true);
    }
  });

  it("drops connectors whose node is gone", () => {
    expect(routeEdge({ ...DEFAULT_EDGE, id: "e", from: { node: "x" }, to: { x: 1, y: 1 } }, new Map())).toBeUndefined();
  });
});

describe("model", () => {
  it("removes glued connectors with their node", () => {
    const page = removeItems(sample().pages[0]!, new Set(["a"]));
    expect(page.nodes.map((n) => n.id)).toEqual(["b", "c", "d"]);
    expect(page.edges.map((e) => e.id)).toEqual(["e2"]);
  });

  it("duplicates nodes with the connectors between them", () => {
    const copy = duplicateItems(sample().pages[0]!, new Set(["a", "b"]));
    expect(copy.nodes).toHaveLength(2);
    expect(copy.edges).toHaveLength(1);
    expect(copy.nodes[0]!.x).toBe(124);
  });
});

describe("writeVsdx", () => {
  const bytes = writeVsdx(sample(), { title: "Sample" });
  const doc = openVsdx(bytes);

  it("produces a package the viewer can open and draw", () => {
    expect(doc.pages).toHaveLength(1);
    const page = doc.pages[0]!;
    expect(page.width).toBeCloseTo(1123 / 96, 5);
    expect(page.shapes).toHaveLength(6);
    expect(page.connects).toHaveLength(3);
    const { svg } = renderPage(doc, page);
    expect(svg).toContain("Yes &amp; &lt;no&gt;?");
    expect(svg).toContain("#dbe9f7");
    expect(svg).toContain("data:image/png;base64");
    expect(svg).toContain("ov-arrow");
  });

  it("comes back unchanged through the importer", () => {
    const original = sample().pages[0]!;
    const page = importVsdx(doc).pages[0]!;
    expect(page.nodes).toHaveLength(original.nodes.length);
    page.nodes.forEach((n, i) => {
      const o = original.nodes[i]!;
      expect({ ...n, id: o.id }).toEqual(o);
    });
    const ids = new Map(page.nodes.map((n, i) => [n.id, original.nodes[i]!.id]));
    expect(page.edges).toHaveLength(2);
    page.edges.forEach((e, i) => {
      const o = original.edges[i]!;
      const end = (v: typeof e.from) => ("node" in v ? { node: ids.get(v.node) } : v);
      if ("node" in o.to) expect(end(e.to)).toEqual(o.to);
      expect({ ...e, id: o.id, from: end(e.from), to: "node" in o.to ? o.to : e.to }).toEqual({ ...o, to: "node" in o.to ? o.to : e.to });
    });
    const free = page.edges[1]!.to as { x: number; y: number };
    expect(free.x).toBeCloseTo(700, 1);
    expect(free.y).toBeCloseTo(500, 1);
  });

  it("does not put the fixture author's name in new files", () => {
    const text = new TextDecoder("latin1").decode(bytes);
    expect(text).not.toMatch(/Dave|Howard/i);
  });

  it("uses the rasterize hook for pictures Visio cannot show", () => {
    const diagram = createDiagram();
    const svgUrl = "data:image/svg+xml," + encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg'/>");
    diagram.pages[0]!.nodes.push(node("s", "image", 0, 0, { image: { dataUrl: svgUrl } }));
    const plain = openVsdx(writeVsdx(diagram));
    expect(plain.pages[0]!.shapes[0]!.type).toBe("Shape");
    const raster = openVsdx(writeVsdx(diagram, { rasterize: () => ({ bytes: new Uint8Array([1, 2, 3]), extension: "png" }) }));
    expect(raster.pages[0]!.shapes[0]!.type).toBe("Foreign");
    expect(importVsdx(raster).pages[0]!.nodes[0]!.image?.dataUrl).toBe(svgUrl);
  });
});

describe("importVsdx on Visio files", () => {
  for (const name of readdirSync(fixtures).filter((f) => f.endsWith(".vsdx"))) {
    it(`imports ${name} and saves it again`, () => {
      const diagram = importVsdx(openVsdx(new Uint8Array(readFileSync(fixtures + name))));
      expect(diagram.pages.length).toBeGreaterThan(0);
      const count = diagram.pages.reduce((n, p) => n + p.nodes.length + p.edges.length, 0);
      expect(count).toBeGreaterThan(0);
      for (const page of diagram.pages) {
        for (const n of page.nodes) {
          for (const v of [n.x, n.y, n.w, n.h, n.angle]) expect(Number.isFinite(v)).toBe(true);
        }
      }
      const again = openVsdx(writeVsdx(diagram));
      expect(again.pages).toHaveLength(diagram.pages.length);
      expect(renderPage(again, again.pages[0]!).svg).toContain("<svg");
    });
  }

  it("turns glued Visio connectors into edges between nodes", () => {
    const diagram = importVsdx(openVsdx(new Uint8Array(readFileSync(fixtures + "test4_connectors.vsdx"))));
    const edges = diagram.pages.flatMap((p) => p.edges);
    expect(edges.length).toBeGreaterThan(0);
    expect(edges.some((e) => "node" in e.from && "node" in e.to)).toBe(true);
  });
});
