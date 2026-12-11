/** The conversation with the AI agent and the changes it proposes. */
import { useCallback, useRef, useState } from "react";
import { applyOperations, describePage, parseAiReply, systemPrompt, type AiChange, type AiOperation, type ShapeLookup } from "@openvisio/core";
import { AiError, chat, type AiSettings, type ChatMessage } from "./ai.js";
import { AI_CATALOGUE, findAiShape } from "./shapes.js";
import type { Editor } from "./store.js";

export interface Proposal {
  operations: AiOperation[];
  changes: AiChange[];
  skipped: string[];
  state: "pending" | "applied" | "discarded";
  /** Review comments this proposal answers; they are resolved when it is applied. */
  commentIds: string[];
}

export interface AiMessage {
  id: number;
  role: "user" | "assistant" | "error";
  text: string;
  proposal?: Proposal;
}

export const lookupShape: ShapeLookup = (key) => {
  const def = findAiShape(key);
  if (!def) return undefined;
  const shape: ReturnType<ShapeLookup> = { type: def.type, name: def.name, w: def.w, h: def.h };
  if (def.style) shape.style = def.style;
  if (def.image) shape.image = def.image;
  if (def.text) shape.text = def.text;
  return shape;
};

const HISTORY = 8;
/** The most tokens asked for when a first answer was cut off. */
const RETRY_TOKENS = 32768;

export function useAi(editor: Editor, settings: AiSettings) {
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const counter = useRef(0);
  const latest = useRef({ editor, settings, messages });
  latest.current = { editor, settings, messages };

  const applyProposal = useCallback((proposal: Proposal) => {
    const resolved = new Set(proposal.commentIds);
    latest.current.editor.changePage((page) => {
      const next = applyOperations(page, proposal.operations, lookupShape).page;
      if (resolved.size === 0 || !next.comments) return next;
      return { ...next, comments: next.comments.map((c) => (resolved.has(c.id) ? { ...c, resolved: true, reply: "Applied by the AI agent" } : c)) };
    });
    latest.current.editor.select([]);
  }, []);

  const setProposalState = useCallback((id: number, state: Proposal["state"]) => {
    setMessages((list) => list.map((m) => (m.id === id && m.proposal ? { ...m, proposal: { ...m.proposal, state } } : m)));
  }, []);

  const apply = useCallback(
    (id: number) => {
      const message = latest.current.messages.find((m) => m.id === id);
      if (!message?.proposal || message.proposal.state !== "pending") return;
      applyProposal(message.proposal);
      setProposalState(id, "applied");
    },
    [applyProposal, setProposalState],
  );

  const discard = useCallback((id: number) => setProposalState(id, "discarded"), [setProposalState]);

  const send = useCallback(
    async (text: string, options: { commentIds?: string[]; shown?: string } = {}) => {
      const request = text.trim();
      if (!request || abort.current) return;
      const { editor: ed, settings: s, messages: earlier } = latest.current;
      const push = (message: Omit<AiMessage, "id">) => setMessages((list) => [...list, { ...message, id: ++counter.current }]);
      push({ role: "user", text: options.shown ?? request });

      const history: ChatMessage[] = earlier
        .filter((m) => m.role !== "error" && m.text.trim() !== "")
        .slice(-HISTORY)
        .map((m) => ({ role: m.role === "user" ? "user" : "assistant", content: m.text }));
      const selected = ed.selection.length > 0 ? `\nSelected ids: ${ed.selection.join(", ")}` : "";
      const controller = new AbortController();
      abort.current = controller;
      setBusy(true);
      try {
        const conversation: ChatMessage[] = [
          { role: "system", content: systemPrompt(AI_CATALOGUE) },
          ...history,
          { role: "user", content: `Current page:\n${describePage(ed.page)}${selected}\n\nRequest: ${request}` },
        ];
        let answer = await chat(s, conversation, controller.signal);
        let limit = s.maxTokens;
        if (answer.truncated && limit > 0 && limit < RETRY_TOKENS) {
          // Large pages need long answers, e.g. to tidy every shape: ask once more with room for it.
          limit = Math.min(RETRY_TOKENS, Math.max(16384, limit * 4));
          try {
            answer = await chat(s, conversation, controller.signal, limit);
          } catch (e) {
            if (controller.signal.aborted) throw e;
            // The endpoint may refuse a larger limit; keep the first answer.
            limit = s.maxTokens;
          }
        }
        const reply = parseAiReply(answer.text);
        const cutOff = answer.truncated || reply.partial === true;
        // Work out the changes against the page as it is now.
        const preview = applyOperations(latest.current.editor.page, reply.operations, lookupShape);
        let text = reply.reply || (preview.changes.length > 0 ? "Here is what I suggest." : "(The answer was empty.)");
        if (cutOff) {
          const where = limit > 0 ? ` at the ${limit.toLocaleString()} token limit` : " by the endpoint";
          text +=
            preview.changes.length > 0
              ? `\n\nThe answer was cut off${where}, so these are only the changes it finished. Check them before you apply them, or ask for less at a time. You can raise Max tokens in AI settings.`
              : `\n\nThe answer was cut off${where} before any change was complete. Ask for less at a time, or raise Max tokens in AI settings.`;
        }
        const message: Omit<AiMessage, "id"> = { role: "assistant", text };
        if (preview.changes.length > 0 || preview.skipped.length > 0) {
          const proposal: Proposal = {
            operations: reply.operations,
            changes: preview.changes,
            skipped: preview.skipped,
            // An incomplete answer always waits for Apply.
            state: preview.changes.length === 0 ? "discarded" : s.askFirst || cutOff ? "pending" : "applied",
            commentIds: options.commentIds ?? [],
          };
          if (proposal.state === "applied") applyProposal(proposal);
          message.proposal = proposal;
        }
        push(message);
      } catch (e) {
        console.error(e);
        push({ role: "error", text: e instanceof AiError ? e.message : "Something went wrong while asking the AI agent." });
      } finally {
        abort.current = null;
        setBusy(false);
      }
    },
    [applyProposal],
  );

  const stop = useCallback(() => abort.current?.abort(), []);
  const clear = useCallback(() => {
    abort.current?.abort();
    setMessages([]);
  }, []);

  return { messages, busy, send, stop, clear, apply, discard };
}

export type Ai = ReturnType<typeof useAi>;
