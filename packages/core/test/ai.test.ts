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
  repairRequest,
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

describe("reading answers from less careful models", () => {
  it("reports operations it cannot use, with the reason", () => {
    const r = parseAiReply(JSON.stringify({ reply: "ok", operations: [{ op: "add_node" }, { op: "teleport", id: "a" }, { op: "update_node", id: "a", text: "x" }] }));
    expect(r.operations).toEqual([{ op: "update_node", id: "a", text: "x" }]);
    expect(r.rejected).toHaveLength(2);
    expect(r.rejected![0]).toContain('add_node needs "shape"');
    expect(r.rejected![1]).toContain('there is no operation "teleport"');
  });

  it("accepts other tools' names for operations, fields and colours", () => {
    const r = parseAiReply(
      JSON.stringify({
        operations: [
          { action: "connect", source: "a", target: "b", label: "yes", color: "red" },
          { op: "add_shape", type: "process", label: "Pay", fill: "#fff" },
          { op: "update_node", id: "a", fill: "light blue" },
        ],
      }),
    );
    expect(r.rejected).toBeUndefined();
    expect(r.operations).toEqual([
      { op: "add_edge", from: "a", to: "b", text: "yes", stroke: "#ff0000" },
      { op: "add_node", shape: "process", text: "Pay", fill: "#ffffff" },
      { op: "update_node", id: "a", fill: "#add8e6" },
    ]);
  });

  it("reads JSON with comments and trailing commas", () => {
    const r = parseAiReply('{"reply": "Done", // the answer\n "operations": [{"op": "delete", "id": "a",},],}');
    expect(r.prose).toBeUndefined();
    expect(r.operations).toEqual([{ op: "delete", id: "a" }]);
  });

  it("takes the final answer after a draft, and skips an echoed page", () => {
    const page = JSON.stringify({ page: { name: "P" }, nodes: [{ id: "a" }] });
    const draft = JSON.stringify({ reply: "Draft", operations: [{ op: "delete", id: "a" }] });
    const final = JSON.stringify({ reply: "Final", operations: [{ op: "delete", id: "b" }] });
    const r = parseAiReply(`The page was ${page}. First try: ${draft} On second thought: ${final}`);
    expect(r.reply).toBe("Final");
    expect(r.operations).toEqual([{ op: "delete", id: "b" }]);
  });

  it("drops thinking that has no opening tag, reads a wrapped answer and a bare list", () => {
    expect(parseAiReply('so {maybe} delete it</think>{"answer": {"reply": "Gone", "operations": [{"op":"delete","id":"a"}]}}').reply).toBe("Gone");
    expect(parseAiReply('Here: [{"op":"delete","id":"a"}]').operations).toEqual([{ op: "delete", id: "a" }]);
  });

  it("uses the prose before the answer, not before the first brace, as the reply", () => {
    expect(parseAiReply('Moving {A} away.\n{"operations":[{"op":"delete","id":"a"}]}').reply).toBe("Moving {A} away.");
  });
});

describe("what the model is shown", () => {
  it("includes colours, text style and connector look that differ from the defaults", () => {
    const p = page();
    p.nodes[0]!.style = { ...DEFAULT_STYLE, fill: "#dbe9f7", stroke: "#177dcc", bold: true, fontSize: 18 };
    p.edges[0] = { ...p.edges[0]!, endArrow: false, stroke: "#ff0000", routing: "straight" };
    const d = JSON.parse(describePage(p));
    expect(d.nodes[0]).toMatchObject({ fill: "#dbe9f7", stroke: "#177dcc", bold: true, font_size: 18 });
    expect(d.nodes[1].fill).toBeUndefined();
    expect(d.edges[0]).toMatchObject({ arrows: "none", stroke: "#ff0000", routing: "straight" });
  });

  it("asks for corrections with the exact problems", () => {
    const text = repairRequest(["No shape with id zzz.", "Unknown shape “reactor”."]);
    expect(text).toContain("- No shape with id zzz.");
    expect(text).toContain("complete corrected JSON");
  });
});

