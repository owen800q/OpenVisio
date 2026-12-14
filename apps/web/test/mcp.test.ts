import { describe, expect, it } from "vitest";
import { createDiagram, DEFAULT_EDGE, DEFAULT_STYLE, type ShapeLookup } from "@openvisio/core";
import { checkWrite, inspect, plan, reverseEdit, type LiveView } from "../src/mcp/drawing.js";

const lookup: ShapeLookup = () => ({ name: "Process", type: "rect", w: 120, h: 72 });
function context(): LiveView {
  const diagram = createDiagram();
  const page = diagram.pages[0]!;
  page.nodes = ["Orders", "Pack"].map((text, i) => ({
    id: "n" + i, type: "rect", name: "Process", text, style: { ...DEFAULT_STYLE },
    x: 80 + i * 250, y: 100, w: 120, h: 72, angle: 0,
  }));
  page.edges = [{ ...DEFAULT_EDGE, id: "e1", from: { node: "n0" }, to: { node: "n1" } }];
  page.comments = [{ id: "secret", kind: "note", n: 1, x: 0, y: 0, resolved: false, text: "PRIVATE", created: 1 }];
  return { diagram, page, selection: ["n0"], fileName: "Orders.vsdx", revision: "r1" };
}

describe("paired drawing", () => {
  it("reads selection and live graph data without private notes", () => {
    const view = context();
    for (const name of ["get_diagram", "get_selection", "list_open_diagrams", "validate_diagram"]) {
      const result = inspect(view, name, {}, lookup);
      expect(result.revision).toBe("r1");
      expect(JSON.stringify(result)).not.toContain("PRIVATE");
    }
    expect(inspect(view, "get_selection", {}, lookup)).toMatchObject({ selection: ["n0"], incident: [{ id: "e1" }] });
    expect(inspect(view, "trace_connections", { id: "n0", direction: "downstream" }, lookup)).toMatchObject({ ids: ["n0", "n1"] });
  });

  it("never permits a tool name supplied in the arguments to override the requested action", () => {
    expect(inspect(context(), "find_shapes", { tool: "simulate", query: "Orders" }, lookup)).toMatchObject({ total: 1 });
    expect(() => inspect(context(), "delete", {}, lookup)).toThrow("Unknown");
  });

  it("requires write access and a fresh revision", () => {
    const view = context();
    expect(() => checkWrite(view, "read", { revision: "r1" })).toThrow("read-only");
    expect(() => checkWrite(view, "auto", { revision: "r0" })).toThrow("changed");
    expect(() => checkWrite(view, "review", {})).toThrow("changed");
    expect(() => checkWrite(view, "review", { revision: "r1" })).not.toThrow();
  });

  it("simulates invalid batches without mutating the live drawing", () => {
    const view = context();
    const operations = [{ op: "update_node", id: "n0", text: "Draft" }, { op: "delete", id: "absent" }];
    expect(inspect(view, "validate_diagram", { operations }, lookup).skipped).toHaveLength(1);
    expect(view.page.nodes[0]!.text).toBe("Orders");
    expect(() => plan(view, { operations: Array(101).fill(operations[0]) }, lookup)).toThrow("100");
    expect(() => plan(view, { operations: [{ op: "move", items: [["n0", 1, 2], ["n1"]] }] }, lookup)).toThrow("move");
  });

  it("undo preserves another person's edits and refuses to overwrite a changed target", () => {
    const view = context();
    const before = view.page;
    const after = plan(view, { operations: [{ op: "update_node", id: "n0", text: "Edited" }] }, lookup).page;
    const other = { ...after.nodes[1]!, text: "Manual" };
    const live = { ...after, nodes: [after.nodes[0]!, other] };
    expect(reverseEdit(live, { before, after }).nodes).toEqual([before.nodes[0], other]);
    live.nodes[0] = { ...live.nodes[0]!, text: "Newer" };
    expect(() => reverseEdit(live, { before, after })).toThrow("conflicts");
  });
});
