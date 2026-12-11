import { describe, expect, it } from "vitest";
import {
  DEFAULT_EDGE,
  DEFAULT_STYLE,
  applyOperations,
  commentPosition,
  commentsRequest,
  createDiagram,
  describePage,
  importVsdx,
  openVsdx,
  parseAiReply,
  removeItems,
  writeVsdx,
  type AiShape,
  type DiagramComment,
  type DiagramPage,
} from "../src/index.js";

const shapes: Record<string, AiShape> = {
  process: { type: "rect", name: "Process", w: 144, h: 72, style: { fill: "#dbe9f7" } },
  decision: { type: "diamond", name: "Decision", w: 144, h: 96 },
  router: { type: "image", name: "Router", w: 64, h: 64, image: "data:image/png;base64,AAAA", text: "Router", style: { fill: "none", stroke: "none" } },
};
const lookup = (key: string) => shapes[key];

function page(): DiagramPage {
  const p = createDiagram().pages[0]!;
  p.nodes.push(
    { id: "a", type: "rect", name: "Process", x: 96, y: 96, w: 144, h: 72, angle: 0, text: "Check stock", style: { ...DEFAULT_STYLE } },
    { id: "b", type: "rect", name: "Process", x: 96, y: 264, w: 144, h: 72, angle: 0, text: "Pack", style: { ...DEFAULT_STYLE } },
  );
  p.edges.push({ ...DEFAULT_EDGE, id: "e1", from: { node: "a" }, to: { node: "b" } });
  return p;
}

const comment = (extra: Partial<DiagramComment>): DiagramComment => ({ id: "c", n: 1, kind: "ai", text: "Do it", x: 10, y: 10, resolved: false, created: 1, ...extra });

describe("parseAiReply", () => {
  it("reads JSON wrapped in prose and code fences", () => {
    const r = parseAiReply('Sure!\n```json\n{"reply":"Added {x}","operations":[{"op":"add_node","shape":"process","text":"Pay","x":"240","y":120}]}\n```');
    expect(r.reply).toBe("Added {x}");
    expect(r.operations).toEqual([{ op: "add_node", shape: "process", text: "Pay", x: 240, y: 120 }]);
  });

  it("shows anything else as plain text", () => {
    expect(parseAiReply("The flow looks fine.")).toEqual({ reply: "The flow looks fine.", operations: [] });
    expect(parseAiReply("{broken").operations).toEqual([]);
  });

  it("drops malformed operations and unsafe values", () => {
    const r = parseAiReply(
      JSON.stringify({
        reply: "ok",
        operations: [
          { op: "run_script", code: "alert(1)" },
          { op: "add_node" },
          { op: "update_node", id: "a", fill: "url(javascript:1)", x: 1e12, w: -5, text: 42 },
          { op: "add_edge", from: "a" },
          "nonsense",
        ],
      }),
    );
    expect(r.operations).toEqual([{ op: "update_node", id: "a", x: 50000, w: 8 }]);
  });
});

