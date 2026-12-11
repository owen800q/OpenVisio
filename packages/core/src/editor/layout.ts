/**
 * Automatic placement for the AI agent, so the model does not have to work
 * out coordinates itself: a layered layout for flows and connected
 * diagrams, and finding free room for a new shape next to another one.
 *
 * Models are good at saying what connects to what and poor at arithmetic
 * on coordinates; these functions turn the first into the second.
 */

export interface LayoutItem {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Which way a flow runs: ranks go down the page, or across it. */
export type FlowDirection = "down" | "right";

export interface LayeredOptions {
  direction: FlowDirection;
  /** Space between neighbours in the same rank. */
  gap: number;
  /** Space between ranks. */
  rankGap: number;
  /** Grid that centres and rank lines are snapped to; 0 for none. */
  grid: number;
  /** Top-left corner of the result; by default where the items are now. */
  origin?: [number, number];
}

/** An item along the layout's two axes: `main` runs from rank to rank, `cross` along a rank. */
interface Slot {
  id: string;
  dummy: boolean;
  /** Size across the rank. */
  span: number;
  /** Size from rank to rank. */
  depth: number;
  /** Current position along the cross axis, for a stable first order. */
  at: number;
  rank: number;
  up: Slot[];
  down: Slot[];
  /** Centre along the cross axis, once placed. */
  pos: number;
}

/**
 * Lay items out in ranks along their links, in the manner of Sugiyama:
 * cycles are broken, each item goes one rank past everything that leads to
 * it, the order within each rank is swept to reduce crossings, and items
 * are centred on what they connect to, so a simple chain comes out straight.
 * Items without links are set out in rows after the rest.
 *
 * Returns the new top-left corner of each item.
 */
export function layeredLayout(items: LayoutItem[], links: [string, string][], options: LayeredOptions): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>();
  if (items.length === 0) return out;
  const down = options.direction === "down";
  const byId = new Map(items.map((i) => [i.id, i]));
  const snap = (v: number) => (options.grid > 0 ? Math.round(v / options.grid) * options.grid : v);
  const snapUp = (v: number) => (options.grid > 0 ? Math.ceil(v / options.grid - 1e-9) * options.grid : v);

  // Distinct links between different items that are both being laid out.
  const seen = new Set<string>();
  const pairs: [string, string][] = [];
  for (const [a, b] of links) {
    if (a === b || !byId.has(a) || !byId.has(b) || seen.has(`${a}\u0000${b}`)) continue;
    seen.add(`${a}\u0000${b}`);
    pairs.push([a, b]);
  }
  const linked = new Set(pairs.flat());
  // Where each item is now, in reading order: the first order of each rank keeps it.
  const reading = (i: LayoutItem) => (down ? [i.y, i.x] : [i.x, i.y]) as [number, number];
  const order = items.filter((i) => linked.has(i.id)).sort((a, b) => reading(a)[0] - reading(b)[0] || reading(a)[1] - reading(b)[1]);

  // Break cycles: a depth-first walk in reading order turns back-links around.
  const next = new Map<string, string[]>(order.map((i) => [i.id, []]));
  for (const [a, b] of pairs) next.get(a)!.push(b);
  const state = new Map<string, 1 | 2>();
  const dag: [string, string][] = [];
  const visit = (id: string) => {
    state.set(id, 1);
    for (const to of next.get(id)!) {
      if (state.get(to) === 1) dag.push([to, id]);
      else {
        dag.push([id, to]);
        if (!state.has(to)) visit(to);
      }
    }
    state.set(id, 2);
  };
  for (const i of order) if (!state.has(i.id)) visit(i.id);

