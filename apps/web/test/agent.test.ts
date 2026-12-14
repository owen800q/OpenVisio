import { expect, it, vi } from "vitest";
import {
  createDiagram, DEFAULT_EDGE, DEFAULT_STYLE, parseAiReply, parseDiagramTool,
  type AiOperation, type DiagramPage, type ShapeLookup,
} from "@openvisio/core";
import { editGroup, recentGroups } from "../src/agentMemory.js";
import { MAX_ROUNDS, runTools, toolResult } from "../src/agentTools.js";
import { approvedPage, selectEdits, simulate } from "../src/aiPreview.js";
import { AiError, type ChatMessage } from "../src/ai.js";

const lookup: ShapeLookup = (key) => key === "process" ? { type: "rect", name: "Process", w: 120, h: 72 } : undefined;
const reply = (data: unknown) => ({ text: JSON.stringify(data), truncated: false });
const done = reply({ reply: "Done", operations: [] });
const inspect = reply({ tool: "inspect" });
const noop = () => {};

function page(): DiagramPage {
  const p = createDiagram().pages[0]!;
  p.nodes = ["Orders", "Review", "Pack"].map((text, i) => ({
    id: "n" + i, type: "rect", name: "Process", w: 120, h: 72, x: 72, y: 72 + i * 144,
    angle: 0, text, style: { ...DEFAULT_STYLE },
  }));
  p.edges = [0, 1].map((i) => ({ ...DEFAULT_EDGE, id: "e" + i, from: { node: "n" + i }, to: { node: "n" + (i + 1) } }));
  p.comments = [{ id: "private", n: 1, kind: "note", text: "PRIVATE", x: 0, y: 0, resolved: false, created: 1 }];
  return p;
}

it("handles wrapped calls without turning simulated operations into edits", () => {
  const wrapped = '<escape>{"tool":"simulate","operations":[{"op":"delete","id":"n0"}]}</escape>';
  expect(parseDiagramTool(wrapped)?.tool).toBe("simulate");
  expect(parseAiReply(wrapped).operations).toEqual([]);
  expect(parseDiagramTool('{"tool":"simulate","operations":[')).toBeUndefined();
  expect(parseAiReply('{"tool":"simulate","operations":[{"op":"delete","id":"n0"},').operations).toEqual([]);
});

it("traces in both directions and terminates on cycles", () => {
  const p = page();
  const trace = (direction: string) => toolResult(p, [], lookup, { tool: "trace", id: "n1", direction });
  expect(trace("upstream")).toMatchObject({ ids: ["n1", "n0"] });
  expect(trace("downstream")).toMatchObject({ ids: ["n1", "n2"] });
  p.edges.push({ ...DEFAULT_EDGE, id: "loop", from: { node: "n2" }, to: { node: "n0" } });
  expect(trace("downstream")).toMatchObject({ ids: ["n1", "n2", "n0"] });
});

it("limits inspection to diagram data, finds labels and measures space", () => {
  const p = page();
  const inspect = toolResult(p, ["n1"], lookup, { tool: "inspect" });
  expect(inspect).toMatchObject({ items: [{ id: "n1" }], incident: [{ id: "e0" }, { id: "e1" }] });
  expect(JSON.stringify(inspect)).not.toContain("PRIVATE");
  expect(toolResult(p, [], lookup, { tool: "find", query: "review" })).toMatchObject({ total: 1 });
  expect(toolResult(p, [], lookup, { tool: "space", id: "n1", shape: "process", side: "right" }))
    .toMatchObject({ x: 240, y: 216 });
  expect(toolResult(p, [], lookup, { tool: "unknown" })).toHaveProperty("error");
});

it("reports invalid operations and collisions without mutating the original page", () => {
  const p = page();
  const before = structuredClone(p);
  const result = toolResult(p, [], lookup, { tool: "simulate", operations: [
    { op: "update_node", id: "n1", y: 72 }, { op: "delete", id: "unknown" },
  ] });
  expect(result).toMatchObject({ skipped: [expect.stringContaining("unknown")], layout: expect.arrayContaining([expect.stringContaining("overlap")]) });
  expect(p).toEqual(before);
});

