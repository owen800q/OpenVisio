import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createDiagram, DEFAULT_STYLE, type Diagram, type DiagramNode } from "@openvisio/core";
import { encodeDiagram, readDiagram, readName, writeDiagram } from "../src/sync/ydiagram.js";

function node(id: string, x: number): DiagramNode {
  return { id, type: "rectangle", name: "Process", x, y: 10, w: 100, h: 60, angle: 0, text: id, style: { ...DEFAULT_STYLE } };
}

function sample(): Diagram {
  const d = createDiagram();
  const page = d.pages[0]!;
  return {
    pages: [
      {
        ...page,
        nodes: [node("a", 0), node("b", 200)],
        edges: [{ id: "e1", from: { node: "a" }, to: { node: "b" }, routing: "orthogonal", text: "", stroke: "#000", strokeWidth: 2, dash: "solid", startArrow: false, endArrow: true }],
        comments: [{ id: "c1", n: 1, kind: "note", text: "hi", x: 1, y: 2, resolved: false, created: 5 }],
      },
    ],
  };
}

/** Two documents that start from the same drawing, like two browsers after joining. */
function pair(diagram: Diagram) {
  const a = new Y.Doc();
  const b = new Y.Doc();
  Y.applyUpdate(a, encodeDiagram(diagram, "Plan.vsdx"));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  return { a, b, sync: () => { Y.applyUpdate(a, Y.encodeStateAsUpdate(b)); Y.applyUpdate(b, Y.encodeStateAsUpdate(a)); } };
}

function edit(doc: Y.Doc, change: (d: Diagram) => Diagram): void {
  const base = readDiagram(doc);
  writeDiagram(doc, base, change(base));
}

const onPage = (d: Diagram, f: (nodes: DiagramNode[]) => DiagramNode[]): Diagram => ({ pages: [{ ...d.pages[0]!, nodes: f(d.pages[0]!.nodes) }] });