/** Boxes of two nodes overlap. */
const overlaps = (p: DiagramPage, a: string, b: string) => {
  const n = p.nodes.find((x) => x.id === a)!;
  const m = p.nodes.find((x) => x.id === b)!;
  return n.x < m.x + m.w && m.x < n.x + n.w && n.y < m.y + m.h && m.y < n.y + n.h;
};
const others = (p: DiagramPage, id: string) => p.nodes.filter((n) => n.id !== id).map((n) => n.id);
const container: AiShape = { type: "rounded", name: "Container", w: 384, h: 264, text: "Container", style: { fill: "#f6f8fa", verticalAlign: "top" } };
const lookupAll = (key: string) => (key === "container" ? container : shapes[key]);

describe("placing new shapes without coordinates", () => {
  it("puts a shape next to another, and a second one beside the first instead of on it", () => {
    const { page: next } = applyOperations(
      page(),
      [
        { op: "add_node", id: "n1", shape: "process", text: "Ship", near: "b", side: "below" },
        { op: "add_node", id: "n2", shape: "process", text: "Refund", near: "b", side: "below" },
      ],
      lookup,
    );
    const ship = next.nodes.find((n) => n.text === "Ship")!;
    const refund = next.nodes.find((n) => n.text === "Refund")!;
    // Straight under "Pack", 48 px apart, centred on it.
    expect(ship).toMatchObject({ x: 96, y: 264 + 72 + 48 });
    expect(refund.y).toBe(ship.y);
    expect(refund.x).toBeGreaterThanOrEqual(ship.x + ship.w + 48);
    for (const n of next.nodes) for (const id of others(next, n.id)) expect(overlaps(next, n.id, id)).toBe(false);
  });

  it("places a shape next to the shape a later connector joins it to", () => {
    const p = page();
    p.nodes.push({ id: "far", type: "rect", name: "Process", x: 600, y: 600, w: 144, h: 72, angle: 0, text: "Elsewhere", style: { ...DEFAULT_STYLE } });
    const { page: next } = applyOperations(p, [{ op: "add_node", id: "n1", shape: "process", text: "Ship" }, { op: "add_edge", from: "b", to: "n1" }], lookup);
    expect(next.nodes.find((n) => n.text === "Ship")).toMatchObject({ x: 96, y: 384 });
  });

  it("places a shape inside a container, growing it when there is no room", () => {
    const p = page();
    p.nodes.unshift({ id: "zone", type: "rect", name: "Process", x: 48, y: 48, w: 240, h: 312, angle: 0, text: "Warehouse", style: { ...DEFAULT_STYLE } });
    const { page: next, changes } = applyOperations(p, [{ op: "add_node", shape: "process", text: "Label", inside: "zone" }], lookup);
    const zone = next.nodes.find((n) => n.id === "zone")!;
    const added = next.nodes.find((n) => n.text === "Label")!;
    expect(added.x).toBeGreaterThanOrEqual(zone.x);
    expect(added.y + added.h).toBeLessThanOrEqual(zone.y + zone.h);
    expect(zone.h).toBeGreaterThan(312);
    expect(changes[0]!.text).toContain("growing Process “Warehouse” to make room");
    expect(JSON.parse(describePage(next)).nodes.find((n: { text: string }) => n.text === "Label").inside).toBe("zone");
  });

  it("puts a new container behind the shapes it holds", () => {
    const { page: next } = applyOperations(page(), [{ op: "add_node", shape: "container", text: "Fulfilment", x: 72, y: 48, w: 192, h: 312 }], lookupAll);
    expect(next.nodes.map((n) => n.text)).toEqual(["Fulfilment", "Check stock", "Pack"]);
  });
});

