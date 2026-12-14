import { useEffect, useRef, useState } from "react";
import { isConfigured, type AiSettings } from "./ai.js";
import { AiCompare } from "./AiCompare.js";
import type { Ai } from "./useAi.js";
import { ImageError, MAX_IMAGES, imageFiles, prepareImage } from "./aiImages.js";

export const QUICK_PROMPTS = {
  review: "Review this diagram. List problems such as dead ends, missing steps, decision branches without labels, or unclear names. Do not change anything.",
  tidy: "Tidy the layout: align the shapes on the grid, even out the spacing and avoid crossing connectors. Keep every shape, text and connection, and keep shapes inside their containers. Use the layout tools: for connected shapes use layout, which follows the connectors; inside each container lay out or arrange its shapes (give their ids), then fit the container around them; then lay out the page. Use move only for shapes the tools cannot place.",
  fix: "Find the problems in this diagram and fix them.",
  explain: "Explain what the selected shapes do in this diagram. Do not change anything.",
} as const;

const MARK = { add: "+", change: "~", delete: "−" } as const;

export interface AiPanelProps {
  ai: Ai;
  settings: AiSettings;
  pageSummary: string;
  hasSelection: boolean;
  onOpenSettings(): void;
  /** Set by the app to put a starter text in the box, e.g. for "Generate". */
  draft: { text: string; n: number } | null;
}