  // Ranks: one past the furthest rank that leads in (longest path).
  const preds = new Map<string, string[]>(order.map((i) => [i.id, []]));
  const succs = new Map<string, string[]>(order.map((i) => [i.id, []]));
  for (const [a, b] of dag) preds.get(b)!.push(a), succs.get(a)!.push(b);
  const rank = new Map<string, number>();
  const rankOf = (id: string, path = new Set<string>()): number => {
    const known = rank.get(id);
    if (known !== undefined) return known;
    path.add(id);
    let r = 0;
    for (const p of preds.get(id)!) if (!path.has(p)) r = Math.max(r, rankOf(p, path) + 1);
    path.delete(id);
    rank.set(id, r);
    return r;
  };
  for (const i of order) rankOf(i.id);
  // A start that only leads far down sits just above what it leads to, not in the top rank.
  for (const i of order) {
    const after = succs.get(i.id)!;
    if (preds.get(i.id)!.length === 0 && after.length > 0) rank.set(i.id, Math.max(0, Math.min(...after.map((s) => rank.get(s)!)) - 1));
  }

  // Slots, with placeholders where a link passes through a rank, so long links keep a lane.
  const slots = new Map<string, Slot>();
  for (const i of order) {
    slots.set(i.id, { id: i.id, dummy: false, span: down ? i.w : i.h, depth: down ? i.h : i.w, at: reading(i)[1] + (down ? i.w : i.h) / 2, rank: rank.get(i.id)!, up: [], down: [], pos: 0 });
  }
  let dummies = 0;
  for (const [a, b] of dag) {
    let from = slots.get(a)!;
    const to = slots.get(b)!;
    for (let r = from.rank + 1; r < to.rank; r++) {
      const t = (r - from.rank) / (to.rank - from.rank);
      const d: Slot = { id: `\u0000${dummies++}`, dummy: true, span: 0, depth: 0, at: from.at + (to.at - from.at) * t, rank: r, up: [from], down: [], pos: 0 };
      from.down.push(d);
      slots.set(d.id, d);
      from = d;
    }
    from.down.push(to);
    to.up.push(from);
  }
  const ranks: Slot[][] = [];
  for (const s of slots.values()) (ranks[s.rank] ??= []).push(s);
  for (let r = 0; r < ranks.length; r++) ranks[r] = (ranks[r] ?? []).sort((a, b) => a.at - b.at);

  // Order within ranks: barycentre sweeps, keeping the order with the fewest crossings.
  const index = new Map<Slot, number>();
  const reindex = () => ranks.forEach((rk) => rk.forEach((s, i) => index.set(s, i)));
  const crossings = () => {
    let total = 0;
    for (const rk of ranks) {
      const lines: [number, number][] = [];
      for (const s of rk) for (const d of s.down) lines.push([index.get(s)!, index.get(d)!]);
      for (let i = 0; i < lines.length; i++) {
        for (let j = i + 1; j < lines.length; j++) {
          const [a, b] = lines[i]!;
          const [c, d] = lines[j]!;
          if ((a - c) * (b - d) < 0) total++;
        }
      }
    }
    return total;
  };
  reindex();
  let best = ranks.map((rk) => [...rk]);
  let fewest = crossings();
  const sweeps = slots.size > 400 ? 4 : 12;
  for (let sweep = 0; sweep < sweeps && fewest > 0; sweep++) {
    const downward = sweep % 2 === 0;
    const sequence = downward ? ranks.map((_, r) => r).slice(1) : ranks.map((_, r) => r).slice(0, -1).reverse();
    for (const r of sequence) {
      const rk = ranks[r]!;
      const bary = new Map<Slot, number>();
      for (const s of rk) {
        const near = downward ? s.up : s.down;
        bary.set(s, near.length > 0 ? near.reduce((sum, n) => sum + index.get(n)!, 0) / near.length : index.get(s)!);
      }
      rk.sort((a, b) => bary.get(a)! - bary.get(b)! || index.get(a)! - index.get(b)!);
      rk.forEach((s, i) => index.set(s, i));
    }
    const count = crossings();
    if (count < fewest) (fewest = count), (best = ranks.map((rk) => [...rk]));
  }
  best.forEach((rk, r) => (ranks[r] = rk));
  reindex();

