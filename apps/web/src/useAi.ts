/** The conversation with the AI agent and the changes it proposes. */
import { useCallback, useRef, useState } from "react";
import { applyOperations, describePage, parseAiReply, repairRequest, reviewRequest, systemPrompt, type AiChange, type AiOperation, type AiReply, type DiagramPage, type ShapeLookup } from "@openvisio/core";
import { AiError, chat, type AiSettings, type ChatMessage } from "./ai.js";
import { AI_CATALOGUE, findAiShape } from "./shapes.js";
import type { Editor } from "./store.js";
import { pagePicture } from "./aiImages.js";

export interface Proposal {
  operations: AiOperation[];
  changes: AiChange[];
  skipped: string[];
  state: "pending" | "applied" | "discarded";
  /** Review comments this proposal answers; they are resolved when it is applied. */
  commentIds: string[];
  /** The page the agent was looking at; the changes go there even if another page is open now. */
  pageId: string;
  /** What the person asked for, so the result can be checked against it. */
  request: string;
  /** Suggested by the agent's own check of earlier changes; applying it is not checked again. */
  followUp?: boolean;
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
  /** The agent's review of changes it made. */
  check?: boolean;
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
  // Say what became of the answer, so the model does not take changes that were never made as done.
  const outcome = !p
    ? ""
    : p.state === "applied"
      ? " [Applied to the page.]"
      : p.state === "pending"
        ? " [Not applied yet: the person has not pressed Apply.]"
        : p.changes.length === 0
          ? " [Nothing in it could be applied.]"
          : " [Not applied: the person discarded it.]";
  return JSON.stringify({ reply: `${m.reply ?? m.text}${outcome}`, operations });
}

/**
 * Send a conversation and read the answer: ask again with more room when it
 * was cut off, and once more for the JSON when the model answered in words.
 */