describe("structural edits", () => {
  it("inserts a step between two steps, rewiring the connector and making room", () => {
    const p = page();
    p.edges[0]!.text = "in stock";
    p.nodes.push({ id: "c", type: "rect", name: "Process", x: 96, y: 432, w: 144, h: 72, angle: 0, text: "Ship", style: { ...DEFAULT_STYLE } });
    p.edges.push({ ...DEFAULT_EDGE, id: "e2", from: { node: "b" }, to: { node: "c" } });
    const { page: next, changes, skipped } = applyOperations(p, [{ op: "insert", from: "a", to: "b", shape: "process", text: "Reserve" }], lookup);
    expect(skipped).toEqual([]);
    const reserve = next.nodes.find((n) => n.text === "Reserve")!;
    const at = (id: string) => next.nodes.find((n) => n.id === id)!;
    // Room was made: Pack and Ship moved down by the same amount, the new step sits centred between.
    expect(at("b").y - 264).toBe(at("c").y - 432);
    expect(at("b").y).toBeGreaterThanOrEqual(reserve.y + reserve.h + 48);
    expect(reserve.y).toBeGreaterThanOrEqual(at("a").y + at("a").h + 48);
    expect(reserve.x).toBe(96);
    // The old connector now ends on the new step and keeps its label; a new one carries on.
    expect(next.edges.find((e) => e.id === "e1")).toMatchObject({ from: { node: "a" }, to: { node: reserve.id }, text: "in stock" });
    expect(next.edges.some((e) => e.id !== "e1" && "node" in e.from && e.from.node === reserve.id && "node" in e.to && e.to.node === "b" && e.text === "")).toBe(true);
    expect(changes[0]!.text).toContain("moving 2 shapes down to make room");
  });

  it("does not add a connector that is already there", () => {
    const { changes, skipped } = applyOperations(page(), [{ op: "add_edge", from: "a", to: "b" }], lookup);
    expect(changes).toEqual([]);
    expect(skipped[0]).toContain("already connected");
  });

  it("finds a connector by its label", () => {
    const p = page();
    p.edges[0]!.text = "next";
    const { page: next } = applyOperations(p, [{ op: "update_edge", id: "next", arrows: "none", dash: "dashed" }], lookup);
    expect(next.edges[0]).toMatchObject({ endArrow: false, startArrow: false, dash: "dashed" });
  });
});

