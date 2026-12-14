import { expect, it } from "vitest";
import { createDiagram, DEFAULT_STYLE, type AiOperation } from "@openvisio/core";
import { addressedComments, approvedPage, betterRepair, needsReview, simulate } from "../src/aiPreview.js";

function fixture() {
  const page = createDiagram().pages[0]!;
  page.nodes = ["a", "b"].map((id, i) => ({
    id, type: "rect", name: "Process", x: 100 + i * 300, y: 100, w: 160, h: 80,
    angle: 0, text: id, style: { ...DEFAULT_STYLE },
  }));
  const preview = (...operations: AiOperation[]) => simulate(page, { reply: "", operations }, () => undefined);
  return { page, preview };
}

it("cannot delete extra shapes when a collaborator changes a frame after preview", () => {
  const { page, preview } = fixture();
  const plan = preview({ op: "delete", id: "a" });
  const changed = structuredClone(page);
  changed.nodes[0]!.w = 600;
  expect(approvedPage(changed, plan, [])).toBeUndefined();
  expect(approvedPage(undefined, plan, [])).toBeUndefined();
  expect(approvedPage(page, plan, [])).toBe(plan.page);
  expect(needsReview(plan, false)).toBe(true);
});

it("accepts a corrected position but rejects dropping or replacing a successful edit", () => {
  const { preview } = fixture();
  const rename = { op: "update_node", id: "a", text: "Keep me" } as const;
  const move = { op: "update_node", id: "b", x: 100 } as const;
  const first = preview(rename, move);
  const fix = { ...move, x: 300 };
  expect(needsReview(first, false)).toBe(true);
  expect(betterRepair(first, preview(fix))).toBe(false);
  expect(betterRepair(first, preview({ ...rename, text: "wrong" }, fix))).toBe(false);
  expect(betterRepair(first, preview(rename, fix))).toBe(true);
  expect(needsReview(preview(rename, fix), false)).toBe(false);
  expect(needsReview(preview(rename, fix), true)).toBe(true);
});

it("keeps incomplete batches open and only resolves requested, confirmed AI pins", () => {
  const { page, preview } = fixture();
  page.comments = ["a", "b", "private"].map((id, n) => ({
    id, n, kind: n === 2 ? "note" : "ai", text: id, x: 0, y: 0, created: 1, resolved: false,
  }));
  const ids = addressedComments(page, ["a", "b", "private"], { reply: "", operations: [], addressed: [0, 2] });
  expect(ids).toEqual(["a"]);
  const change = { op: "update_node", id: "a", text: "Done" } as const;
  const partial = preview(change, { ...change, id: "missing" });
  expect(needsReview(partial, false)).toBe(true);
  expect(approvedPage(page, partial, ids)?.comments?.some((c) => c.resolved)).toBe(false);
  expect(approvedPage(page, preview(change), ids)?.comments?.map((c) => c.resolved)).toEqual([true, false, false]);
});

it("flags edits outside the selection", () => {
  const { page } = fixture();
  const plan = simulate(page, { reply: "", operations: [{ op: "update_node", id: "a", text: "Changed" }] }, () => undefined, ["b"]);
  expect(plan.risks.join(" ")).toContain("outside the selection");
});

it("rejects repairs that only hide a failed operation", () => {
  const { preview } = fixture();
  const keep = { op: "update_node", id: "a", text: "Keep" } as const;
  const first = preview(keep, { ...keep, id: "missing" });
  expect(betterRepair(first, preview(keep))).toBe(false);
  expect(betterRepair(first, preview(keep, { ...keep, id: "b" }))).toBe(true);
});
