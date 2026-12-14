import type { DiagramPage } from "@openvisio/core";

/** Store committed ids and a small set of reversible colour changes. Resolve names, positions and membership
 * from the live page each turn so manual edits and Undo take precedence. */
export interface EditGroup {
  added: string[];
  changed: string[];
  fills: { id: string; previous: string; applied: string }[];
}

export function editGroup(before: DiagramPage, after: DiagramPage): EditGroup {
  const old = new Map([...before.nodes, ...before.edges].map((item) => [item.id, item]));
  const next = new Map([...after.nodes, ...after.edges].map((item) => [item.id, item]));
  return {
    added: [...next.keys()].filter((id) => !old.has(id)),
    changed: [...next.keys()].filter((id) => old.has(id) && old.get(id) !== next.get(id)),
    fills: after.nodes.flatMap((node) => {
      const prev = old.get(node.id);
      if (!prev || !("style" in prev) || prev.style.fill === node.style.fill) return [];
      return [{ id: node.id, previous: prev.style.fill, applied: node.style.fill }];
    }).slice(0, 32),
  };
}

export function recentGroups(page: DiagramPage, groups: EditGroup[]): string {
  const byId = new Map([...page.nodes, ...page.edges].map((item) => [item.id, item]));
  const live = (ids: string[]) => ids.filter((id) => byId.has(id)).slice(0, 32);
  const recent = groups.slice(-6).map((group) => {
    const added = live(group.added);
    const changed = live(group.changed);
    const nodes = page.nodes.filter((n) => added.includes(n.id));
    const leftToRight = nodes.sort((a, b) => a.x - b.x || a.y - b.y).map((n) => n.id);
    const topToBottom = nodes.sort((a, b) => a.y - b.y || a.x - b.x).map((n) => n.id);
    const fills = group.fills.filter((change) => {
      const node = byId.get(change.id);
      return node && "style" in node && node.style.fill === change.applied;
    });
    return { added, changed, leftToRight, topToBottom, fills };
  }).filter((g) => g.added.length || g.changed.length);
  return recent.length ? "\nRecent applied groups, oldest first (live ids only, use current page over history): " + JSON.stringify(recent) : "";
}