  // Positions across each rank: as close to what they connect to as the spacing allows.
  const spacing = (a: Slot, b: Slot) => (a.span + b.span) / 2 + (a.dummy || b.dummy ? options.gap / 2 : options.gap);
  for (const rk of ranks) {
    let at = 0;
    rk.forEach((s, i) => ((at += i === 0 ? 0 : spacing(rk[i - 1]!, s)), (s.pos = at)));
    const middle = at / 2;
    for (const s of rk) s.pos -= middle;
  }
  for (let pass = 0; pass < 8; pass++) {
    const downward = pass % 2 === 0;
    const sequence = downward ? ranks.map((_, r) => r).slice(1) : ranks.map((_, r) => r).slice(0, -1).reverse();
    for (const r of sequence) {
      const rk = ranks[r]!;
      const wanted = rk.map((s) => {
        const near = downward ? s.up : s.down;
        return near.length > 0 ? near.reduce((sum, n) => sum + n.pos, 0) / near.length : s.pos;
      });
      const placed = closestInOrder(wanted, rk.map((s, i) => (i === 0 ? 0 : spacing(rk[i - 1]!, s))));
      rk.forEach((s, i) => (s.pos = placed[i]!));
    }
  }

  // Ranks one after another, each starting on the grid, each item centred on its rank's line.
  let mainAt = 0;
  let crossMin = Infinity;
  let crossMax = -Infinity;
  const centres: { id: string; main: number; cross: number; span: number; depth: number }[] = [];
  for (const rk of ranks) {
    const real = rk.filter((s) => !s.dummy);
    const deepest = Math.max(0, ...real.map((s) => s.depth));
    for (const s of real) {
      centres.push({ id: s.id, main: mainAt + deepest / 2, cross: s.pos, span: s.span, depth: s.depth });
      crossMin = Math.min(crossMin, s.pos - s.span / 2);
      crossMax = Math.max(crossMax, s.pos + s.span / 2);
    }
    if (real.length > 0) mainAt = snapUp(mainAt + deepest + options.rankGap);
  }

  // Items without links: rows (or columns) after the flow, no wider than it.
  const loose = items.filter((i) => !linked.has(i.id)).sort((a, b) => reading(a)[0] - reading(b)[0] || reading(a)[1] - reading(b)[1]);
  if (loose.length > 0) {
    if (centres.length === 0) (crossMin = 0), (crossMax = 0);
    const widest = Math.max(...loose.map((i) => (down ? i.w : i.h)));
    const limit = Math.max(crossMax - crossMin, widest * Math.ceil(Math.sqrt(loose.length)) + options.gap * (Math.ceil(Math.sqrt(loose.length)) - 1));
    let cross = crossMin;
    let row: LayoutItem[] = [];
    const flush = () => {
      const deepest = Math.max(...row.map((i) => (down ? i.h : i.w)));
      for (const i of row) {
        const c = centres.find((x) => x.id === i.id)!;
        c.main = mainAt + deepest / 2;
      }
      mainAt = snapUp(mainAt + deepest + options.rankGap);
      row = [];
    };
    for (const i of loose) {
      const span = down ? i.w : i.h;
      if (row.length > 0 && cross + span > crossMin + limit) flush(), (cross = crossMin);
      centres.push({ id: i.id, main: 0, cross: cross + span / 2, span, depth: down ? i.h : i.w });
      row.push(i);
      cross += span + options.gap;
    }
    flush();
  }

  // Back to page coordinates, the whole block at its origin: ranks start on the grid, centres across them are on it too.
  const first = options.origin ?? [snap(Math.min(...items.map((i) => i.x))), snap(Math.min(...items.map((i) => i.y)))];
  const left = Math.min(...centres.map((c) => c.cross - c.span / 2));
  const shiftCross = (down ? first[0] : first[1]) - left;
  const shiftMain = down ? first[1] : first[0];
  for (const c of centres) {
    const i = byId.get(c.id)!;
    const cross = snap(c.cross + shiftCross);
    const main = c.main + shiftMain;
    const cx = down ? cross : main;
    const cy = down ? main : cross;
    out.set(c.id, [Math.round(cx - i.w / 2), Math.round(cy - i.h / 2)]);
  }
  return out;
}

