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
  /** The page the agent was looking at; the changes go there even if another page is open now. */
  pageId: string;
}

export interface AiMessage {
  id: number;
  role: "user" | "assistant" | "error";
  text: string;
  /** What was actually sent, when the chat shows a short label such as “Tidy layout”. */
  prompt?: string;
  /** The model's own reply, without notes the app added for the person. */
  reply?: string;
  /** Images the person attached, as data: URLs. */
  images?: string[];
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

/**
 * A turn as the model sees it again later. Earlier answers are replayed in
 * the JSON form the model must answer in, with the operations they carried,
 * so the history never shows it a prose way of "making" changes to copy.
 */
function historyText(m: AiMessage): string {
  if (m.role === "user") {
    const text = m.prompt ?? m.text;
    // Earlier images are not sent again, to keep requests small; the model is told they were there.
    const n = m.images?.length ?? 0;
    return n > 0 ? `${text}\n[The person attached ${n === 1 ? "an image" : `${n} images`} to this message.]` : text;
  }
  const p = m.proposal;
  let budget = HISTORY_ITEMS;
  const operations = !p || p.state === "discarded"
    ? []
    : p.operations.flatMap((op): unknown[] => {
        if (budget <= 0) return [];
        if (op.op !== "move") return budget--, [op];
        const items = op.items.slice(0, budget);
        budget -= items.length;
        return [{ op: "move", items: items.map((i) => [i.id, Math.round(i.x), Math.round(i.y)]) }];
      });
  return JSON.stringify({ reply: m.reply ?? m.text, operations });
}

/** A message's content: text alone, or text followed by the attached images. */
function withImages(text: string, images: string[]): ChatMessage["content"] {
  if (images.length === 0) return text;
  return [{ type: "text", text }, ...images.map((url) => ({ type: "image_url" as const, image_url: { url } }))];
}

/** How many operations (or moved shapes) of an earlier answer are replayed. */
const HISTORY_ITEMS = 60;
/** Sent when a model answers in prose: one more chance to give the changes it described. */
const JSON_NUDGE =
  'Your answer had no JSON, so nothing on the page changed. Answer again with only the JSON object {"reply": ..., "operations": [...]} as the system message says, with the operations for any change you described. If no change is needed, give an empty operations list.';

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
    latest.current.editor.changeDiagram((diagram) => {
      const page = diagram.pages.find((p) => p.id === proposal.pageId);
      if (!page) return diagram;
      let next = applyOperations(page, proposal.operations, lookupShape).page;
      if (resolved.size > 0 && next.comments) {
        next = { ...next, comments: next.comments.map((c) => (resolved.has(c.id) ? { ...c, resolved: true, reply: "Applied by the AI agent" } : c)) };
      }
      return next === page ? diagram : { ...diagram, pages: diagram.pages.map((p) => (p === page ? next : p)) };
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
    async (text: string, options: { commentIds?: string[]; shown?: string; images?: string[] } = {}) => {
      const images = options.images ?? [];
      const request = text.trim() || (images.length > 0 ? "Look at the attached image." : "");
      if (!request || abort.current) return;
      const { editor: ed, settings: s, messages: earlier } = latest.current;
      const push = (message: Omit<AiMessage, "id">) => setMessages((list) => [...list, { ...message, id: ++counter.current }]);
      const shown: Omit<AiMessage, "id"> = options.shown ? { role: "user", text: options.shown, prompt: request } : { role: "user", text: text.trim() || request };
      if (images.length > 0) shown.images = images;
      push(shown);

      const history: ChatMessage[] = earlier
        .filter((m) => m.role !== "error" && (m.text.trim() !== "" || (m.images?.length ?? 0) > 0))
        .slice(-HISTORY)
        .map((m) => ({ role: m.role === "user" ? "user" : "assistant", content: historyText(m) }));
      const selected = ed.selection.length > 0 ? `\nSelected ids: ${ed.selection.join(", ")}` : "";
      const controller = new AbortController();
      abort.current = controller;
      setBusy(true);
      try {
        const conversation: ChatMessage[] = [
          { role: "system", content: systemPrompt(AI_CATALOGUE) },
          ...history,
          {
            role: "user",
            content: withImages(`Current page:\n${describePage(ed.page)}${selected}\n\nRequest: ${request}`, images),
          },
        ];
        const pageId = ed.page.id;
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
        let reply = parseAiReply(answer.text);
        if (reply.prose && !answer.truncated && !/Do not change anything/.test(request)) {
          // Models sometimes describe changes in words without sending them; ask once for the JSON.
          const again = await chat(s, [...conversation, { role: "assistant", content: answer.text }, { role: "user", content: JSON_NUDGE }], controller.signal, limit);
          const second = parseAiReply(again.text);
          if (!second.prose) (answer = again), (reply = second);
        }
        const cutOff = answer.truncated || reply.partial === true;
        // Work out the changes against the page as it is now.
        const current = latest.current.editor.diagram.pages.find((p) => p.id === pageId);
        if (!current) throw new AiError("The page this request was about is gone, so the answer was not used.");
        const preview = applyOperations(current, reply.operations, lookupShape);
        let text = reply.reply || (preview.changes.length > 0 ? "Here is what I suggest." : "(The answer was empty.)");
        if (reply.prose && !/Do not change anything/.test(request)) text += "\n\nNothing on the page was changed: the agent answered in words only, without a list of changes. Try asking again, more specifically.";
        if (cutOff) {
          const where = limit > 0 ? ` at the ${limit.toLocaleString()} token limit` : " by the endpoint";
          text +=
            preview.changes.length > 0
              ? `\n\nThe answer was cut off${where}, so these are only the changes it finished. Check them before you apply them, or ask for less at a time. You can raise Max tokens in AI settings.`
              : `\n\nThe answer was cut off${where} before any change was complete. Ask for less at a time, or raise Max tokens in AI settings.`;
        }
        const message: Omit<AiMessage, "id"> = { role: "assistant", text, reply: reply.reply };
        if (preview.changes.length > 0 || preview.skipped.length > 0) {
          const proposal: Proposal = {
            operations: reply.operations,
            changes: preview.changes,
            skipped: preview.skipped,
            // An incomplete answer always waits for Apply.
            state: preview.changes.length === 0 ? "discarded" : s.askFirst || cutOff ? "pending" : "applied",
            commentIds: options.commentIds ?? [],
            pageId,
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
