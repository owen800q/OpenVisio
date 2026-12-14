import { flushSync } from "react-dom";
import type { Diagram, DiagramPage } from "@openvisio/core";
import { pagePicture } from "../aiImages.js";
import { needsReview, type Preview } from "../aiPreview.js";
import { buildVsdx, download } from "../files.js";
import { lookupShape } from "../useAi.js";
import type { Editor } from "../store.js";
import { checkWrite, inspect, plan, reverseEdit, type Access, type Args, type Edit, type LiveView } from "./drawing.js";

export function secret(bytes = 32) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (n) => n.toString(16).padStart(2, "0")).join("");
}
export interface Options { token: string; access: Access; workspaceKey: string; folder: string }
export interface Question { preview?: Preview; action?: string; resolve: (choice: boolean | Preview) => void }
interface Host {
  current(): LiveView & { editor: Editor; busy: boolean };
  status(text: string): void;
  notice(text: string): void;
  saved(text: string): void;
  question(question: Question | null): void;
}

export function connect(options: Options, host: Host) {
  const { token, access, workspaceKey, folder } = options;
  const url = new URL("./api/mcp/live", location.href);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const history: Edit[] = [];
  let stopped = false;
  let socket: WebSocket;
  let reconnect: number | undefined;
  let delay = 1000;
  let pending: Question | undefined;
  let timer: number | undefined;
  let lastSaved: Diagram | undefined;
  let lastPath = "";
  let writes = Promise.resolve();
  const abort = new AbortController();

  async function save(view: LiveView) {
    if (stopped) throw new Error("Disconnected.");
    if (lastSaved === view.diagram) {
      host.saved(lastPath);
      return lastPath;
    }
    const bytes = await buildVsdx(view.diagram, view.fileName);
    if (stopped || host.current().diagram !== view.diagram) throw new Error("Drawing changed during export. Try again.");
    if (!workspaceKey) {
      download(bytes, view.fileName.replace(/\.vsdx$/i, "") + ".vsdx");
      return "Download requested in the paired browser.";
    }
    const res = await fetch("./api/mcp/workspace/" + folder, {
      method: "POST", headers: { Authorization: "Bearer " + workspaceKey },
      body: bytes as BodyInit, signal: abort.signal,
    });
    if (!res.ok) throw new Error(res.status === 403 ? "Workspace key rejected." : "Workspace save failed (" + res.status + ").");
    const data = await res.json() as { file: string };
    lastSaved = view.diagram;
    lastPath = data.file;
    if (!stopped && host.current().diagram === view.diagram) host.saved(lastPath);
    return lastPath;
  }

  function enqueue(view: LiveView) {
    const result = writes.then(() => save(view));
    writes = result.then(() => {}, () => {});
    return result;
  }
  function changed() {
    if (!workspaceKey || stopped) return;
    host.saved("Saving…");
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      const view = host.current();
      void enqueue(view).catch((err) => {
        if (!stopped && host.current().diagram === view.diagram) {
          host.saved("Save failed");
          host.notice(String(err));
        }
      });
    }, 1400);
  }

  function ask(question: Omit<Question, "resolve">) {
    return new Promise<boolean | Preview>((resolve) => {
      const timeout = window.setTimeout(() => pending?.resolve(false), 60000);
      pending = { ...question, resolve(choice) {
        window.clearTimeout(timeout);
        pending = undefined;
        host.question(null);
        resolve(choice);
      } };
      host.question(pending);
    });
  }

  async function invoke(ws: WebSocket, name: string, args: Args) {
    const view = host.current();
    const { page, revision } = view;
    if (name === "get_screenshot") {
      const image = await pagePicture({ ...page, comments: [] });
      if (!image) throw new Error("Could not render the page.");
      return { image: image.split(",")[1] };
    }
    if (!["apply_operations", "auto_layout", "undo", "save_vsdx"].includes(name))
      return { result: inspect(view, name, args, lookupShape) };

    function writable() {
      if (stopped || ws !== socket || ws.readyState !== WebSocket.OPEN) throw new Error("Disconnected.");
      const now = host.current();
      if (now.busy) throw new Error("Finish editing in the browser first.");
      checkWrite(now, access, args);
      if (now.page !== page || now.revision !== revision) throw new Error("Stale page. Read the drawing again.");
    }
    writable();
    if (name === "save_vsdx") {
      if (!workspaceKey && !await ask({ action: "Download a VSDX copy of this drawing?" })) throw new Error("Download declined.");
      writable();
      return { result: { revision, saved: await enqueue(view) } };
    }

    let after: DiagramPage;
    const index = history.map((edit) => edit.after.id).lastIndexOf(page.id);
    let summary: string[] = [];
    if (name === "undo") {
      if (index < 0) throw new Error("No Claude edit to undo on this page.");
      after = reverseEdit(page, history[index]!);
      if (!await ask({ action: "Undo the last Claude Code edit on this page?" })) throw new Error("Undo declined.");
    } else {
      if (name === "auto_layout") {
        if (args.direction !== "right" && args.direction !== "down") throw new Error("Choose right or down.");
        if (args.ids !== undefined && (!Array.isArray(args.ids) || args.ids.length < 2 || args.ids.some((id) => typeof id !== "string" || !id)))
          throw new Error("Supply at least two valid shape ids.");
        args = { ...args, operations: [{ op: "layout", direction: args.direction, ids: args.ids }] };
      }
      let preview = plan(view, args, lookupShape);
      if (preview.skipped.length) throw new Error("No changes applied. " + preview.skipped.join(" "));
      if (!preview.changes.length) return { result: { revision, changes: [] } };
      if (access === "review" || needsReview(preview, false)) {
        const approved = await ask({ preview });
        if (!approved) throw new Error("Browser review declined or timed out.");
        if (approved !== true) preview = approved;
      }
      after = preview.page;
      summary = preview.changes.map((c) => c.text);
    }
    writable();
    // Share the regular immutable editor transaction, including Yjs and Undo.
    flushSync(() => view.editor.changeDiagram((diagram) =>
      diagram !== view.diagram ? diagram : { ...diagram, pages: diagram.pages.map((p) => p === page ? after : p) }));
    const now = host.current();
    if (now.page !== after) throw new Error("Drawing changed. Read it again.");
    if (name === "undo") history.splice(index, 1);
    else {
      history.push({ before: page, after });
      if (history.length > 25) history.shift();
    }
    const ids = new Set([...after.nodes, ...after.edges].map((item) => item.id));
    now.editor.select(now.selection.filter((id) => ids.has(id)));
    host.notice(name === "undo" ? "Claude Code edit undone" : "Claude Code applied " + summary.length + " changes");
    return { result: { revision: now.revision, changes: summary, undone: name === "undo" } };
  }

  function start() {
    const ws = socket = new WebSocket(url);
    ws.onopen = () => ws.send(JSON.stringify({ token, edit: access !== "read" }));
    ws.onmessage = async (event) => {
      if (stopped || ws !== socket) return;
      const { ready, id, name, args } = JSON.parse(event.data);
      if (ready) { delay = 1000; host.status("Connected"); return; }
      let response;
      try { response = await invoke(ws, name, args ?? {}); }
      catch (err) { response = { error: err instanceof Error ? err.message : "Drawing request failed." }; }
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id, ...response }));
    };
    ws.onclose = () => {
      pending?.resolve(false);
      if (stopped) return;
      host.status("Reconnecting");
      reconnect = window.setTimeout(start, delay);
      delay = Math.min(delay * 2, 15000);
    };
  }
  start();
  return { changed, stop() {
    stopped = true;
    abort.abort();
    window.clearTimeout(timer);
    window.clearTimeout(reconnect);
    pending?.resolve(false);
    socket.close();
    history.length = 0;
  } };
}