/**
 * Positions in a fixed order, each at least `spacing[i]` after the one
 * before, as close as possible to the wanted positions (least squares).
 * This is isotonic regression, solved by pooling adjacent violators.
 */
export function closestInOrder(wanted: number[], spacing: number[]): number[] {
  const offset: number[] = [];
  let sum = 0;
  wanted.forEach((_, i) => ((sum += i === 0 ? 0 : spacing[i]!), offset.push(sum)));
  const blocks: { total: number; count: number }[] = [];
  for (let i = 0; i < wanted.length; i++) {
    blocks.push({ total: wanted[i]! - offset[i]!, count: 1 });
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1]!;
      const a = blocks[blocks.length - 2]!;
      if (a.total / a.count <= b.total / b.count) break;
      blocks.splice(-2, 2, { total: a.total + b.total, count: a.count + b.count });
    }
  }
  const result: number[] = [];
  for (const b of blocks) for (let k = 0; k < b.count; k++) result.push(b.total / b.count + offset[result.length]!);
  return result;
}

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export type Side = "below" | "right" | "above" | "left";

/**
 * Where a new box of size w × h goes next to `anchor` on the given side,
 * without overlapping any of `obstacles` (kept `gap` apart). The first
 * choice is straight out from the anchor; if that is taken, room beside it
 * on the same level is tried before going further out, so a second branch
 * from a decision sits next to the first instead of under it. Places inside
 * `bounds` are preferred.
 */
export function freeSpot(
  size: { w: number; h: number },
  anchor: Rect,
  side: Side,
  obstacles: Rect[],
  options: { gap: number; grid: number; bounds?: Rect },
): [number, number] {
  const { w, h } = size;
  const gap = options.gap;
  const cx = (anchor.x0 + anchor.x1) / 2;
  const cy = (anchor.y0 + anchor.y1) / 2;
  const vertical = side === "below" || side === "above";
  const start: [number, number] =
    side === "below" ? [cx - w / 2, anchor.y1 + gap] : side === "above" ? [cx - w / 2, anchor.y0 - gap - h] : side === "right" ? [anchor.x1 + gap, cy - h / 2] : [anchor.x0 - gap - w, cy - h / 2];
  const out = side === "below" || side === "right" ? 1 : -1;
  // Outward from the anchor the box snaps to the grid away from it, keeping at least the gap; across, it stays centred on the anchor.
  const away = (v: number) => (options.grid > 0 ? (out > 0 ? Math.ceil(v / options.grid - 1e-9) : Math.floor(v / options.grid + 1e-9)) * options.grid : v);
  const stepMain = vertical ? h + gap : w + gap;
  const stepCross = vertical ? w + gap : h + gap;
  const free = (x: number, y: number) =>
    obstacles.every((o) => x + w + gap / 2 <= o.x0 || x - gap / 2 >= o.x1 || y + h + gap / 2 <= o.y0 || y - gap / 2 >= o.y1);
  const inBounds = (x: number, y: number) => !options.bounds || (x >= options.bounds.x0 && y >= options.bounds.y0 && x + w <= options.bounds.x1 && y + h <= options.bounds.y1);
  let best: { x: number; y: number; cost: number } | undefined;
  for (let k = 0; k <= 12; k++) {
    for (let j = -6; j <= 6; j++) {
      // Beside is a little cheaper than further out; after or below is preferred over before or above.
      const cost = k + 0.9 * Math.abs(j) + (j < 0 ? 0.05 : 0);
      if (best && cost >= best.cost) continue;
      const main = k * stepMain * out;
      const cross = j * stepCross;
      const x = vertical ? start[0] + cross : away(start[0] + main);
      const y = vertical ? away(start[1] + main) : start[1] + cross;
      if (!free(x, y)) continue;
      const total = cost + (inBounds(x, y) ? 0 : 100);
      if (!best || total < best.cost) best = { x, y, cost: total };
    }
  }
  const fallback = vertical ? [start[0], away(start[1])] : [away(start[0]), start[1]];
  return best ? [Math.round(best.x), Math.round(best.y)] : [Math.round(fallback[0]!), Math.round(fallback[1]!)];
}