export function AiPanel({ ai, settings, pageSummary, hasSelection, onOpenSettings, draft }: AiPanelProps) {
  const [comparing, setComparing] = useState<number | null>(null);
  const [text, setText] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [imageNote, setImageNote] = useState("");
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const ready = isConfigured(settings);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight });
  }, [ai.messages, ai.busy]);

  useEffect(() => {
    if (!draft) return;
    setText(draft.text);
    inputRef.current?.focus();
  }, [draft]);

  const addImages = async (files: File[]) => {
    if (files.length === 0) return;
    setImageNote("");
    const room = MAX_IMAGES - images.length;
    if (room <= 0) {
      setImageNote(`Up to ${MAX_IMAGES} pictures per message.`);
      return;
    }
    const added: string[] = [];
    for (const file of files.slice(0, room)) {
      try {
        added.push(await prepareImage(file));
      } catch (e) {
        setImageNote(e instanceof ImageError ? e.message : "That picture could not be read.");
      }
    }
    if (files.length > room) setImageNote(`Up to ${MAX_IMAGES} pictures per message.`);
    setImages((list) => [...list, ...added].slice(0, MAX_IMAGES));
  };

  const submit = () => {
    if ((!text.trim() && images.length === 0) || ai.busy || !ready) return;
    void ai.send(text, images.length > 0 ? { images } : {});
    setText("");
    setImages([]);
    setImageNote("");
  };
  const quick = (prompt: string, shown: string) => {
    if (ready && !ai.busy) void ai.send(prompt, { shown });
  };
  const host = settings.useRelay ? "through this server" : settings.baseUrl.replace(/^https?:\/\//, "").replace(/\/.*$/, "");

  return (
    <div className="aip">
      <div className="aih">
        <div className="badge">AI</div>
        <div className="t">
          <b>Diagram agent</b>
          <small>{ready ? `${settings.model} · ${host}` : "Not set up yet"}</small>
        </div>
        {ai.messages.length > 0 && (
          <button type="button" className="ico" title="Clear the conversation" onClick={ai.clear}>
            ⟲
          </button>
        )}
        <button type="button" className="ico" title="AI settings" aria-label="AI settings" onClick={onOpenSettings}>
          ⚙
        </button>
      </div>
      <div className="aistat">
        <span className={`dot${ai.busy ? " busy" : ready ? "" : " off"}`} />
        {ai.checking ? "Checking the result…" : ai.tool ? "Diagram tool · " + ai.tool + "…" : ai.busy ? "Thinking…" : ready ? `Ready · reads this page (${pageSummary})` : "Add an endpoint to start"}
      </div>
      <div className="aibody" ref={bodyRef}>
        {!ready && (
          <div className="info">
            <p>The agent works with any OpenAI-compatible endpoint: a cloud service, or a model running on your own machine or network.</p>
            <button type="button" className="btn ai" onClick={onOpenSettings}>
              Set up the endpoint
            </button>
          </div>
        )}
        {ready && ai.messages.length === 0 && (
          <div className="info">Ask a question about the diagram or describe a change, for example “add a payment step before packing”. The agent sees the shapes and connectors on this page. It does not see your comments marked as internal notes.</div>
        )}
        {ai.messages.map((m) => (
          <div key={m.id} className={`turn ${m.role}${m.check ? " check" : ""}`}>
            {m.images && m.images.length > 0 && (
              <div className="msgimgs">
                {m.images.map((src, i) => (
                  <img key={i} src={src} alt={`Attached picture ${i + 1}`} />
                ))}
              </div>
            )}
            <div className={`msg ${m.role === "user" ? "u" : m.role === "error" ? "e" : "a"}`}>{m.text}</div>
            {!!m.tools?.length && <small className="muted">Diagram tools · {m.tools.join(" → ")}</small>}
            {m.id === comparing && m.proposal?.preview && (
              <AiCompare full={m.proposal.preview} onClose={() => setComparing(null)}
                onApply={(selection) => { setComparing(null); ai.apply(m.id, selection); }} />
            )}
            {m.proposal && (
              <div className={`plan ${m.proposal.state}`}>
                <h5>
                  <span>
                    {m.proposal.state === "applied" ? (m.proposal.partial ? "Applied selection" : "Applied changes") : m.proposal.state === "discarded" ? "Discarded changes" : m.proposal.followUp ? "Suggested fix" : "Proposed changes"} · {m.proposal.changes.length}
                  </span>
                </h5>
                {m.proposal.changes.map((c, i) => (
                  <div className="ch" key={i}>
                    <b className={c.kind}>{MARK[c.kind]}</b>
                    <span>{c.text}</span>
                  </div>
                ))}
                {m.proposal.skipped.map((s, i) => (
                  <div className="ch skipped" key={`s${i}`}>
                    <b>!</b>
                    <span>Skipped: {s}</span>
                  </div>
                ))}
                {m.proposal.warnings.map((warning, i) => (
                  <div className="ch skipped" key={`warning${i}`}>
                    <b>!</b><span>Review: {warning}</span>
                  </div>
                ))}
                {m.proposal.state === "pending" && (
                  <div className="acts">
                    <button type="button" className="btn line" onClick={() => setComparing(m.id)}>Preview</button>
                    <button type="button" className="btn ai" onClick={() => ai.apply(m.id)}>
                      {m.proposal.skipped.length ? "Apply available changes" : "Apply all"}
                    </button>
                    <button type="button" className="btn line" onClick={() => ai.discard(m.id)}>
                      Discard
                    </button>
                  </div>
                )}
                {m.proposal.state === "applied" && <div className="acts note">Undo (Ctrl+Z) takes these changes back.</div>}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="qchips">
        <button type="button" disabled={!ready || ai.busy} onClick={() => quick(QUICK_PROMPTS.review, "Review diagram")}>Review diagram</button>
        <button type="button" disabled={!ready || ai.busy} onClick={() => quick(QUICK_PROMPTS.tidy, "Tidy layout")}>Tidy layout</button>
        <button type="button" disabled={!ready || ai.busy} onClick={() => quick(QUICK_PROMPTS.fix, "Fix issues")}>Fix issues</button>
        <button type="button" disabled={!ready || ai.busy || !hasSelection} onClick={() => quick(QUICK_PROMPTS.explain, "Explain selection")}>Explain selection</button>
      </div>
      <div
        className={`aifoot${dragging ? " drop" : ""}`}
        onDragOver={(e) => {
          if (!ready || ![...e.dataTransfer.types].includes("Files")) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          setDragging(false);
          if (!ready) return;
          e.preventDefault();
          void addImages(imageFiles(e.dataTransfer));
        }}
      >
        {images.length > 0 && (
          <div className="attach">
            {images.map((src, i) => (
              <span className="thumb" key={i}>
                <img src={src} alt={`Picture ${i + 1} to send`} />
                <button type="button" aria-label={`Remove picture ${i + 1}`} title="Remove" onClick={() => setImages((list) => list.filter((_, j) => j !== i))}>
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        {imageNote && <div className="row2 warn">{imageNote}</div>}
        <div className="ta">
          <button type="button" className="clip" title="Attach a picture (or paste or drop one)" aria-label="Attach a picture" disabled={!ready || ai.busy || images.length >= MAX_IMAGES} onClick={() => fileRef.current?.click()}>
            📎
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            multiple
            hidden
            onChange={(e) => {
              void addImages([...(e.target.files ?? [])]);
              e.target.value = "";
            }}
          />
          <textarea
            ref={inputRef}
            value={text}
            disabled={!ready}
            placeholder="Ask or describe a change, e.g. “add a retry loop for failed payments”"
            aria-label="Message to the AI agent"
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              const files = imageFiles(e.clipboardData);
              if (files.length === 0) return;
              e.preventDefault();
              void addImages(files);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
          {ai.busy ? (
            <button type="button" className="btn line" onClick={ai.stop}>
              Stop
            </button>
          ) : (
            <button type="button" className="btn ai" disabled={!ready || (!text.trim() && images.length === 0)} onClick={submit}>
              Send
            </button>
          )}
        </div>
        <div className="row2">{settings.askFirst ? "Changes wait for your Apply." : "Routine edits apply automatically. Warnings wait for review."}</div>
      </div>
    </div>
  );
}