describe("shared drawing document", () => {
  it("keeps a drawing exactly", () => {
    const d = sample();
    const doc = new Y.Doc();
    Y.applyUpdate(doc, encodeDiagram(d, "Plan.vsdx"));
    expect(readDiagram(doc)).toEqual(d);
    expect(readName(doc)).toBe("Plan.vsdx");
  });

  it("keeps both people's changes to different fields of one shape", () => {
    const { a, b, sync } = pair(sample());
    edit(a, (d) => onPage(d, (ns) => ns.map((n) => (n.id === "a" ? { ...n, x: 500 } : n))));
    edit(b, (d) => onPage(d, (ns) => ns.map((n) => (n.id === "a" ? { ...n, style: { ...n.style, fill: "#ff0000" } } : n))));
    sync();
    const merged = readDiagram(a).pages[0]!.nodes.find((n) => n.id === "a")!;
    expect(merged.x).toBe(500);
    expect(merged.style.fill).toBe("#ff0000");
    expect(readDiagram(a)).toEqual(readDiagram(b));
  });

  it("keeps a shape one person added while another deleted a different one", () => {
    const { a, b, sync } = pair(sample());
    edit(a, (d) => onPage(d, (ns) => [...ns, node("c", 400)]));
    edit(b, (d) => ({ pages: [{ ...d.pages[0]!, nodes: d.pages[0]!.nodes.filter((n) => n.id !== "b"), edges: [] }] }));
    sync();
    expect(readDiagram(a).pages[0]!.nodes.map((n) => n.id)).toEqual(["a", "c"]);
    expect(readDiagram(b)).toEqual(readDiagram(a));
  });

  it("keeps the drawing order when two people add shapes at once", () => {
    const { a, b, sync } = pair(sample());
    edit(a, (d) => onPage(d, (ns) => [...ns, node("c", 400)]));
    edit(b, (d) => onPage(d, (ns) => [...ns, node("d", 600)]));
    sync();
    const ids = readDiagram(a).pages[0]!.nodes.map((n) => n.id);
    expect(ids.slice(0, 2)).toEqual(["a", "b"]);
    expect(new Set(ids)).toEqual(new Set(["a", "b", "c", "d"]));
    expect(readDiagram(b).pages[0]!.nodes.map((n) => n.id)).toEqual(ids);
  });

  it("does not repeat shapes when two people reorder at once", () => {
    const { a, b, sync } = pair(sample());
    edit(a, (d) => onPage(d, (ns) => [ns[1]!, ns[0]!]));
    edit(b, (d) => onPage(d, (ns) => [ns[1]!, ns[0]!]));
    sync();
    expect(readDiagram(a).pages[0]!.nodes.map((n) => n.id)).toEqual(["b", "a"]);
  });

  it("reuses unchanged objects", () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, encodeDiagram(sample(), "x"));
    const first = readDiagram(doc);
    expect(readDiagram(doc, first)).toBe(first);
    writeDiagram(doc, first, onPage(first, (ns) => ns.map((n) => (n.id === "a" ? { ...n, x: 1 } : n))));
    const second = readDiagram(doc, first);
    expect(second.pages[0]!.nodes[1]).toBe(first.pages[0]!.nodes[1]);
    expect(second.pages[0]!.nodes[0]!.x).toBe(1);
    expect(second.pages[0]!.edges).toBe(first.pages[0]!.edges);
  });

  it("removes a field that was taken away", () => {
    const d = sample();
    const withRuns = onPage(d, (ns) => ns.map((n) => (n.id === "a" ? { ...n, runs: [{ text: "a", bold: true }] } : n)));
    const doc = new Y.Doc();
    Y.applyUpdate(doc, encodeDiagram(withRuns, "x"));
    const base = readDiagram(doc);
    writeDiagram(doc, base, d);
    expect(readDiagram(doc).pages[0]!.nodes[0]!.runs).toBeUndefined();
  });

  it("undoes only the local person's changes", () => {
    const { a, b, sync } = pair(sample());
    const local = Symbol("local");
    const undo = new Y.UndoManager([a.getMap("pages"), a.getArray("pageOrder"), a.getMap("meta")], { trackedOrigins: new Set([local]) });
    const base = readDiagram(a);
    writeDiagram(a, base, onPage(base, (ns) => ns.map((n) => (n.id === "a" ? { ...n, x: 500 } : n))), local);
    edit(b, (d) => onPage(d, (ns) => ns.map((n) => (n.id === "b" ? { ...n, x: 900 } : n))));
    sync();
    undo.undo();
    const nodes = readDiagram(a).pages[0]!.nodes;
    expect(nodes.find((n) => n.id === "a")!.x).toBe(0);
    expect(nodes.find((n) => n.id === "b")!.x).toBe(900);
  });

  it("completes a shape that an undone delete brought back without some fields", () => {
    // One person recolours a shape while the other deletes it; the second then
    // undoes the delete. Yjs restores the shape without the changed fields.
    // Both browsers keep an undo history, as the editor does.
    const { a, b, sync } = pair(onPage(sample(), () => []));
    const local = Symbol("local");
    const history = (doc: Y.Doc) => new Y.UndoManager([doc.getMap("pages"), doc.getArray("pageOrder")], { trackedOrigins: new Set([local]), captureTimeout: 0 });
    history(a);
    const undo = history(b);
    const change = (doc: Y.Doc, f: (d: Diagram) => Diagram) => {
      const base = readDiagram(doc);
      writeDiagram(doc, base, f(base), local);
    };
    change(a, (d) => onPage(d, () => [node("a", 40)]));
    sync();
    undo.clear();
    change(a, (d) => onPage(d, (ns) => ns.map((n) => ({ ...n, x: 300, text: "new", style: { ...n.style, fill: "#fadcdc" } }))));
    change(b, (d) => onPage(d, () => []));
    sync();
    undo.undo();
    sync();
    for (const doc of [a, b]) {
      const node = readDiagram(doc).pages[0]!.nodes.find((n) => n.id === "a")!;
      expect(node.style).toEqual(expect.objectContaining({ fontSize: DEFAULT_STYLE.fontSize }));
      expect(typeof node.text).toBe("string");
      expect(Number.isFinite(node.x)).toBe(true);
    }
  });

  it("leaves out a connector that lost an end and completes other fields", () => {
    const doc = new Y.Doc();
    const d = sample();
    Y.applyUpdate(doc, encodeDiagram(d, "x"));
    const page = doc.getMap<Y.Map<unknown>>("pages").get(d.pages[0]!.id)!;
    const edges = page.get("edges") as Y.Map<Y.Map<unknown>>;
    const nodes = page.get("nodes") as Y.Map<Y.Map<unknown>>;
    const broken = new Y.Map<unknown>();
    edges.set("e2", broken);
    broken.set("from", { node: "a" });
    nodes.get("b")!.delete("w");
    nodes.get("b")!.set("x", "oops");
    const read = readDiagram(doc).pages[0]!;
    expect(read.edges.map((e) => e.id)).toEqual(["e1"]);
    const b = read.nodes.find((n) => n.id === "b")!;
    expect(b.w).toBeGreaterThan(0);
    expect(b.x).toBe(0);
  });
});