describe("automatic layout", () => {
  /** A chain a → b → c → d with the shapes scattered about. */
  function scattered(): DiagramPage {
    const p = createDiagram().pages[0]!;
    const box = (id: string, x: number, y: number) => ({ id, type: "rect", name: "Process", x, y, w: 144, h: 72, angle: 0, text: id.toUpperCase(), style: { ...DEFAULT_STYLE } });
    p.nodes.push(box("c", 500, 90), box("a", 96, 96), box("d", 130, 420), box("b", 700, 300));
    p.edges.push(
      { ...DEFAULT_EDGE, id: "e1", from: { node: "a" }, to: { node: "b" } },
      { ...DEFAULT_EDGE, id: "e2", from: { node: "b" }, to: { node: "c" } },
      { ...DEFAULT_EDGE, id: "e3", from: { node: "c" }, to: { node: "d" } },
    );
    return p;
  }

  it("lays a chain out as one straight column in flow order", () => {
    const { page: next, changes } = applyOperations(scattered(), [{ op: "layout", direction: "down" }], lookup);
    const at = (id: string) => next.nodes.find((n) => n.id === id)!;
    expect(new Set(["a", "b", "c", "d"].map((id) => at(id).x)).size).toBe(1);
    expect(at("a").y).toBeLessThan(at("b").y);
    expect(at("b").y).toBeLessThan(at("c").y);
    expect(at("c").y).toBeLessThan(at("d").y);
    expect(at("b").y - (at("a").y + 72)).toBeGreaterThanOrEqual(48);
    expect(changes[0]!.text).toContain("top to bottom");
  });

  it("lays out left to right, and puts branches side by side", () => {
    const p = scattered();
    p.edges.push({ ...DEFAULT_EDGE, id: "e4", from: { node: "b" }, to: { node: "d" } });
    const { page: next } = applyOperations(p, [{ op: "layout", direction: "right" }], lookup);
    const at = (id: string) => next.nodes.find((n) => n.id === id)!;
    expect(at("a").x).toBeLessThan(at("b").x);
    expect(at("b").x).toBeLessThan(at("c").x);
    // d comes after c, the longest way to it.
    expect(at("c").x).toBeLessThan(at("d").x);
    for (const n of next.nodes) for (const id of others(next, n.id)) expect(overlaps(next, n.id, id)).toBe(false);
  });

  it("moves containers with their contents and lays out only the shapes given", () => {
    const p = scattered();
    const { page: next } = applyOperations(p, [{ op: "layout", ids: ["a", "b"], direction: "down" }], lookup);
    const at = (id: string) => next.nodes.find((n) => n.id === id)!;
    expect(at("a").x).toBe(at("b").x);
    expect(at("c")).toMatchObject({ x: 500, y: 90 });
  });

  it("spreads shapes that do not fit when distributing, instead of overlapping them", () => {
    const p = page();
    p.nodes.push({ id: "c", type: "rect", name: "Process", x: 96, y: 300, w: 144, h: 72, angle: 0, text: "Ship", style: { ...DEFAULT_STYLE } });
    const { page: next } = applyOperations(p, [{ op: "distribute", ids: ["a", "b", "c"], axis: "vertical" }], lookup);
    for (const n of next.nodes) for (const id of others(next, n.id)) expect(overlaps(next, n.id, id)).toBe(false);
  });
});

describe("changing how shapes look", () => {
  it("sizes a shape changed into an icon from the catalogue, keeping its centre, and back again visibly", () => {
    const { page: next } = applyOperations(page(), [{ op: "update_node", id: "a", shape: "router" }], lookup);
    expect(next.nodes[0]).toMatchObject({ type: "image", w: 64, h: 64, x: 96 + 40, y: 96 + 4 });
    const { page: back } = applyOperations(next, [{ op: "update_node", id: "a", shape: "process" }], lookup);
    expect(back.nodes[0]).toMatchObject({ type: "rect", w: 144, h: 72 });
    expect(back.nodes[0]!.style.fill).toBe("#dbe9f7");
    expect(back.nodes[0]!.style.stroke).not.toBe("none");
  });

  it("sets text style, rotation, stacking order and connector arrows", () => {
    const { page: next, changes } = applyOperations(
      page(),
      [
        { op: "update_node", id: "b", bold: true, font_size: 20, text_color: "#ff0000", angle: 90, order: "back" },
        { op: "add_edge", from: "b", to: "a", arrows: "none", line_width: 3 },
      ],
      lookup,
    );
    expect(next.nodes[0]).toMatchObject({ id: "b", angle: 90 });
    expect(next.nodes[0]!.style).toMatchObject({ bold: true, fontSize: 20, textColor: "#ff0000" });
    expect(next.edges[1]).toMatchObject({ endArrow: false, startArrow: false, strokeWidth: 3 });
    expect(changes[0]!.text).toContain("sent to the back");
  });
});

