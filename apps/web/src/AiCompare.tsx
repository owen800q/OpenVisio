import { useEffect, useMemo, useRef, useState } from "react";
import { routePage, type DiagramPage } from "@openvisio/core";
import { PageShapes } from "./Canvas.js";
import { selectEdits, type Preview } from "./aiPreview.js";
import { lookupShape } from "./useAi.js";

const colors = { Added: "#128151", Removed: "#c63243", Moved: "#b55a00", Edited: "#2361bf" } as const;
type Mark = keyof typeof colors;

/** Both views use the same scale and origin, including the old and new extents
 * of moved shapes. Include rerouted links even when their properties didn't change. */
function compare({ before, page }: Preview, focus: boolean) {
  const old = routePage(before);
  const next = routePage(page);
  const marks = new Map<string, Mark>();
  const prior = new Map(before.nodes.map((n) => [n.id, n]));
  const links = new Map(before.edges.map((e) => [e.id, e]));
  for (const n of page.nodes) {
    const prev = prior.get(n.id);
    if (!prev) marks.set(n.id, "Added");
    else if (n.x !== prev.x || n.y !== prev.y) marks.set(n.id, "Moved");
    else if (prev !== n) marks.set(n.id, "Edited");
    prior.delete(n.id);
  }
  for (const e of page.edges) {
    const prev = links.get(e.id);
    if (!prev) marks.set(e.id, "Added");
    else if (prev !== e) marks.set(e.id, "Edited");
    else if (JSON.stringify(old.get(e.id)) !== JSON.stringify(next.get(e.id))) marks.set(e.id, "Moved");
    links.delete(e.id);
  }
  for (const id of [...prior.keys(), ...links.keys()]) marks.set(id, "Removed");
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  const include = (x: number, y: number) => {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  };
  if (!focus || !marks.size) {
    include(0, 0);
    include(page.width, page.height);
  }
  for (const n of [...before.nodes, ...page.nodes]) {
    if (!marks.has(n.id)) continue;
    const extra = n.angle ? Math.hypot(n.w, n.h) / 2 : 0;
    include(n.x - extra, n.y - extra);
    include(n.x + n.w + extra, n.y + n.h + extra);
  }
  for (const routes of [old, next]) {
    for (const [id, points] of routes) if (marks.has(id)) for (const [x, y] of points) include(x, y);
  }
  if (!Number.isFinite(left)) { include(0, 0); include(page.width, page.height); }
  const margin = focus ? 64 : 16;
  const viewBox = [left - margin, top - margin, right - left + margin * 2, bottom - top + margin * 2].join(" ");
  return { old, next, marks, viewBox };
}

function Drawing({ title, page, diff, before }: {
  title: string; page: DiagramPage; diff: ReturnType<typeof compare>; before?: boolean;
}) {
  const routes = before ? diff.old : diff.next;
  return (
    <figure>
      <figcaption>{title}</figcaption>
      <svg viewBox={diff.viewBox} role="img" aria-label={title}>
        <rect width={page.width} height={page.height} fill="white" />
        {[...routes].map(([id, points]) => {
          const mark = diff.marks.get(id);
          return mark && <polyline key={id} points={points.join(" ")} stroke={colors[mark]} strokeWidth={4}
            opacity={0.65} fill="none" vectorEffect="non-scaling-stroke" />;
        })}
        <PageShapes page={page} routes={routes} paper="white" bare />
        {page.nodes.map((n) => {
          const mark = diff.marks.get(n.id);
          return mark && <rect key={n.id} x={n.x - 5} y={n.y - 5} width={n.w + 10} height={n.h + 10}
            transform={`rotate(${n.angle} ${n.x + n.w / 2} ${n.y + n.h / 2})`} rx={5} fill="none"
            stroke={colors[mark]} strokeWidth={2.5} vectorEffect="non-scaling-stroke" strokeDasharray={before ? "5 3" : undefined} />;
        })}
      </svg>
    </figure>
  );
}

export function AiCompare({ full, onApply, onClose, title = "Review changes" }: {
  title?: string;
  full: Preview; onApply(preview?: Preview): void; onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [excluded, setExcluded] = useState(new Set<number>());
  const [view, setView] = useState("Both");
  const [focus, setFocus] = useState(true);
  const current = useMemo(() => selectEdits(full, excluded, lookupShape), [full, excluded]);
  const diff = useMemo(() => compare(current, focus), [current, focus]);
  const partial = excluded.size > 0;
  const blocked = !current.changes.length || (partial && current.skipped.length > 0);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog className="ai-compare" ref={dialog} aria-label="Review diagram changes"
      onCancel={onClose} onKeyDown={(e) => e.stopPropagation()}>
      <header>
        <strong>{title}</strong>
        <div className="compare-switch" role="group" aria-label="Preview mode">
          {["Before", "Both", "After"].map((name) => (
            <button key={name} aria-pressed={view === name} onClick={() => setView(name)}>{name}</button>
          ))}
        </div>
        <button className="btn line" onClick={() => setFocus(!focus)}>{focus ? "Show full page" : "Focus changes"}</button>
        <button className="ico" aria-label="Close preview" onClick={onClose}>×</button>
      </header>
      <div className={view === "Both" ? "compare-grid" : "compare-grid expanded"}>
        {view !== "After" && <Drawing title="Before" page={full.before} diff={diff} before />}
        {view !== "Before" && <Drawing title="After" page={current.page} diff={diff} />}
      </div>
      <div className="compare-key">
        {Object.entries(colors).map(([name, color]) => <span key={name} style={{ color }}>{name}</span>)}
      </div>
      <div className="compare-options">
        {full.changes.map((change, index) => (
          <label key={index}>
            <input type="checkbox" checked={!excluded.has(index)} onChange={() => {
              const next = new Set(excluded);
              if (!next.delete(index)) next.add(index);
              setExcluded(next);
            }} />
            {change.text}
          </label>
        ))}
        <div aria-live="polite">
          {current.skipped.map((s, i) => <p key={i}>{partial ? "Check dependencies" : "Skipped"} · {s}</p>)}
          {[...current.layout, ...current.risks].map((s, i) => <p key={"risk" + i}>{s}</p>)}
          {partial && !!full.before.comments?.length && <p>Partial approval leaves review comments open.</p>}
        </div>
      </div>
      <footer>
        <span aria-live="polite">{current.changes.length} of {full.changes.length} changes
          {partial && !!current.skipped.length && " · Resolve dependencies above"}
        </span>
        <button className="btn line" onClick={onClose}>Cancel</button>
        <button className="btn ai" disabled={blocked} onClick={() => onApply(partial ? current : undefined)}>Apply selected</button>
      </footer>
    </dialog>
  );
}
