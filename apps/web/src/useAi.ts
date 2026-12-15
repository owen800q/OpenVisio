/** The conversation with the AI agent and the changes it proposes. */
import { useCallback, useEffect, useRef, useState } from "react";
import { editGroup, recentGroups, type EditGroup } from "./agentMemory.js";
import { runTools, TOOL_PROMPT } from "./agentTools.js";
import { flushSync } from "react-dom";
import { addressedComments, approvedPage, betterRepair, needsReview, simulate, type Preview } from "./aiPreview.js";
import { describePage, followWaypoints, parseAiReply, repairRequest, reviewRequest, systemPrompt, type AiChange, type AiOperation, type AiReply, type DiagramPage, type ShapeLookup } from "@openvisio/core";
import { AiError, chat, type AiSettings, type ChatMessage } from "./ai.js";
import { AI_CATALOGUE, findAiShape } from "./shapes.js";
import type { Editor } from "./store.js";
import { pagePicture } from "./aiImages.js";

export interface Proposal {
  operations: AiOperation[];
  changes: AiChange[];
  skipped: string[];
  warnings: string[];
  preview?: Preview;
  group?: EditGroup;
  partial?: boolean;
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
  pageId?: string;
  tools?: string[];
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
      ? p.partial
        ? " [Only the listed subset was applied.]"
        : p.skipped.length ? " [Applied only the available changes. Some edits were skipped.]" : " [Applied to the page.]"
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
interface ToolContext {
  page: DiagramPage;
  selected: string[];
  check(): void;
  report(name: string): void;
}

async function ask(s: AiSettings, conversation: ChatMessage[], signal: AbortSignal, wantsChanges: boolean, context?: ToolContext): Promise<{ reply: AiReply; cutOff: boolean; limit: number }> {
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
  if (context) answer = await runTools(answer, conversation, context.page, context.selected, lookupShape,
    (turns) => chat(s, turns, signal, limit), context.check, context.report, s.previewPictures ? pagePicture : undefined);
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

export function useAi(editor: Editor, settings: AiSettings, readOnly = false) {
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [tool, setTool] = useState("");
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const counter = useRef(0);
  const latest = useRef({ editor, settings, messages, readOnly });
  latest.current = { editor, settings, messages, readOnly };

  useEffect(() => {
    abort.current?.abort();
    setMessages([]);
  }, [editor.documentVersion]);

  /** Commit only the exact simulation the user reviewed. Check again in the
   * state updater in case a collaboration update was already queued. */
  const applyProposal = useCallback((proposal: Proposal) => {
    const { editor: ed, readOnly } = latest.current;
    const preview = proposal.preview;
    if (readOnly || !preview) return;
    const before = ed.diagram.pages.find((p) => p.id === proposal.pageId);
    const approved = approvedPage(before, preview, proposal.commentIds);
    if (!before || !approved) return;
    const after = followWaypoints(before, approved);
    flushSync(() => ed.changeDiagram((diagram) => {
      if (!diagram.pages.includes(before)) return diagram;
      return { ...diagram, pages: diagram.pages.map((p) => p === before ? after : p) };
    }));
    if (!latest.current.editor.diagram.pages.includes(after)) return;
    if (ed.page === before) ed.select([]);
    return { before, after, changes: preview.changes, skipped: preview.skipped };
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
      if (current !== result.after || controller.signal.aborted) return;
      const preview = simulate(current, reply, lookupShape);
      const verdict = reply.reply.trim() || (preview.changes.length > 0 ? "The result can be improved." : "Looks good.");
      const message: Omit<AiMessage, "id"> = { role: "assistant", pageId: current.id, text: `Self-check: ${verdict}`, reply: reply.reply, check: true };
      if (preview.changes.length > 0) {
        message.text += cutOff ? "\n\nThe check was cut off, so only part of the fix is shown." : "\n\nApply the fix below if you agree.";
        message.proposal = { operations: preview.changedOperations, changes: preview.changes, skipped: preview.skipped, warnings: [...preview.layout, ...preview.risks], preview, state: "pending", commentIds: [], pageId: current.id, request, followUp: true };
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
    setMessages((list) => list.map((m) => (m.id === id && m.proposal ? { ...m, proposal: { ...m.proposal, state, preview: undefined } } : m)));
  }, []);

  const apply = useCallback(
    (id: number, selection?: Preview) => {
      const message = latest.current.messages.find((m) => m.id === id);
      if (!message?.proposal || message.proposal.state !== "pending") return;
      const original = message.proposal;
      if (selection && (selection.before !== original.preview?.before || selection.skipped.length || !selection.changes.length)) return;
      const chosen = selection ? {
        ...original, preview: selection, operations: selection.changedOperations, changes: selection.changes,
        skipped: [], warnings: [...selection.layout, ...selection.risks], commentIds: [], partial: true,
      } : original;
      const result = applyProposal(chosen);
      if (!result) {
        setProposalState(id, "discarded");
        setMessages((list) => [...list, { role: "error", id: ++counter.current, text: "The page changed or is unavailable. Nothing was applied. Ask again for an updated preview." }]);
        return;
      }
      const group = editGroup(result.before, result.after);
      setMessages((list) => list.map((m) => m.id === id
        ? { ...m, proposal: { ...chosen, state: "applied", preview: undefined, group } } : m));
      if (!chosen.followUp && !chosen.partial) void checkRef.current(chosen.request, result);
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
      shown.pageId = ed.page.id;
      push(shown);

      const history: ChatMessage[] = earlier
        .filter((m) => m.pageId === ed.page.id && m.role !== "error" && (m.text.trim() !== "" || (m.images?.length ?? 0) > 0))
        .slice(-HISTORY)
        .map((m) => ({ role: m.role === "user" ? "user" : "assistant", content: historyText(m) }));
      const memory = recentGroups(ed.page, earlier.flatMap((m) =>
        m.pageId === ed.page.id && m.proposal?.state === "applied" && m.proposal.group ? [m.proposal.group] : []));
      const selected = ed.selection.length > 0 ? `\nSelected ids: ${ed.selection.join(", ")}` : "";
      const controller = new AbortController();
      abort.current = controller;
      setBusy(true);
      let applied: ReturnType<typeof applyProposal>;
      try {
        const visual = s.previewPictures ? '\nOn one simulate call, set "pictures":true to also see before and draft images.' : "";
        const conversation: ChatMessage[] = [
          { role: "system", content: systemPrompt(AI_CATALOGUE) + (s.diagramTools ? TOOL_PROMPT + visual : "") },
          ...history,
          {
            role: "user",
            content: withImages(`Current page:\n${describePage(ed.page)}${selected}${memory}\n\nRequest: ${request}`, images),
          },
        ];
        const pageId = ed.page.id;
        const wantsChanges = !/do not change anything/i.test(request);
        const ensureCurrent = () => {
          if (controller.signal.aborted) throw new AiError("Stopped.");
          if (!latest.current.editor.diagram.pages.includes(ed.page))
            throw new AiError("The page changed while the agent was working. Nothing was applied. Ask again to use the latest page.");
        };
        const tools: string[] = [];
        const context = s.diagramTools ? {
          page: ed.page, selected: ed.selection, check: ensureCurrent,
          report(name: string) { tools.push(name); setTool(name); },
        } : undefined;
        const { reply: initial, cutOff, limit } = await ask(s, conversation, controller.signal, wantsChanges, context);
        setTool("");
        // The built-in Review and Explain actions cannot mutate the drawing,
        // even if an endpoint ignores the instruction to return no operations.
        let reply = wantsChanges ? initial : { ...initial, operations: [], rejected: [] };
        ensureCurrent();
        let preview = simulate(ed.page, reply, lookupShape, ed.selection);
        let repaired = false;
        // Two additional calls at most. Keep the original preview on a
        // refusal, truncation, dropped edit, or failure to improve.
        for (let attempt = 0; attempt < 2 && s.autoRepair !== false && wantsChanges && !cutOff && !reply.prose; attempt++) {
          const problems = [...preview.skipped, ...preview.layout];
          if (!problems.length) break;
          try {
            const answered = JSON.stringify({ reply: reply.reply, operations: reply.operations });
            const answer = await chat(s, [...conversation, { role: "assistant", content: answered }, { role: "user", content: repairRequest(problems) + "\nReturn final JSON only. No tool requests." }], controller.signal, limit);
            const correction = parseAiReply(answer.text);
            if (answer.truncated || correction.partial || correction.prose) break;
            const next = simulate(ed.page, correction, lookupShape, ed.selection);
            if (!betterRepair(preview, next)) break;
            repaired = true;
            reply = correction;
            preview = next;
          } catch (e) {
            if (controller.signal.aborted) throw e;
            break;
          }
          ensureCurrent();
        }
        ensureCurrent();
        let text = reply.reply || (preview.changes.length > 0 ? "Here is what I suggest." : "(The answer was empty.)");
        if (repaired) text += "\n\nThe agent corrected problems found in the preview.";
        if (reply.prose && wantsChanges) text += "\n\nNothing on the page was changed: the agent answered in words only, without a list of changes. Try asking again, more specifically.";
        if (cutOff) {
          const where = limit > 0 ? ` at the ${limit.toLocaleString()} token limit` : " by the endpoint";
          text +=
            preview.changes.length > 0
              ? `\n\nThe answer was cut off${where}, so these are only the changes it finished. Check them before you apply them, or ask for less at a time. You can raise Max tokens in AI settings.`
              : `\n\nThe answer was cut off${where} before any change was complete. Ask for less at a time, or raise Max tokens in AI settings.`;
        }
        const message: Omit<AiMessage, "id"> = { role: "assistant", pageId, tools, text, reply: reply.reply };
        const notUsed = preview.skipped;
        if (preview.changes.length > 0 || notUsed.length > 0) {
          const proposal: Proposal = {
            operations: preview.changedOperations,
            changes: preview.changes,
            skipped: notUsed,
            warnings: [...preview.layout, ...preview.risks],
            preview: preview.changes.length ? preview : undefined,
            state: preview.changes.length === 0 ? "discarded" : s.askFirst || needsReview(preview, cutOff) || repaired ? "pending" : "applied",
            commentIds: cutOff || notUsed.length ? [] : addressedComments(ed.page, options.commentIds ?? [], reply),
            pageId,
            request,
          };
          if (options.commentIds?.length && proposal.commentIds.length < options.commentIds.length)
            message.text += "\n\nUnconfirmed review comments will stay open for you to verify.";
          if (proposal.state === "applied") {
            applied = applyProposal(proposal);
            proposal.preview = undefined;
            if (!applied) throw new AiError("The page changed or is unavailable. Nothing was applied.");
            proposal.group = editGroup(applied.before, applied.after);
          }
          message.proposal = proposal;
        }
        push(message);
      } catch (e) {
        if (controller.signal.aborted && latest.current.editor.documentVersion !== ed.documentVersion) return;
        console.error(e);
        push({ role: "error", text: e instanceof AiError ? e.message : "Something went wrong while asking the AI agent." });
      } finally {
        abort.current = null;
        setTool("");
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

  return { messages, busy, tool, checking, send, stop, clear, apply, discard };
}

export type Ai = ReturnType<typeof useAi>;
