import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { commentPosition, type DiagramComment, type DiagramPage, type Point } from "@openvisio/core";
import type { View } from "./Canvas.js";

export interface CommentDraft {
  point: Point;
  /** Node the pin is attached to. */
  target?: string;
}

function pinClass(comment: DiagramComment): string {
  return comment.resolved ? "done" : comment.kind === "ai" ? "ai" : "pnote";
}

/** Pins on the canvas, and the box for writing a new comment. */
export function CommentLayer(props: {
  page: DiagramPage;
  view: View;
  showPins: boolean;
  active: string | null;
  draft: CommentDraft | null;
  /** False hides everything about sending comments to the AI. */
  ai?: boolean;
  onPick(id: string): void;
  onAdd(text: string, kind: DiagramComment["kind"]): void;
  onCancel(): void;
}) {
  const { page, view, showPins, active, draft, ai = true, onPick, onAdd, onCancel } = props;
  const screen = ([x, y]: Point): Point => [x * view.zoom + view.x, y * view.zoom + view.y];
  return (
    <div className="pins">
      {showPins &&
        (page.comments ?? []).map((c) => {
          const [left, top] = screen(commentPosition(page, c));
          return (
            <button
              type="button"
              key={c.id}
              className={`pin ${pinClass(c)}${active === c.id ? " active" : ""}`}
              style={{ left, top: top - 26 }}
              title={c.text}
              aria-label={`Comment ${c.n}`}
              onClick={() => onPick(c.id)}
            >
              {c.resolved ? "✓" : c.n}
            </button>
          );
        })}
      {draft && <DraftBox key={`${draft.point[0]},${draft.point[1]}`} at={screen(draft.point)} target={draft.target ? page.nodes.find((n) => n.id === draft.target) : undefined} ai={ai} onAdd={onAdd} onCancel={onCancel} />}
    </div>
  );
}

