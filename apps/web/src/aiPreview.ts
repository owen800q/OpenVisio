import { applyOperations, containers, newLayoutIssues, type AiOperation, type AiReply, type DiagramPage, type ShapeLookup } from "@openvisio/core";

/** The editor uses immutable pages. Keep the exact simulated page (including
 * generated ids) until approval so Apply never interprets the plan again. */
export function simulate(before: DiagramPage, reply: AiReply, lookup: ShapeLookup, selected: string[] = []) {
  const result = applyOperations(before, reply.operations, lookup);
  const skipped = [...(reply.rejected ?? []), ...result.skipped];
  const after = result.page;
  const layout = after === before ? [] : newLayoutIssues(before, after);
  const risks: string[] = [];
  if (after !== before) {
    const nodes = new Map(after.nodes.map((n) => [n.id, n]));
    const edges = new Map(after.edges.map((e) => [e.id, e]));
    const parents = containers(after);
    const original = containers(before);
    const scope = new Set(selected);
    const removed = before.nodes.filter((n) => !nodes.has(n.id));
    const lost = before.edges.filter((e) => !edges.has(e.id));
    if (removed.length || lost.length) risks.push("Removes " + removed.length + " shapes and " + lost.length + " connectors.");
    for (const op of result.changedOperations) {
      if (op.op === "update_edge" && (op.from || op.to) && risks.length < 10)
        risks.push("Rewires connector " + op.id + ". Verify its endpoints.");
    }
    let outside = 0;
    let far = 0;
    for (const n of before.nodes) {
      const next = nodes.get(n.id);
      if (scope.size && !scope.has(n.id) && next !== n) outside++;
      if (!next) continue;
      if (parents.has(n.id) && parents.get(n.id) !== original.get(n.id) && risks.length < 10)
        risks.push(n.id + " will now be inside " + parents.get(n.id) + ".");
      if (Math.hypot(next.x - n.x, next.y - n.y) > Math.max(240, Math.hypot(before.width, before.height) / 3)) far++;
    }
    for (const e of before.edges) if (scope.size && !scope.has(e.id) && edges.get(e.id) !== e) outside++;
    if (outside) risks.push("Changes " + outside + " existing items outside the selection.");
    if (far) risks.push("Moves " + far + " shapes more than a third of the page diagonal.");
  }
  return { ...result, before, skipped, layout, risks, selected };
}

export type Preview = ReturnType<typeof simulate>;

/** Keep successful actions in order, including repeated actions. A corrected
 * location is fine, changing the target, label, style or wiring is not. */
function intent(op: AiOperation): string {
  if (op.op === "move") return JSON.stringify(["move", op.items.map((item) => item.id)]);
  if (op.op === "add_node" || op.op === "update_node") {
    const { x, y, ...rest } = op;
    return JSON.stringify({ ...rest, position: x !== undefined || y !== undefined });
  }
  return JSON.stringify(op);
}

export function betterRepair(first: Preview, next: Preview): boolean {
  if (!next.changes.length || next.skipped.length > first.skipped.length || next.layout.length > first.layout.length) return false;
  if (next.skipped.length + next.layout.length >= first.skipped.length + first.layout.length) return false;
  // Simply omitting an invalid operation is not evidence of a fix.
  if (next.skipped.length < first.skipped.length && next.changedOperations.length <= first.changedOperations.length) return false;
  const candidates = next.changedOperations.map(intent);
  let index = 0;
  for (const op of first.changedOperations) {
    const match = candidates.indexOf(intent(op), index);
    if (match < 0) return false;
    index = match + 1;
  }
  return true;
}

export function needsReview(preview: Preview, cutOff: boolean): boolean {
  return cutOff || !!(preview.skipped.length || preview.layout.length || preview.risks.length);
}

export function addressedComments(page: DiagramPage, requested: string[], reply: AiReply): string[] {
  const numbers = new Set(reply.addressed);
  return (page.comments ?? []).filter((c) =>
    c.kind === "ai" && !c.resolved && requested.includes(c.id) && numbers.has(c.n)
  ).map((c) => c.id);
}

export function approvedPage(current: DiagramPage | undefined, preview: Preview, commentIds: string[]): DiagramPage | undefined {
  if (current !== preview.before || !preview.changes.length) return undefined;
  const after = preview.page;
  if (!commentIds.length || !after.comments || preview.skipped.length) return after;
  const resolved = new Set(commentIds);
  return { ...after, comments: after.comments.map((c) => resolved.has(c.id) && c.kind === "ai"
    ? { ...c, resolved: true, reply: "Applied by the AI agent" } : c) };
}

/** Re-run only selected operations against the same immutable input. Refuse
 * missing aliases even where normal placement could fall back to a default. */
export function selectEdits(full: Preview, excluded: ReadonlySet<number>, lookup: ShapeLookup): Preview {
  if (!excluded.size) return full;
  const operations = full.changedOperations.filter((_, index) => !excluded.has(index));
  const missing = new Set<string>();
  full.changedOperations.forEach((op, index) => {
    if (excluded.has(index) && (op.op === "add_node" || op.op === "insert" || op.op === "add_edge") && op.id) missing.add(op.id);
  });
  const result = simulate(full.before, { reply: "", operations }, lookup, full.selected);
  for (const op of operations) {
    const refs = op.op === "move" ? op.items.map((item) => item.id)
      : "ids" in op ? op.ids ?? []
      : op.op === "add_node" ? [op.near, op.inside]
      : op.op === "insert" ? [op.from, op.to, op.edge]
      : op.op === "add_edge" ? [op.from, op.to]
      : op.op === "update_edge" ? [op.id, op.from, op.to]
      : "id" in op ? [op.id] : [];
    if (refs.some((id) => id && missing.has(id))) {
      result.skipped.push("Include the earlier change that creates the referenced item.");
      break;
    }
  }
  return result;
}
