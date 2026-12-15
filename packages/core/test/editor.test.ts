import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_EDGE,
  DEFAULT_STYLE,
  borderPoint,
  createDiagram,
  duplicateItems,
  edgeLabel,
  followWaypoints,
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

describe("importVsdx keeps Visio's layout", () => {
  const cells = (values: Record<string, number | string>) =>
    Object.entries(values)
      .map(([n, v]) => `<Cell N='${n}' V='${v}'/>`)
      .join("");
  const geometry = (points: [number, number][]) =>
    `<Section N='Geometry' IX='0'>${points
      .map(([x, y], i) => `<Row T='${i === 0 ? "MoveTo" : "LineTo"}' IX='${i + 1}'>${cells({ X: x, Y: y })}</Row>`)
      .join("")}</Section>`;
  const square = geometry([[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]);
  const box = (id: number, pinX: number, pinY: number) =>
    `<Shape ID='${id}' NameU='Box.${id}' Type='Shape'>${cells({ PinX: pinX, PinY: pinY, Width: 1, Height: 1 })}${square}</Shape>`;
  // Page height is A4 landscape: 794 px, so a page inch y maps to (794 / 96 - y) * 96 px.
  const shapes =
    // An icon group with no outline of its own and its caption under it.
    `<Shape ID='1' NameU='Icon' Type='Group'>${cells({ PinX: 2, PinY: 5, Width: 1, Height: 1, TxtPinX: 0.5, TxtPinY: -0.25, TxtWidth: 1.5, TxtHeight: 0.3 })}` +
    `<Text>Server A</Text><Shapes>${box(2, 0.5, 0.5)}</Shapes></Shape>` +
    box(3, 6, 3) +
    // A straight diagonal connector with an 8 pt label above its middle.
    `<Shape ID='4' NameU='Dynamic connector' Type='Shape'>${cells({
      PinX: 4,
      PinY: 4,
      Width: 3,
      Height: 2,
      BeginX: 2.5,
      BeginY: 5,
      EndX: 5.5,
      EndY: 3,
      ObjType: 2,
      ShapeRouteStyle: 16,
      TxtPinX: 1.5,
      TxtPinY: 1.25,
      TxtWidth: 0.5,
      TxtHeight: 0.2,
    })}<Section N='Character'><Row IX='0'>${cells({ Size: 8 / 72 })}</Row></Section>${geometry([[0, 2], [3, 0]])}<Text>443</Text></Shape>` +
    // A free connector with two saved bends.
    `<Shape ID='5' NameU='Dynamic connector.5' Type='Shape'>${cells({ PinX: 9, PinY: 2, Width: 2, Height: 2, BeginX: 8, BeginY: 1, EndX: 10, EndY: 3, ObjType: 2 })}` +
    `${geometry([[0, 0], [1, 0], [1, 2], [2, 2]])}</Shape>`;
  const connects = `<Connects><Connect FromSheet='4' FromCell='BeginX' ToSheet='1'/><Connect FromSheet='4' FromCell='EndX' ToSheet='3'/></Connects>`;

  function visioFile(): Uint8Array {
    const files = unzipSync(writeVsdx(createDiagram()));
    const page = strFromU8(files["visio/pages/page1.xml"]!);
    files["visio/pages/page1.xml"] = strToU8(page.replace(/(<PageContents[^>]*>)[\s\S]*(<\/PageContents>)/, `$1<Shapes>${shapes}</Shapes>${connects}$2`));
    return zipSync(files);
  }
  const px = (inches: number) => inches * 96;
  const pageY = (inches: number) => 794 - inches * 96;

  it("puts a caption where Visio's text block is and keeps glue on the icon", () => {
    const page = importVsdx(openVsdx(visioFile())).pages[0]!;
    const icon = page.nodes.find((n) => n.name === "Box" && Math.abs(n.x - px(1.5)) < 0.5)!;
    expect(icon.text).toBe("");
    const caption = page.nodes.find((n) => n.text === "Server A")!;
    expect(caption.type).toBe("text");
    expect(caption.x + caption.w / 2).toBeCloseTo(px(2), 1);
    expect(caption.y + caption.h / 2).toBeCloseTo(pageY(4.25), 1);
    expect(caption.w).toBeCloseTo(px(1.5), 1);
    const diagonal = page.edges.find((e) => e.text === "443")!;
    expect(diagonal.from).toMatchObject({ node: icon.id });
  });

  it("keeps a saved straight connector straight and its label's size and place", () => {
    const page = importVsdx(openVsdx(visioFile())).pages[0]!;
    const edge = page.edges.find((e) => e.text === "443")!;
    expect(edge.routing).toBe("straight");
    expect(edge.waypoints).toBeUndefined();
    expect(edge.fontSize).toBeCloseTo((8 / 72) * 96, 1);
    const route = routeEdge(edge, new Map(page.nodes.map((n) => [n.id, n])))!;
    // Both ends stay where Visio glued them.
    expect(route).toHaveLength(2);
    expect(route[0]![0]).toBeCloseTo(px(2.5), 1);
    expect(route[0]![1]).toBeCloseTo(pageY(5), 1);
    expect(route[1]![0]).toBeCloseTo(px(5.5), 1);
    expect(route[1]![1]).toBeCloseTo(pageY(3), 1);
    const label = edgeLabel(edge, route);
    expect(label.x).toBeCloseTo(px(4), 0);
    expect(label.y).toBeCloseTo(pageY(4.25), 0);
  });

  it("keeps saved bends, also through a save and a new import", () => {
    const diagram = importVsdx(openVsdx(visioFile()));
    for (const page of [diagram.pages[0]!, importVsdx(openVsdx(writeVsdx(diagram))).pages[0]!]) {
      const bent = page.edges.find((e) => e.text === "")!;
      expect(bent.routing).toBe("orthogonal");
      expect(bent.waypoints).toEqual([
        { x: px(9), y: pageY(1) },
        { x: px(9), y: pageY(3) },
      ]);
      expect(routeEdge(bent, new Map())).toEqual([
        [px(8), pageY(1)],
        [px(9), pageY(1)],
        [px(9), pageY(3)],
        [px(10), pageY(3)],
      ]);
      const labelled = page.edges.find((e) => e.text === "443")!;
      expect(labelled.fontSize).toBeCloseTo((8 / 72) * 96, 1);
      expect(labelled.labelOffset).toBeDefined();
      expect(labelled.from).toMatchObject({ at: { x: 1, y: 0.5 } });
    }
  });

  it("moves bend points with their connector, and drops them when the ends move apart", () => {
    const page = sample().pages[0]!;
    page.edges[0] = { ...page.edges[0]!, waypoints: [{ x: 300, y: 130 }, { x: 300, y: 330 }] };
    const moveBoth = { ...page, nodes: page.nodes.map((n) => ({ ...n, x: n.x + 10, y: n.y + 5 })) };
    expect(followWaypoints(page, moveBoth).edges[0]!.waypoints).toEqual([{ x: 310, y: 135 }, { x: 310, y: 335 }]);
    const moveOne = { ...page, nodes: page.nodes.map((n) => (n.id === "a" ? { ...n, x: n.x + 10 } : n)) };
    expect(followWaypoints(page, moveOne).edges[0]!.waypoints).toBeUndefined();
    expect(followWaypoints(page, page)).toBe(page);
  });
});
