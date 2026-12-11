import { useEffect, useRef, useState } from "react";
import { isConfigured, type AiSettings } from "./ai.js";
import type { Ai } from "./useAi.js";

export const QUICK_PROMPTS = {
  review: "Review this diagram. List problems such as dead ends, missing steps, decision branches without labels, or unclear names. Do not change anything.",
  tidy: "Tidy the layout: align the shapes on the grid, even out the spacing and avoid crossing connectors. Keep every shape, text and connection, and keep shapes inside their containers. Use one move operation for the new positions, and list only shapes that move.",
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
  const [text, setText] = useState("");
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

  const submit = () => {
    if (!text.trim() || ai.busy || !ready) return;
    void ai.send(text);
    setText("");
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
        {ai.busy ? "Thinking…" : ready ? `Ready · reads this page (${pageSummary})` : "Add an endpoint to start"}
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
          <div key={m.id} className={`turn ${m.role}`}>
            <div className={`msg ${m.role === "user" ? "u" : m.role === "error" ? "e" : "a"}`}>{m.text}</div>
            {m.proposal && (
              <div className={`plan ${m.proposal.state}`}>
                <h5>
                  <span>
                    {m.proposal.state === "applied" ? "Applied changes" : m.proposal.state === "discarded" ? "Discarded changes" : "Proposed changes"} · {m.proposal.changes.length}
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
                {m.proposal.state === "pending" && (
                  <div className="acts">
                    <button type="button" className="btn ai" onClick={() => ai.apply(m.id)}>
                      Apply all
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
      <div className="aifoot">
        <div className="ta">
          <textarea
            ref={inputRef}
            value={text}
            disabled={!ready}
            placeholder="Ask or describe a change, e.g. “add a retry loop for failed payments”"
            aria-label="Message to the AI agent"
            onChange={(e) => setText(e.target.value)}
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
            <button type="button" className="btn ai" disabled={!ready || !text.trim()} onClick={submit}>
              Send
            </button>
          )}
        </div>
        <div className="row2">{settings.askFirst ? "Changes wait for your Apply." : "Changes are applied right away; Undo takes them back."}</div>
      </div>
    </div>
  );
}