it("caps repeated tool requests, checks cancellation and leaves direct replies alone", async () => {
  const send = vi.fn(async () => inspect);
  expect(await runTools(done, [], page(), [], lookup, send, noop, noop)).toBe(done);
  expect(send).not.toHaveBeenCalled();
  await expect(runTools(inspect, [], page(), [], lookup, send, () => { throw new Error("stale"); }, noop)).rejects.toThrow("stale");
  expect(send).not.toHaveBeenCalled();
  await expect(runTools(inspect, [], page(), [], lookup, send, noop, noop)).rejects.toThrow("limit");
  expect(send).toHaveBeenCalledTimes(MAX_ROUNDS);
});

it("only sends pictures with permission, strips comments, and falls back to text on image refusal", async () => {
  const call = reply({ tool: "simulate", pictures: true, operations: [{ op: "delete", id: "n1" }] });
  const send = vi.fn(async (messages: ChatMessage[]) => {
    if (Array.isArray(messages.at(-1)?.content)) throw new AiError("Cannot accept images");
    return done;
  });
  const render = vi.fn(async (p: DiagramPage) => {
    expect(p.comments).toEqual([]);
    return "data:image/png;base64,AA==";
  });
  await runTools(call, [], page(), [], lookup, send, noop, noop);
  expect(send).toHaveBeenCalledTimes(1);
  await runTools(call, [], page(), [], lookup, send, noop, noop, render);
  expect(send).toHaveBeenCalledTimes(3);
  expect(render.mock.calls.map(([p]) => p.nodes.length)).toEqual([3, 2]);
  expect(JSON.stringify(send.mock.calls)).not.toContain("PRIVATE");
});

it("rejects orphan references and commits the exact selected subset", () => {
  const p = page();
  const operations: AiOperation[] = [
    { op: "add_node", shape: "process", id: "extra", x: 420, y: 72 },
    { op: "add_node", shape: "process", id: "next", near: "extra" },
    { op: "update_node", id: "n1", text: "Review order" },
  ];
  const full = simulate(p, { reply: "", operations }, lookup);
  expect(selectEdits(full, new Set(), lookup)).toBe(full);
  expect(selectEdits(full, new Set([0]), lookup).skipped.length).toBeGreaterThan(0);
  const subset = selectEdits(full, new Set([1, 2]), lookup);
  expect(subset.skipped).toEqual([]);
  expect(approvedPage(p, subset, [])).toBe(subset.page);
  expect(subset.page.nodes).toHaveLength(4);
  expect(subset.page.nodes[1]!.text).toBe("Review");
  expect(approvedPage(structuredClone(p), subset, [])).toBeUndefined();
});

it("remembers actual ids and current spatial order, excluding removed and undone additions", () => {
  const before = page();
  const after = simulate(before, { reply: "", operations: [600, 300].map((x) => ({
    op: "add_node", id: "temporary" + x, shape: "process", x, y: 140,
  })) }, lookup).page;
  const group = editGroup(before, after);
  const ids = after.nodes.slice(3).map((n) => n.id);
  expect(group.added).toEqual(ids);
  expect(recentGroups(after, [group])).toContain('"leftToRight":' + JSON.stringify([...ids].reverse()));
  expect(recentGroups(before, [group])).toBe("");
  expect(recentGroups({ ...after, nodes: after.nodes.slice(0, 4) }, [group])).not.toContain(ids[1]!);
});

it("only offers previous colours while the applied colour is still present", () => {
  const before = page();
  const after = simulate(before, { reply: "", operations: [{ op: "update_node", id: "n1", fill: "#dd0000" }] }, lookup).page;
  const group = editGroup(before, after);
  expect(recentGroups(after, [group])).toContain('"previous":"#ffffff"');
  expect(recentGroups(before, [group])).not.toContain("#dd0000");
});