describe("local AI edits", () => {
  const insert = { op: "insert", from: "a", to: "b", shape: "process" } as const;

  it("follows the branch without moving a sibling or looping back to the source", () => {
    const p = page();
    p.nodes.push({ ...p.nodes[1]!, id: "other", x: 640 });
    p.edges.push({ ...p.edges[0]!, id: "sibling", to: { node: "other" } },
      { ...p.edges[0]!, id: "loop", from: { node: "b" }, to: { node: "a" } });
    const result = applyOperations(p, [{ ...insert, edge: "e1" }], lookup);
    expect(result.skipped).toEqual([]);
    expect(result.page.nodes[1]!.y).toBeGreaterThan(p.nodes[1]!.y);
    expect(result.page.nodes[0]).toBe(p.nodes[0]);
    expect(result.page.nodes[2]).toBe(p.nodes[2]);
  });

  it("does not create a path between disconnected nodes", () => {
    const p = page();
    p.edges = [];
    const result = applyOperations(p, [insert], lookup);
    expect(result.page).toBe(p);
    expect(result.skipped[0]).toContain("No matching connector");
  });

  it("requires an exact connector id for parallel links and preserves the chosen label and style", () => {
    const p = page();
    p.edges.push({ ...p.edges[0]!, id: "backup", text: "Backup", dash: "dashed" });
    expect(applyOperations(p, [insert], lookup).page).toBe(p);
    expect(applyOperations(p, [{ ...insert, edge: "missing" }], lookup).page).toBe(p);
    const reply = parseAiReply(JSON.stringify({ operations: [{ ...insert, op: "insert_on_edge", edge: "backup" }] }));
    const { page: next } = applyOperations(p, reply.operations, lookup);
    expect(next.edges[0]).toBe(p.edges[0]);
    expect(next.edges[1]).toMatchObject({ text: "Backup", dash: "dashed", to: { node: next.nodes[2]!.id } });
    expect(next.edges[2]).toMatchObject({ text: "", dash: "dashed", to: { node: "b" } });
  });

  it("rejects the whole rewire when one endpoint is missing", () => {
    const p = page();
    const result = applyOperations(p, [{ op: "update_edge", id: "e1", from: "b", to: "missing", text: "wrong" }], lookup);
    expect(result.page).toBe(p);
    expect(result.skipped).toHaveLength(1);
    expect(parseAiReply('{"operations":[{"op":"update_edge","id":"e1","from":"","to":"a"}]}').rejected).toHaveLength(1);
  });

  it("never expands an empty selection to a page-wide layout", () => {
    expect(parseAiReply('{"operations":[{"op":"layout","ids":[]}]}').rejected).toHaveLength(1);
  });

  it("detects exact occlusion and text overflow", () => {
    const p = page();
    const next = applyOperations(p, [{ op: "update_node", id: "b", y: 96, text: "too much text ".repeat(40) }], lookup);
    const issues = newLayoutIssues(p, next.page).join(" ");
    expect(issues).toContain("overlap");
    expect(issues).toContain("overflowing text");
  });

  it("checks new route crossings and obstacles without flagging unchanged ones", () => {
    const p = page();
    const after = structuredClone(p);
    after.edges.push({ ...p.edges[0]!, id: "cross", from: { x: 10, y: 205 }, to: { x: 520, y: 205 } });
    after.nodes.push({ ...p.nodes[0]!, id: "obstacle", x: 300, y: 175 });
    const issues = newLayoutIssues(p, after).join(" ");
    expect(issues).toContain("cross.");
    expect(issues).toContain("passes through obstacle");
    expect(newLayoutIssues(after, after)).toEqual([]);
  });
});

it("moves a whole branch but leaves a service shared by a second branch in place", () => {
  const p = page();
  p.nodes.push({ ...p.nodes[1]!, id: "shared", y: 480 }, { ...p.nodes[0]!, id: "external", x: 600 });
  for (const id of ["b", "external"]) {
    p.edges.push({ ...DEFAULT_EDGE, id: "edge-" + id, from: { node: id }, to: { node: "shared" } });
  }
  const reply = parseAiReply('{"operations":[{"op":"move_subgraph","id":"a","dx":72}]}');
  const next = applyOperations(p, reply.operations, lookup).page;
  expect(next.nodes.map((n) => n.x)).toEqual([168, 168, 96, 600]);
  expect(next.edges).toEqual(p.edges);
});
