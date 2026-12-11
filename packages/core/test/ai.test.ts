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
  newLayoutIssues,
  openVsdx,
  parseAiReply,
  removeItems,
  reviewRequest,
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
    expect(parseAiReply("The flow looks fine.")).toEqual({ reply: "The flow looks fine.", operations: [], prose: true });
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

describe("parseAiReply with real-world answers", () => {
  const answer = { reply: "Tidied.", operations: [{ op: "move", items: [["a", 96, 120], ["b", 96, 264]] }, { op: "update_node", id: "a", text: "x" }] };

  it("reads JSON after prose and after a <think> section with braces in it", () => {
    const r = parseAiReply(`<think>Maybe {"op": ...} hmm {</think>I'll tidy the layout {by aligning}.\n\n${JSON.stringify(answer)}`);
    expect(r.partial).toBeUndefined();
    expect(r.reply).toBe("Tidied.");
    expect(r.operations).toEqual([{ op: "move", items: [{ id: "a", x: 96, y: 120 }, { id: "b", x: 96, y: 264 }] }, { op: "update_node", id: "a", text: "x" }]);
  });

  it("keeps the complete operations of an answer that was cut off", () => {
    const full = JSON.stringify(answer);
    const cut = full.slice(0, full.indexOf('["b"') + 8);
    const r = parseAiReply(`Here you go:\n${cut}`);
    expect(r.partial).toBe(true);
    expect(r.reply).toBe("Tidied.");
    expect(r.operations).toEqual([{ op: "move", items: [{ id: "a", x: 96, y: 120 }] }]);
  });

  it("uses the prose as the reply when the JSON has none", () => {
    expect(parseAiReply('Moving A.\n```json\n{"operations":[{"op":"delete","id":"a"}]}\n```').reply).toBe("Moving A.");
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

  it("accepts a shape's unique text in place of its id", () => {
    const { page: next, skipped } = applyOperations(page(), [{ op: "update_node", id: "Check stock", x: 120 }, { op: "delete", id: "pack" }], lookup);
    expect(skipped).toEqual([]);
    expect(next.nodes).toHaveLength(1);
    expect(next.nodes[0]).toMatchObject({ id: "a", x: 120 });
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

describe("containers", () => {
  /** A zone holding two shapes joined to each other, with a loose connector from outside and a glued one. */
  function zoned(): DiagramPage {
    const p = createDiagram().pages[0]!;
    const box = (id: string, x: number, y: number, w: number, h: number, text: string) => ({
      id, type: "rect", name: "Process", x, y, w, h, angle: 0, text, style: { ...DEFAULT_STYLE },
    });
    p.nodes.push(
      box("zone", 48, 48, 480, 312, "DMZ"),
      box("web", 96, 120, 144, 72, "Web"),
      box("mail", 312, 120, 144, 72, "Mail"),
      box("lan", 720, 120, 144, 72, "LAN"),
      box("pc", 720, 312, 144, 72, "PC"),
    );
    p.edges.push(
      { ...DEFAULT_EDGE, id: "e1", from: { node: "web" }, to: { node: "mail" } },
      // Loose ends, as in many imported drawings: from the LAN to the zone's right edge.
      { ...DEFAULT_EDGE, id: "e2", from: { x: 720, y: 156 }, to: { x: 528, y: 156 } },
      { ...DEFAULT_EDGE, id: "e3", from: { node: "lan" }, to: { node: "zone" } },
      { ...DEFAULT_EDGE, id: "e4", from: { node: "lan" }, to: { node: "pc" } },
    );
    return p;
  }

  it("tells the model what is inside what, and which shapes loose connectors touch", () => {
    const d = JSON.parse(describePage(zoned()));
    expect(d.nodes[0]).toMatchObject({ id: "zone", contains: ["web", "mail"] });
    expect(d.nodes[1]).toMatchObject({ id: "web", inside: "zone" });
    expect(d.nodes[3].inside).toBeUndefined();
    expect(d.edges[1]).toMatchObject({ id: "e2", from: "lan", to: "zone" });
  });

  it("deletes a container with what is inside it and every connector attached", () => {
    const { page: next, changes, skipped } = applyOperations(
      zoned(),
      [{ op: "delete", id: "zone" }, { op: "delete", id: "web" }, { op: "delete", id: "e1" }],
      lookup,
    );
    expect(next.nodes.map((n) => n.id)).toEqual(["lan", "pc"]);
    expect(next.edges.map((e) => e.id)).toEqual(["e4"]);
    // Items already removed with their container are not reported as failures.
    expect(skipped).toEqual([]);
    expect(changes).toEqual([{ kind: "delete", text: "Delete Process “DMZ”, with 2 shapes inside and 3 connectors" }]);
  });

  it("can remove only the frame", () => {
    const { page: next } = applyOperations(zoned(), [{ op: "delete", id: "zone", keep_contents: true }], lookup);
    expect(next.nodes.map((n) => n.id)).toEqual(["web", "mail", "lan", "pc"]);
    expect(next.edges.map((e) => e.id)).toEqual(["e1", "e4"]);
    expect(parseAiReply('{"operations":[{"op":"delete","id":"zone","keep_contents":true}]}').operations).toEqual([
      { op: "delete", id: "zone", keep_contents: true },
    ]);
  });

  it("moves what is inside a container along with it", () => {
    const { page: next, changes } = applyOperations(zoned(), [{ op: "update_node", id: "zone", x: 96, y: 96 }], lookup);
    expect(next.nodes.find((n) => n.id === "web")).toMatchObject({ x: 144, y: 168 });
    expect(next.nodes.find((n) => n.id === "lan")).toMatchObject({ x: 720, y: 120 });
    // The loose end on the zone moves; the end on the LAN stays.
    expect(next.edges.find((e) => e.id === "e2")).toMatchObject({ from: { x: 720, y: 156 }, to: { x: 576, y: 204 } });
    expect(changes[0]!.text).toContain("with the 2 shapes inside");
  });

  it("moves many shapes at once; contents positioned in the same answer go where they are told", () => {
    const { page: next, changes } = applyOperations(
      zoned(),
      [{ op: "move", items: [{ id: "web", x: 120, y: 144 }, { id: "zone", x: 96, y: 96 }, { id: "lan", x: 744, y: 168 }] }],
      lookup,
    );
    expect(next.nodes.find((n) => n.id === "web")).toMatchObject({ x: 120, y: 144 });
    // Mail was not placed, so it travels with the zone.
    expect(next.nodes.find((n) => n.id === "mail")).toMatchObject({ x: 360, y: 168 });
    // The loose connector follows both of its shapes.
    expect(next.edges.find((e) => e.id === "e2")).toMatchObject({ from: { x: 744, y: 204 }, to: { x: 576, y: 204 } });
    expect(changes).toEqual([{ kind: "change", text: "Move 3 shapes" }]);
  });

  it("arranges, fits and moves a zone with layout tools; earlier placements travel with the container", () => {
    const ops = parseAiReply(
      JSON.stringify({
        operations: [
          { op: "arrange", ids: ["mail", "web"], layout: "column", x: 72, y: 96, gap: 24 },
          { op: "fit", id: "zone" },
          { op: "update_node", id: "zone", x: 96, y: 48 },
          { op: "align", ids: ["lan", "pc"], edge: "left" },
          { op: "distribute", ids: ["lan", "pc"], axis: "vertical" },
          // Already aligned and evenly spaced: no change is reported.
        ],
      }),
    ).operations;
    expect(ops.map((o) => o.op)).toEqual(["arrange", "fit", "update_node", "align", "distribute"]);
    const { page: next, changes, skipped } = applyOperations(zoned(), ops, lookup);
    expect(skipped).toEqual([]);
    const at = (id: string) => next.nodes.find((n) => n.id === id)!;
    // Column at (72, 96), 24 apart; the zone fits around it with room for its title, then moves with its contents.
    expect(at("zone")).toMatchObject({ x: 96, y: 48, w: 192, h: 240 });
    expect(at("mail")).toMatchObject({ x: 120, y: 96 });
    expect(at("web")).toMatchObject({ x: 120, y: 192 });
    expect(changes.map((c) => c.text)).toEqual([
      "Arrange 2 shapes in a column",
      "Fit Process “DMZ” around the 2 shapes inside",
      "Change Process “DMZ”: position, with the 2 shapes inside",
    ]);
  });

  it("finds problems a change introduced, not ones that were already there", () => {
    const before = zoned();
    const { page: after } = applyOperations(before, [{ op: "move", items: [{ id: "web", x: 312, y: 150 }, { id: "pc", x: 1100, y: 312 }] }], lookup);
    const issues = newLayoutIssues(before, after);
    expect(issues).toContain("web (Process “Web”) and mail (Process “Mail”) overlap.");
    expect(issues.some((i) => i.startsWith("pc (Process “PC”) is partly outside the page"))).toBe(true);
    expect(newLayoutIssues(before, before)).toEqual([]);
    const text = reviewRequest("Tidy it", [{ kind: "change", text: "Move 2 shapes" }], before, after);
    expect(text).toContain("You just changed the page for this request: Tidy it");
    expect(text).toContain("- web (Process “Web”) and mail (Process “Mail”) overlap.");
    expect(text).toContain('starts with "Looks good"');
  });

  it("names the container in comments", () => {
    const p = zoned();
    const { text } = commentsRequest(p, [
      comment({ id: "c1", n: 1, text: "Remove the outer box", target: "web" }),
      comment({ id: "c2", n: 2, text: "Remove this", x: 60, y: 60 }),
    ]);
    expect(text).toContain("1. [on node web (Process “Web”), inside node zone (Process “DMZ”)] Remove the outer box");
    expect(text).toContain("2. [at x 60, y 60, over node zone (Process “DMZ”), which contains 2 nodes] Remove this");
  });
});

describe("large pages", () => {
  it("moves every shape of an 800-shape page quickly", () => {
    const p = createDiagram().pages[0]!;
    for (let z = 0; z < 20; z++) {
      p.nodes.push({ id: `z${z}`, type: "rect", name: "Shape", x: (z % 5) * 1000, y: Math.floor(z / 5) * 1000, w: 900, h: 900, angle: 0, text: "", style: { ...DEFAULT_STYLE } });
      for (let i = 0; i < 40; i++) {
        p.nodes.push({ id: `n${z}_${i}`, type: "rect", name: "Shape", x: (z % 5) * 1000 + 20 + (i % 6) * 140, y: Math.floor(z / 5) * 1000 + 20 + Math.floor(i / 6) * 120, w: 120, h: 60, angle: 0, text: "x", style: { ...DEFAULT_STYLE } });
      }
    }
    for (let i = 0; i < 600; i++) {
      const a = p.nodes[(i * 7) % p.nodes.length]!;
      p.edges.push({ ...DEFAULT_EDGE, id: `e${i}`, from: { x: a.x, y: a.y + 10 }, to: { node: p.nodes[(i * 13) % p.nodes.length]!.id } });
    }
    const start = performance.now();
    const { changes } = applyOperations(p, [{ op: "move", items: p.nodes.map((n) => ({ id: n.id, x: n.x + 24, y: n.y + 24 })) }], lookup);
    expect(changes).toEqual([{ kind: "change", text: "Move 820 shapes" }]);
    // This took about 12 seconds before containment was worked out once per batch.
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