async function ask(s: AiSettings, conversation: ChatMessage[], signal: AbortSignal, wantsChanges: boolean): Promise<{ reply: AiReply; cutOff: boolean; limit: number }> {
  let answer = await chat(s, conversation, signal);
  let limit = s.maxTokens;
  if (answer.truncated && limit > 0 && limit < RETRY_TOKENS) {
    // Large pages need long answers, e.g. to tidy every shape: ask once more with room for it.
    limit = Math.min(RETRY_TOKENS, Math.max(16384, limit * 4));
    try {
      answer = await chat(s, conversation, signal, limit);
    } catch (e) {
      if (signal.aborted) throw e;
      // The endpoint may refuse a larger limit; keep the first answer.
      limit = s.maxTokens;
    }
  }
  let reply = parseAiReply(answer.text);
  if (reply.prose && !answer.truncated && wantsChanges) {
    // Models sometimes describe changes in words without sending them; ask once for the JSON.
    const again = await chat(s, [...conversation, { role: "assistant", content: answer.text }, { role: "user", content: JSON_NUDGE }], signal, limit);
    const second = parseAiReply(again.text);
    if (!second.prose) (answer = again), (reply = second);
  }
  return { reply, cutOff: answer.truncated || reply.partial === true, limit };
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

  /** Apply a proposal to its page; returns the page before and after, or nothing if the page is gone. */
  const applyProposal = useCallback((proposal: Proposal): { before: DiagramPage; after: DiagramPage; changes: AiChange[]; skipped: string[] } | undefined => {
    const resolved = new Set(proposal.commentIds);
    const before = latest.current.editor.diagram.pages.find((p) => p.id === proposal.pageId);
    if (!before) return undefined;
    const result = applyOperations(before, proposal.operations, lookupShape);
    let after = result.page;
    if (resolved.size > 0 && after.comments) {
      after = { ...after, comments: after.comments.map((c) => (resolved.has(c.id) ? { ...c, resolved: true, reply: "Applied by the AI agent" } : c)) };
    }
    if (after !== before) latest.current.editor.changeDiagram((diagram) => ({ ...diagram, pages: diagram.pages.map((p) => (p.id === proposal.pageId ? after : p)) }));
    latest.current.editor.select([]);
    return { before, after, changes: result.changes, skipped: result.skipped };
  }, []);

  const [checking, setChecking] = useState(false);
  /**
   * After changes are applied, ask the model to review the result against the
   * request, with automatic layout checks, and offer any fixes it suggests.
   */
  const check = async (request: string, result: { before: DiagramPage; after: DiagramPage; changes: AiChange[]; skipped: string[] }) => {
    const s = latest.current.settings;
    if (!s.selfCheck || abort.current || result.changes.length === 0) return;
    const push = (message: Omit<AiMessage, "id">) => setMessages((list) => [...list, { ...message, id: ++counter.current }]);
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    setChecking(true);
    try {
      const review = reviewRequest(request, result.changes, result.before, result.after, result.skipped);
      const picture = s.checkWithPicture ? await pagePicture(result.after) : undefined;
      const conversation = (withPicture: boolean): ChatMessage[] => [
        { role: "system", content: systemPrompt(AI_CATALOGUE) },
        {
          role: "user",
          content: withPicture && picture ? withImages(`${review}\n\nA picture of the page as it looks now is attached. Use it to judge the layout.`, [picture]) : review,
        },
      ];
      let answer: Awaited<ReturnType<typeof ask>>;
      try {
        answer = await ask(s, conversation(true), controller.signal, true);
      } catch (e) {
        // A model that cannot see images still checks from the page description.
        if (!(picture && e instanceof AiError && /accept images/.test(e.message))) throw e;
        answer = await ask(s, conversation(false), controller.signal, true);
      }
      const { reply, cutOff } = answer;
      const current = latest.current.editor.diagram.pages.find((p) => p.id === result.after.id);
      if (!current) return;
      const preview = applyOperations(current, reply.operations, lookupShape);
      const verdict = reply.reply.trim() || (preview.changes.length > 0 ? "The result can be improved." : "Looks good.");
      const message: Omit<AiMessage, "id"> = { role: "assistant", text: `Self-check: ${verdict}`, reply: reply.reply, check: true };
      if (preview.changes.length > 0) {
        message.text += cutOff ? "\n\nThe check was cut off, so only part of the fix is shown." : "\n\nApply the fix below if you agree.";
        message.proposal = { operations: reply.operations, changes: preview.changes, skipped: preview.skipped, state: "pending", commentIds: [], pageId: current.id, request, followUp: true };
      }
      push(message);
    } catch (e) {
      // A check that fails is not worth an error in the chat unless the person stopped it.
      if (!(e instanceof AiError && e.message === "Stopped.")) console.error(e);
    } finally {
      abort.current = null;
      setBusy(false);
      setChecking(false);
    }
  };
  const checkRef = useRef(check);
  checkRef.current = check;

  const setProposalState = useCallback((id: number, state: Proposal["state"]) => {
    setMessages((list) => list.map((m) => (m.id === id && m.proposal ? { ...m, proposal: { ...m.proposal, state } } : m)));
  }, []);

  const apply = useCallback(
    (id: number) => {
      const message = latest.current.messages.find((m) => m.id === id);
      if (!message?.proposal || message.proposal.state !== "pending") return;
      const result = applyProposal(message.proposal);
      setProposalState(id, "applied");
      if (result && !message.proposal.followUp) void checkRef.current(message.proposal.request, result);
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
      let applied: ReturnType<typeof applyProposal>;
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
        const wantsChanges = !/Do not change anything/.test(request);
        let { reply, cutOff, limit } = await ask(s, conversation, controller.signal, wantsChanges);
        // Work out the changes against the page as it is now.
        const pageNow = () => {
          const page = latest.current.editor.diagram.pages.find((p) => p.id === pageId);
          if (!page) throw new AiError("The page this request was about is gone, so the answer was not used.");
          return page;
        };
        let preview = applyOperations(pageNow(), reply.operations, lookupShape);
        const problems = (r: AiReply, p: typeof preview) => [...(r.rejected ?? []), ...p.skipped];
        let repaired = 0;
        const first = problems(reply, preview);
        if (s.autoRepair !== false && first.length > 0 && !cutOff && !reply.prose && wantsChanges) {
          // Tell the model exactly what could not be used, once, and take its corrected answer if it is better.
          try {
            const answered = JSON.stringify({ reply: reply.reply, operations: reply.operations });
            const again = await ask(s, [...conversation, { role: "assistant", content: answered }, { role: "user", content: repairRequest(first) }], controller.signal, true);
            const next = applyOperations(pageNow(), again.reply.operations, lookupShape);
            if (!again.reply.prose && !again.cutOff && next.changes.length > 0 && problems(again.reply, next).length < first.length) {
              repaired = first.length - problems(again.reply, next).length;
              ({ reply, cutOff, limit } = again);
              preview = next;
            }
          } catch (e) {
            if (controller.signal.aborted) throw e;
            // The first answer still stands.
          }
        }
        let text = reply.reply || (preview.changes.length > 0 ? "Here is what I suggest." : "(The answer was empty.)");
        if (repaired > 0) text += `\n\n(The agent's first answer had ${repaired === 1 ? "a change" : `${repaired} changes`} that could not be used; it corrected ${repaired === 1 ? "it" : "them"}.)`;
        if (reply.prose && wantsChanges) text += "\n\nNothing on the page was changed: the agent answered in words only, without a list of changes. Try asking again, more specifically.";
        if (cutOff) {
          const where = limit > 0 ? ` at the ${limit.toLocaleString()} token limit` : " by the endpoint";
          text +=
            preview.changes.length > 0
              ? `\n\nThe answer was cut off${where}, so these are only the changes it finished. Check them before you apply them, or ask for less at a time. You can raise Max tokens in AI settings.`
              : `\n\nThe answer was cut off${where} before any change was complete. Ask for less at a time, or raise Max tokens in AI settings.`;
        }
        const message: Omit<AiMessage, "id"> = { role: "assistant", text, reply: reply.reply };
        const notUsed = problems(reply, preview);
        if (preview.changes.length > 0 || notUsed.length > 0) {
          const proposal: Proposal = {
            operations: reply.operations,
            changes: preview.changes,
            skipped: notUsed,
            // An incomplete answer always waits for Apply.
            state: preview.changes.length === 0 ? "discarded" : s.askFirst || cutOff ? "pending" : "applied",
            commentIds: options.commentIds ?? [],
            pageId,
            request,
          };
          if (proposal.state === "applied") applied = applyProposal(proposal);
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
      if (applied) void checkRef.current(request, applied);
    },
    [applyProposal],
  );

  const stop = useCallback(() => abort.current?.abort(), []);
  const clear = useCallback(() => {
    abort.current?.abort();
    setMessages([]);
  }, []);

  return { messages, busy, checking, send, stop, clear, apply, discard };
}

export type Ai = ReturnType<typeof useAi>;