describe("applyOperations", () => {
  it("adds shapes and connectors, resolving the model's own ids", () => {
    const { page: next, changes, skipped } = applyOperations(
      page(),
      [
        { op: "add_node", id: "new1", shape: "process", text: "Take payment", x: 96, y: 432 },
        { op: "add_edge", from: "b", to: "new1", text: "then" },
        { op: "add_node", shape: "router" },
        { op: "update_node", id: "new1", fill: "#d8f0e0" },
      ],
      lookup,
    );
    expect(skipped).toEqual([]);
    expect(next.nodes).toHaveLength(4);
    const added = next.nodes[2]!;
    expect(added).toMatchObject({ type: "rect", name: "Process", text: "Take payment", x: 96, y: 432, w: 144 });
    expect(added.style.fill).toBe("#d8f0e0");
    expect(next.edges[1]).toMatchObject({ from: { node: "b" }, to: { node: added.id }, text: "then" });
    // No position given: placed under everything else, with its catalogue picture and caption.
    expect(next.nodes[3]).toMatchObject({ type: "image", text: "Router", y: 432 + 72 + 48 });
    expect(next.nodes[3]!.image?.dataUrl).toBe(shapes["router"]!.image);
    expect(changes.map((c) => c.kind)).toEqual(["add", "add", "add", "change"]);
  });

  it("updates, reconnects and deletes", () => {
    const { page: next, changes } = applyOperations(
      page(),
      [
        { op: "update_node", id: "a", text: "Check inventory", shape: "decision" },
        { op: "update_edge", id: "e1", text: "ok", dash: "dashed" },
        { op: "delete", id: "b" },
      ],
      lookup,
    );
    expect(next.nodes).toHaveLength(1);
    expect(next.nodes[0]).toMatchObject({ type: "diamond", name: "Decision", text: "Check inventory" });
    // Deleting a shape removes the connectors glued to it.
    expect(next.edges).toHaveLength(0);
    expect(changes).toHaveLength(3);
  });

  it("skips what it cannot do and leaves the page alone", () => {
    const before = page();
    const { page: next, changes, skipped } = applyOperations(
      before,
      [
        { op: "add_node", shape: "nuclear-reactor" },
        { op: "update_node", id: "zzz", text: "x" },
        { op: "add_edge", from: "a", to: "zzz" },
        { op: "delete", id: "zzz" },
        { op: "update_node", id: "a", text: "Check stock" },
      ],
      lookup,
    );
    expect(next).toBe(before);
    expect(changes).toEqual([]);
    expect(skipped).toHaveLength(4);
  });
});

describe("comments", () => {
  it("never sends internal notes or resolved comments to the AI", () => {
    const p = page();
    const { text, ids } = commentsRequest(p, [
      comment({ id: "c1", n: 1, text: "Add a payment step", target: "a" }),
      comment({ id: "c2", n: 2, kind: "note", text: "SECRET internal remark" }),
      comment({ id: "c3", n: 3, resolved: true, text: "Already done" }),
      comment({ id: "c4", n: 4, text: "Label this", x: 500, y: 300 }),
    ]);
    expect(ids).toEqual(["c1", "c4"]);
    expect(text).toContain("1. [on node a (Process “Check stock”)] Add a payment step");
    expect(text).toContain("4. [at x 500, y 300] Label this");
    expect(text).not.toContain("SECRET");
    expect(text).not.toContain("Already done");
    expect(commentsRequest(p, [comment({ kind: "note" })])).toEqual({ text: "", ids: [] });
  });

  it("keeps comments out of the page description", () => {
    const p = page();
    p.comments = [comment({ kind: "note", text: "SECRET internal remark" })];
    expect(describePage(p)).not.toContain("SECRET");
    expect(JSON.parse(describePage(p)).nodes).toHaveLength(2);
  });

  it("follows its shape and stays put when the shape is deleted", () => {
    const p = page();
    p.comments = [comment({ target: "a" })];
    expect(commentPosition(p, p.comments[0]!)).toEqual([106, 106]);
    const after = removeItems(p, new Set(["a"]));
    expect(after.comments![0]).toMatchObject({ x: 106, y: 106 });
    expect(after.comments![0]!.target).toBeUndefined();
  });

  it("is saved in the .vsdx and read back, with ids kept", () => {
    const diagram = createDiagram();
    const p = page();
    p.comments = [comment({ target: "a", text: 'Line 1\nLine "2" <b>', reply: "Done" }), comment({ id: "c2", n: 2, kind: "note", x: 300, y: 200 })];
    diagram.pages = [p];
    const back = importVsdx(openVsdx(writeVsdx(diagram))).pages[0]!;
    expect(back.nodes.map((n) => n.id)).toEqual(["a", "b"]);
    expect(back.edges[0]).toMatchObject({ id: "e1", from: { node: "a" }, to: { node: "b" } });
    expect(back.comments).toHaveLength(2);
    expect(back.comments![0]).toMatchObject({ n: 1, kind: "ai", target: "a", text: 'Line 1\nLine "2" <b>', reply: "Done", x: 10, y: 10 });
    expect(back.comments![1]).toMatchObject({ n: 2, kind: "note", x: 300, y: 200 });
  });
});