function DraftBox({ at, target, ai, onAdd, onCancel }: { at: Point; target: { name: string; text: string } | undefined; ai: boolean; onAdd(text: string, kind: DiagramComment["kind"]): void; onCancel(): void }) {
  const [text, setText] = useState("");
  const [kind, setKind] = useState<DiagramComment["kind"]>(ai ? "ai" : "note");
  const ref = useRef<HTMLTextAreaElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState<Point>([0, 0]);
  useLayoutEffect(() => {
    ref.current?.focus();
    // Keep the box inside the drawing area.
    const box = boxRef.current;
    const parent = box?.offsetParent as HTMLElement | null;
    if (box && parent) {
      setShift([Math.min(0, parent.clientWidth - (at[0] + 12 + box.offsetWidth) - 8), Math.min(0, parent.clientHeight - (at[1] + 8 + box.offsetHeight) - 8)]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const add = () => {
    if (text.trim()) onAdd(text.trim(), kind);
  };
  const where = target ? `on “${(target.text || target.name).replace(/\s+/g, " ").slice(0, 30)}”` : "on the page";
  return (
    <>
      <div className={`pin ${kind === "ai" ? "ai" : "pnote"} draft`} style={{ left: at[0], top: at[1] - 26 }}>
        +
      </div>
      <div className="pop" ref={boxRef} style={{ left: at[0] + 12 + shift[0], top: at[1] + 8 + shift[1] }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="hd">
          <b>New comment</b> {where}
          <span className="kbd" style={{ marginLeft: "auto" }}>Esc</span>
        </div>
        <textarea
          ref={ref}
          value={text}
          placeholder={kind === "ai" ? "What should the AI change here?" : "A note for yourself or your team"}
          aria-label="Comment"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") onCancel();
            else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) add();
          }}
        />
        <div className="ft">
          {ai && <div className="tg">
            <button type="button" className={kind === "ai" ? "on ai" : undefined} onClick={() => setKind("ai")}>✦ For AI</button>
            <button type="button" className={kind === "note" ? "on note" : undefined} onClick={() => setKind("note")}>Internal note</button>
          </div>}
          <span className="kbd" style={{ marginLeft: "auto" }}>Ctrl+↵</span>
          <button type="button" className="btn primary" disabled={!text.trim()} onClick={add}>
            Add
          </button>
        </div>
      </div>
    </>
  );
}

function ago(time: number): string {
  const minutes = Math.round((Date.now() - time) / 60000);
  if (!Number.isFinite(minutes) || time <= 0) return "";
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h`;
  return `${Math.round(minutes / 60 / 24)} d`;
}

type Filter = "open" | "ai" | "notes" | "resolved";

export interface CommentsPanelProps {
  comments: DiagramComment[];
  active: string | null;
  /** False hides everything about sending comments to the AI. */
  ai?: boolean;
  aiReady: boolean;
  aiBusy: boolean;
  onPick(id: string): void;
  onChange(update: (comments: DiagramComment[]) => DiagramComment[]): void;
  /** Send these comments to the AI agent. Internal notes are filtered out again by the sender. */
  onSend(ids: string[]): void;
  onStartCommenting(): void;
}

export function CommentsPanel({ comments, active, ai = true, aiReady, aiBusy, onPick, onChange, onSend, onStartCommenting }: CommentsPanelProps) {
  const [filter, setFilter] = useState<Filter>("open");
  // Comments for the AI are ticked until the person unticks them.
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const counts = useMemo(
    () => ({
      open: comments.filter((c) => !c.resolved).length,
      ai: comments.filter((c) => !c.resolved && c.kind === "ai").length,
      notes: comments.filter((c) => !c.resolved && c.kind === "note").length,
      resolved: comments.filter((c) => c.resolved).length,
    }),
    [comments],
  );
  const shown = comments.filter((c) => (current === "resolved" ? c.resolved : !c.resolved && (current === "open" || (current === "ai" ? c.kind === "ai" : c.kind === "note"))));
  const selected = comments.filter((c) => c.kind === "ai" && !c.resolved && !unticked.has(c.id));
  const patch = (id: string, change: Partial<DiagramComment>) => onChange((list) => list.map((c) => (c.id === id ? { ...c, ...change } : c)));
  const filters: [Filter, string][] = [
    ["open", `Open · ${counts.open}`],
    ...(ai ? ([["ai", `For AI · ${counts.ai}`]] as [Filter, string][]) : []),
    ["notes", `Notes · ${counts.notes}`],
    ["resolved", `Resolved · ${counts.resolved}`],
  ];
  const current = !ai && filter === "ai" ? "open" : filter;

  return (
    <div className="cmp">
      <div className="cmfilters">
        {filters.map(([value, label]) => (
          <button type="button" key={value} className={current === value ? "on" : undefined} onClick={() => setFilter(value)}>
            {label}
          </button>
        ))}
      </div>
      <div className="cmlist">
        {comments.length === 0 && (
          <div className="info" style={{ margin: 12 }}>
            <p>
              {ai
                ? "Pin comments on the diagram. Mark each one “For AI” to have the agent act on it later, or “Internal note” to keep it as a remark that is never sent anywhere."
                : "Pin comments on the diagram as notes for yourself or your team."}
            </p>
            <button type="button" className="btn primary" onClick={onStartCommenting}>
              Add a comment
            </button>
          </div>
        )}
        {comments.length > 0 && shown.length === 0 && <div className="empty" style={{ padding: 16 }}>Nothing here.</div>}
        {shown.map((c) => {
          const sendable = ai && c.kind === "ai" && !c.resolved;
          return (
            <div key={c.id} className={`cmi${c.resolved ? " resolved" : ""}${active === c.id ? " active" : ""}`} onClick={() => onPick(c.id)}>
              {sendable ? (
                <input
                  type="checkbox"
                  className="cb"
                  checked={!unticked.has(c.id)}
                  aria-label={`Include comment ${c.n} when sending to the AI`}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) =>
                    setUnticked((set) => {
                      const next = new Set(set);
                      if (e.target.checked) next.delete(c.id);
                      else next.add(c.id);
                      return next;
                    })
                  }
                />
              ) : (
                <span className="cb-space" />
              )}
              <div className={`pin ${pinClass(c)}`}>{c.resolved ? "✓" : c.n}</div>
              <div className="cm-body">
                <div className="meta">
                  <span>{ago(c.created)}</span>
                  <span className={`kind ${c.resolved ? "k-done" : c.kind === "ai" ? "k-ai" : "k-note"}`}>{c.resolved ? "RESOLVED" : c.kind === "ai" ? "FOR AI" : "NOTE"}</span>
                </div>
                <div className="cm-text">{c.text}</div>
                {c.reply && <div className="rep">✦ {c.reply}</div>}
                {ai && c.kind === "note" && !c.resolved && <div className="rep">Remark only: not sent to the AI.</div>}
                <div className="cm-acts" onClick={(e) => e.stopPropagation()}>
                  <button type="button" onClick={() => patch(c.id, { resolved: !c.resolved })}>{c.resolved ? "Reopen" : "Resolve"}</button>
                  {ai && !c.resolved && (
                    <button type="button" onClick={() => patch(c.id, { kind: c.kind === "ai" ? "note" : "ai" })}>{c.kind === "ai" ? "Make it a note" : "Make it for AI"}</button>
                  )}
                  <button type="button" onClick={() => onChange((list) => list.filter((x) => x.id !== c.id))}>Delete</button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
      {ai && counts.ai > 0 && (
        <div className="batch">
          <div className="l">
            {selected.length} {selected.length === 1 ? "comment" : "comments"} selected · sent together with the page. Internal notes are not sent.
          </div>
          <div className="batch-acts">
            <button type="button" className="btn ai" disabled={selected.length === 0 || aiBusy} onClick={() => onSend(selected.map((c) => c.id))} title={aiReady ? undefined : "Set up the AI endpoint first"}>
              ✦ Send {selected.length} to AI
            </button>
            <button type="button" className="btn line" disabled={selected.length === 0} onClick={() => onChange((list) => list.map((c) => (selected.some((s) => s.id === c.id) ? { ...c, resolved: true } : c)))}>
              Resolve
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
