import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  PX_PER_INCH,
  VsdxError,
  commentsRequest,
  createDiagram,
  createPage,
  duplicateItems,
  importVsdx,
  isNodeEnd,
  newId,
  openVsdx,
  removeItems,
  renderPage,
  type DiagramComment,
  type DiagramEdge,
  type DiagramNode,
  type Point,
  type VisioDocument,
} from "@openvisio/core";
import { Canvas, GRID, MAX_ZOOM, MIN_ZOOM, type EdgeDefaults, type Tool, type View } from "./Canvas.js";
import { ClaudeCode } from "./mcp/ClaudeCode.js";
import { AiPanel, QUICK_PROMPTS } from "./AiPanel.js";
import { AiSettingsDialog } from "./AiSettingsDialog.js";
import { CommentLayer, CommentsPanel, type CommentDraft } from "./Comments.js";
import { MenuBar, type Menu } from "./MenuBar.js";
import { fetchServerAi, isConfigured, loadSettings, saveSettings, type AiSettings, type ServerAi } from "./ai.js";
import { useAi } from "./useAi.js";
import { PropertiesPanel } from "./PropertiesPanel.js";
import { ShapesPanel } from "./ShapesPanel.js";
import { IMAGE_TYPES, MAX_IMAGE_BYTES, buildVsdx, download, imageSize, readAsDataUrl } from "./files.js";
import { BUILT_IN, createNode, type ShapeDef } from "./shapes.js";
import { loadCustomShapes, loadWork, saveCustomShapes, saveWork, type CustomShape } from "./storage.js";
import { useEditor } from "./store.js";
import { Avatar, JoinDialog, ShareDialog, ShareIcon } from "./ShareDialog.js";
import { PresenceLayer } from "./Presence.js";
import { loadIdentity } from "./sync/identity.js";
import { sharedIdFromUrl, useShared } from "./sync/useShared.js";

const NEW_NAME = "Drawing1.vsdx";

interface ViewerFile {
  name: string;
  doc: VisioDocument;
  pageIndex: number;
}

/** Was every shape in this file written by OpenVisio? Then it can be edited without loss. */
function isOwnFile(doc: VisioDocument): boolean {
  return doc.pages.every((p) => p.shapes.every((s) => s.sections.some((sec) => sec.n === "User" && sec.rows.some((r) => r.n === "OpenVisioType"))));
}

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable);
}

export function App() {
  const editor = useEditor();
  const { page, selection } = editor;
  const [fileName, setFileName] = useState(NEW_NAME);
  const [tool, setTool] = useState<Tool>("pan");
  const [view, setViewState] = useState<View>({ zoom: 1, x: 40, y: 40 });
  const [showGrid, setShowGrid] = useState(true);
  const [edgeDefaults, setEdgeDefaults] = useState<EdgeDefaults>({ routing: "orthogonal", dash: "solid", endArrow: true });
  const [editing, setEditing] = useState<string | null>(null);
  const [customShapes, setCustomShapes] = useState<CustomShape[]>([]);
  const [viewer, setViewer] = useState<ViewerFile | null>(null);
  const [viewerZoom, setViewerZoom] = useState(1);
  const [notice, setNotice] = useState<string | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [saved, setSaved] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [restored, setRestored] = useState(false);
  const [pointer, setPointer] = useState<Point | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const clipboard = useRef<{ nodes: DiagramNode[]; edges: DiagramEdge[]; pastes: number } | null>(null);

  // ----- shared drawings -----
  const [initialShareId] = useState(sharedIdFromUrl);
  /** False while a shared-drawing link is being opened, so the local drawing is not overwritten. */
  const [localMode, setLocalMode] = useState(initialShareId === null);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const restoreLocalRef = useRef<() => void>(() => {});
  const shared = useShared(editor, {
    initialId: initialShareId,
    fileName,
    setFileName,
    onNotice: setNotice,
    onLinkFailed: () => restoreLocalRef.current(),
  });
  const pageNames = useMemo(() => new Map(editor.diagram.pages.map((p, i) => [p.id, p.name || `Page ${i + 1}`])), [editor.diagram.pages]);

  // Someone who has joined before is not asked for their name again.
  useEffect(() => {
    const identity = loadIdentity();
    if (shared.pendingJoin && identity) shared.join(identity);
  }, [shared.pendingJoin, shared]);

  // ----- seeing each other -----
  const [typing, setTyping] = useState<string | null>(null);
  const [pointerDown, setPointerDown] = useState(false);
  const [following, setFollowing] = useState<number | null>(null);
  const followed = following === null ? undefined : shared.peers.find((p) => p.id === following);
  const ownerPeer = shared.peers.find((p) => p.owner);
  const loadingShared = shared.loading;

  // After leaving or stopping a shared drawing, the drawing on screen is kept in this browser again.
  const wasShared = useRef<string | null>(null);
  useEffect(() => {
    if (wasShared.current && !shared.id) setLocalMode(true);
    wasShared.current = shared.id;
  }, [shared.id]);

  /** Close the shared drawing before opening another one. False when the person changes their mind. */
  const leaveShared = useCallback((): boolean => {
    if (!shared.id) return true;
    if (!window.confirm("Leave the shared drawing? It stays on the server, and the link brings you back.")) return false;
    shared.leave();
    setLocalMode(true);
    return true;
  }, [shared]);

  // ----- AI agent and comments -----
  const [rightTab, setRightTab] = useState<"shape" | "comments" | "ai">("shape");
  const [aiSettings, setAiSettings] = useState<AiSettings>(loadSettings);
  // AI stays hidden until the server says this computer may use it, so it never flashes up for others.
  const [serverAi, setServerAi] = useState<ServerAi>({ allowed: false, relay: false, forward: false, hasKey: false, model: null });
  const aiAllowed = serverAi.allowed;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showPins, setShowPins] = useState(true);
  const [commentDraft, setCommentDraft] = useState<CommentDraft | null>(null);
  const [activeComment, setActiveComment] = useState<string | null>(null);
  const [aiDraft, setAiDraft] = useState<{ text: string; n: number } | null>(null);
  const ai = useAi(editor, aiSettings, shared.readOnly || viewer !== null);
  const aiReady = isConfigured(aiSettings);
  const comments = page.comments ?? [];
  const openComments = comments.filter((c) => !c.resolved).length;

  useEffect(() => {
    let cancelled = false;
    void fetchServerAi().then((server) => {
      if (cancelled) return;
      setServerAi(server);
      setAiSettings((s) => {
        // A server that brings its own key works without any set-up.
        if (server.relay && server.hasKey && !isConfigured(s)) return { ...s, useRelay: true, model: s.model || (server.model ?? "") };
        return s.useRelay && !server.relay ? { ...s, useRelay: false } : s;
      });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const updateAiSettings = useCallback((settings: AiSettings) => {
    setAiSettings(settings);
    saveSettings(settings);
  }, []);

  useEffect(() => {
    if (aiAllowed) return;
    setRightTab((tab) => (tab === "ai" ? "shape" : tab));
    setSettingsOpen(false);
    setMcpOpen(false);
  }, [aiAllowed]);

  const askAi = useCallback(
    (prompt: string, shown: string) => {
      setRightTab("ai");
      if (!aiReady) setSettingsOpen(true);
      else void ai.send(prompt, { shown });
    },
    [ai, aiReady],
  );

  const changeComments = useCallback(
    (update: (comments: DiagramComment[]) => DiagramComment[]) => editor.changePage((p) => ({ ...p, comments: update(p.comments ?? []) })),
    [editor],
  );

  const addComment = useCallback(
    (text: string, kind: DiagramComment["kind"]) => {
      if (!commentDraft) return;
      const node = commentDraft.target ? page.nodes.find((n) => n.id === commentDraft.target) : undefined;
      const comment: DiagramComment = {
        id: newId("c"),
        n: comments.reduce((max, c) => Math.max(max, c.n), 0) + 1,
        kind,
        text,
        x: Math.round(commentDraft.point[0] - (node?.x ?? 0)),
        y: Math.round(commentDraft.point[1] - (node?.y ?? 0)),
        resolved: false,
        created: Date.now(),
      };
      if (node) comment.target = node.id;
      changeComments((list) => [...list, comment]);
      setCommentDraft(null);
      setActiveComment(comment.id);
      setShowPins(true);
      setRightTab("comments");
    },
    [changeComments, commentDraft, comments, page.nodes],
  );

  const sendComments = useCallback(
    (ids: string[]) => {
      const picked = new Set(ids);
      // commentsRequest drops internal notes and resolved comments whatever was ticked.
      const request = commentsRequest(page, comments.filter((c) => picked.has(c.id)));
      if (request.ids.length === 0) return;
      setRightTab("ai");
      if (!aiReady) {
        setSettingsOpen(true);
        return;
      }
      void ai.send(request.text, { commentIds: request.ids, shown: `Apply ${request.ids.length} review ${request.ids.length === 1 ? "comment" : "comments"}` });
    },
    [ai, aiReady, comments, page],
  );

  const startCommenting = useCallback(() => {
    setTool("comment");
    setShowPins(true);
    editor.select([]);
  }, [editor]);

  // Leaving comment mode closes a half-written comment.
  useEffect(() => {
    if (tool !== "comment") setCommentDraft(null);
  }, [tool]);

  const setView = useCallback((update: (view: View) => View) => setViewState(update), []);

  // ----- view -----
  const fitView = useCallback((width: number, height: number) => {
    const stage = stageRef.current;
    if (!stage) return;
    const zoom = Math.min(1.5, Math.max(MIN_ZOOM, Math.min((stage.clientWidth - 64) / width, (stage.clientHeight - 64) / height)));
    setViewState({ zoom, x: (stage.clientWidth - width * zoom) / 2, y: (stage.clientHeight - height * zoom) / 2 });
  }, []);

  const viewerPages = useMemo(() => {
    if (!viewer) return [];
    const foreground = viewer.doc.pages.filter((p) => !p.background);
    return foreground.length > 0 ? foreground : viewer.doc.pages;
  }, [viewer]);
  const rendered = useMemo(() => {
    const viewerPage = viewer ? viewerPages[viewer.pageIndex] : undefined;
    if (!viewer || !viewerPage) return null;
    try {
      return renderPage(viewer.doc, viewerPage);
    } catch (e) {
      console.error(e);
      return null;
    }
  }, [viewer, viewerPages]);

  const fit = useCallback(() => {
    const stage = stageRef.current;
    if (viewer && rendered && stage) {
      setViewerZoom(Math.max(MIN_ZOOM, Math.min((stage.clientWidth - 48) / rendered.width, (stage.clientHeight - 100) / rendered.height)));
    } else {
      fitView(page.width, page.height);
    }
  }, [viewer, rendered, fitView, page.width, page.height]);

  const zoomBy = useCallback(
    (factor: number) => {
      if (viewer) {
        setViewerZoom((z) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z * factor)));
        return;
      }
      const stage = stageRef.current;
      const cx = (stage?.clientWidth ?? 0) / 2;
      const cy = (stage?.clientHeight ?? 0) / 2;
      setViewState((v) => {
        const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.zoom * factor));
        const k = zoom / v.zoom;
        return { zoom, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k };
      });
    },
    [viewer],
  );

  // Fit when another drawing, page or viewed file is shown.
  const pageId = page.id;
  const viewedPage = viewer ? `${viewer.name}:${viewer.pageIndex}` : "";
  useEffect(() => {
    fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId, viewedPage, restored]);

  // Tell the others where this person's pointer, selection and view are.
  const sharedId = shared.id;
  const sendPresence = shared.setPresence;
  useEffect(() => {
    if (!sharedId) return;
    const stage = stageRef.current;
    const w = stage?.clientWidth ?? 0;
    const h = stage?.clientHeight ?? 0;
    sendPresence({
      cursor: pointer,
      selection,
      editing,
      typing: editing ? (typing ?? "").slice(0, 300) : null,
      down: pointerDown,
      view: { cx: Math.round((w / 2 - view.x) / view.zoom), cy: Math.round((h / 2 - view.y) / view.zoom), zoom: view.zoom },
    });
  }, [sendPresence, sharedId, pointer, selection, editing, typing, pointerDown, view, page.id]);

  // Following someone: show their page, centred where they look, at their zoom.
  useEffect(() => {
    if (following === null) return;
    if (!followed) {
      setFollowing(null);
      return;
    }
    const index = editor.diagram.pages.findIndex((p) => p.id === followed.page);
    if (index >= 0 && index !== editor.pageIndex) editor.setPageIndex(index);
    const v = followed.state?.view;
    const stage = stageRef.current;
    if (v && stage) {
      setViewState({ zoom: v.zoom, x: stage.clientWidth / 2 - v.cx * v.zoom, y: stage.clientHeight / 2 - v.cy * v.zoom });
    }
  }, [following, followed, editor]);

  // ----- files -----
  const openBytes = useCallback(
    (name: string, bytes: Uint8Array) => {
      try {
        const doc = openVsdx(bytes);
        if (doc.pages.length === 0) throw new VsdxError("The document has no pages.");
        if (!leaveShared()) return;
        setEditing(null);
        if (isOwnFile(doc)) {
          editor.reset(importVsdx(doc));
          setFileName(name);
          setViewer(null);
        } else {
          setViewer({ name, doc, pageIndex: 0 });
        }
        setNotice(null);
      } catch (e) {
        console.error(e);
        setNotice(e instanceof VsdxError ? e.message : `File ${name} could not be read.`);
      }
    },
    [editor, leaveShared],
  );

  const openFile = useCallback(
    async (file: File) => {
      if (/\.(vsd|vss|vst)$/i.test(file.name)) {
        setNotice("Legacy binary .vsd files are not supported yet. Save the file as .vsdx in Visio.");
        return;
      }
      openBytes(file.name, new Uint8Array(await file.arrayBuffer()));
    },
    [openBytes],
  );

  const hasContent = editor.diagram.pages.some((p) => p.nodes.length > 0 || p.edges.length > 0);

  const newDrawing = useCallback(() => {
    if (shared.id) {
      if (!leaveShared()) return;
    } else if (!viewer && hasContent && !window.confirm("Start a new drawing? The current drawing will be closed. Save it first if you want to keep it.")) return;
    setViewer(null);
    setEditing(null);
    editor.reset(createDiagram());
    setFileName(NEW_NAME);
  }, [editor, hasContent, viewer, shared.id, leaveShared]);

  const save = useCallback(async () => {
    if (viewer) return;
    const base = fileName.trim().replace(/\.vsdx$/i, "") || "Drawing";
    try {
      download(await buildVsdx(editor.diagram, base), `${base}.vsdx`);
    } catch (e) {
      console.error(e);
      setNotice("The file could not be saved.");
    }
  }, [editor.diagram, fileName, viewer]);

  /** Export the current page as SVG or PNG, or every page as one PDF. */
  const exportAs = useCallback(
    async (format: "svg" | "png" | "pdf") => {
      const base = (viewer ? viewer.name.replace(/\.(vsdx|vsdm|vssx|vstx)$/i, "") : fileName.trim().replace(/\.vsdx$/i, "")) || "Drawing";
      try {
        const ex = await import("./exporting.js");
        const pages = viewer
          ? viewerPages.map((p) => ({ name: p.name, image: () => ex.viewerPageImage(viewer.doc, p) }))
          : editor.diagram.pages.map((p) => ({ name: p.name, image: () => ex.editorPageImage(p) }));
        if (format === "pdf") {
          download(await ex.pdfFile(pages.map((p) => p.image()), base), `${base}.pdf`, "application/pdf");
          return;
        }
        const index = viewer ? viewer.pageIndex : editor.pageIndex;
        const current = pages[index];
        if (!current) return;
        const name = pages.length > 1 ? `${base} - ${current.name.replace(/[\\/:*?"<>|]/g, "_")}` : base;
        const image = current.image();
        if (format === "svg") download(ex.svgFile(image), `${name}.svg`, "image/svg+xml");
        else download(await ex.pngFile(image), `${name}.png`, "image/png");
      } catch (e) {
        console.error(e);
        setNotice(`The ${format.toUpperCase()} file could not be made.`);
      }
    },
    [editor.diagram, editor.pageIndex, fileName, viewer, viewerPages],
  );

  const editCopy = useCallback(() => {
    if (!viewer) return;
    editor.reset(importVsdx(viewer.doc));
    setFileName(`${viewer.name.replace(/\.vsdx$/i, "")} (copy).vsdx`);
    setViewer(null);
  }, [editor, viewer]);

  restoreLocalRef.current = () => {
    void loadWork().then((work) => {
      if (work?.diagram?.pages?.length) {
        editor.reset(work.diagram);
        setFileName(work.name || NEW_NAME);
      }
      setLocalMode(true);
      setRestored(true);
    });
  };

  // Start-up: `?file=x.vsdx` opens a file from this server, `?d=id` a shared drawing; otherwise the last drawing comes back.
  const openBytesRef = useRef(openBytes);
  openBytesRef.current = openBytes;
  useEffect(() => {
    let cancelled = false;
    void loadCustomShapes().then((shapes) => {
      if (!cancelled) setCustomShapes(shapes);
    });
    const param = new URLSearchParams(window.location.search).get("file");
    if (param) {
      const url = new URL(param, window.location.href);
      if (url.origin !== window.location.origin) {
        setNotice("Only files on this server can be opened by link.");
        setRestored(true);
      } else {
        fetch(url)
          .then((r) => {
            if (!r.ok) throw new Error(String(r.status));
            return r.arrayBuffer();
          })
          .then((buffer) => {
            if (!cancelled) openBytesRef.current(url.pathname.split("/").pop() || "document.vsdx", new Uint8Array(buffer));
          })
          .catch(() => {
            if (!cancelled) setNotice(`File ${param} could not be loaded.`);
          })
          .finally(() => {
            if (!cancelled) setRestored(true);
          });
      }
    } else if (initialShareId) {
      // The shared drawing arrives over the connection; see useShared.
      setRestored(true);
    } else {
      restoreLocalRef.current();
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the drawing in this browser so a reload does not lose it.
  useEffect(() => {
    if (!restored || !localMode || shared.id) return;
    setSaved("saving");
    const timer = setTimeout(() => {
      saveWork({ name: fileName, diagram: editor.diagram }).then(
        () => setSaved("saved"),
        () => setSaved("failed"),
      );
    }, 600);
    return () => clearTimeout(timer);
  }, [editor.diagram, fileName, restored, localMode, shared.id]);

  // ----- shapes -----
  const findShape = useCallback(
    (key: string): ShapeDef | undefined => {
      if (key.startsWith("custom-")) {
        const shape = customShapes.find((s) => `custom-${s.id}` === key);
        return shape && { key, name: shape.name, category: "My Shapes", type: "image", w: shape.w, h: shape.h, text: shape.name, style: { fill: "none", stroke: "none" }, image: shape.dataUrl };
      }
      return BUILT_IN.find((s) => s.key === key);
    },
    [customShapes],
  );

  const addShape = useCallback(
    (key: string, at: Point) => {
      const def = findShape(key);
      if (!def) return;
      const node = createNode(def, at[0], at[1]);
      editor.changePage((p) => ({ ...p, nodes: [...p.nodes, node] }));
      editor.select([node.id]);
      setTool("select");
    },
    [editor, findShape],
  );

  const placeShape = useCallback(
    (key: string) => {
      const stage = stageRef.current;
      if (!stage) return;
      const snap = (v: number) => Math.round(v / GRID) * GRID;
      let x = snap((stage.clientWidth / 2 - view.x) / view.zoom);
      let y = snap((stage.clientHeight / 2 - view.y) / view.zoom);
      // Do not stack new shapes exactly on top of each other.
      while (page.nodes.some((n) => Math.abs(n.x + n.w / 2 - x) < 2 && Math.abs(n.y + n.h / 2 - y) < 2)) {
        x += GRID * 2;
        y += GRID * 2;
      }
      addShape(key, [x, y]);
    },
    [addShape, page.nodes, view],
  );

  const uploadShapes = useCallback(
    async (files: File[]) => {
      const added: CustomShape[] = [];
      const problems: string[] = [];
      for (const file of files) {
        if (!IMAGE_TYPES.includes(file.type)) problems.push(`${file.name} is not a PNG, JPEG, GIF, WebP or SVG picture.`);
        else if (file.size > MAX_IMAGE_BYTES) problems.push(`${file.name} is larger than 2 MB.`);
        else {
          try {
            const dataUrl = await readAsDataUrl(file);
            const size = await imageSize(dataUrl);
            added.push({ id: newId("c"), name: file.name.replace(/\.[^.]+$/, "").slice(0, 24) || "Shape", dataUrl, ...size });
          } catch {
            problems.push(`${file.name} could not be read.`);
          }
        }
      }
      if (added.length > 0) {
        const next = [...customShapes, ...added];
        setCustomShapes(next);
        saveCustomShapes(next).catch(() => setNotice("Your shapes could not be stored in this browser."));
      }
      if (problems.length > 0) setNotice(problems.join(" "));
    },
    [customShapes],
  );

  const removeCustomShape = useCallback(
    (id: string) => {
      const next = customShapes.filter((s) => s.id !== id);
      setCustomShapes(next);
      void saveCustomShapes(next);
    },
    [customShapes],
  );

  // ----- edit commands -----
  const deleteSelection = useCallback(() => {
    if (selection.length === 0) return;
    editor.changePage((p) => removeItems(p, new Set(selection)));
    editor.select([]);
  }, [editor, selection]);

  const insertCopies = useCallback(
    (copy: { nodes: DiagramNode[]; edges: DiagramEdge[] }) => {
      if (copy.nodes.length + copy.edges.length === 0) return;
      editor.changePage((p) => ({ ...p, nodes: [...p.nodes, ...copy.nodes], edges: [...p.edges, ...copy.edges] }));
      editor.select([...copy.nodes.map((n) => n.id), ...copy.edges.map((e) => e.id)]);
    },
    [editor],
  );

  const duplicate = useCallback(() => insertCopies(duplicateItems(page, new Set(selection))), [insertCopies, page, selection]);

  const copy = useCallback(() => {
    if (selection.length === 0) return;
    clipboard.current = { ...duplicateItems(page, new Set(selection), 0), pastes: 0 };
  }, [page, selection]);

  const paste = useCallback(() => {
    const clip = clipboard.current;
    if (!clip) return;
    clip.pastes += 1;
    const all = new Set([...clip.nodes.map((n) => n.id), ...clip.edges.map((e) => e.id)]);
    insertCopies(duplicateItems({ ...page, nodes: clip.nodes, edges: clip.edges }, all, GRID * 2 * clip.pastes));
  }, [insertCopies, page]);

  const order = useCallback(
    (front: boolean) => {
      const ids = new Set(selection);
      editor.changePage((p) => {
        const picked = p.nodes.filter((n) => ids.has(n.id));
        const rest = p.nodes.filter((n) => !ids.has(n.id));
        return { ...p, nodes: front ? [...rest, ...picked] : [...picked, ...rest] };
      });
    },
    [editor, selection],
  );

  const nudge = useCallback(
    (dx: number, dy: number) => {
      const ids = new Set(selection);
      const shift = <T extends DiagramEdge["from"]>(end: T) => (isNodeEnd(end) ? end : { x: end.x + dx, y: end.y + dy });
      editor.changePage(
        (p) => ({
          ...p,
          nodes: p.nodes.map((n) => (ids.has(n.id) ? { ...n, x: n.x + dx, y: n.y + dy } : n)),
          edges: p.edges.map((e) => (ids.has(e.id) ? { ...e, from: shift(e.from), to: shift(e.to) } : e)),
        }),
        { merge: `nudge:${selection.join()}` },
      );
    },
    [editor, selection],
  );

  const selectAll = useCallback(() => editor.select([...page.nodes.map((n) => n.id), ...page.edges.map((e) => e.id)]), [editor, page]);

  const addPage = useCallback(() => {
    const count = editor.diagram.pages.length;
    editor.changeDiagram((d) => ({ ...d, pages: [...d.pages, createPage(`Page-${d.pages.length + 1}`, { width: page.width, height: page.height })] }));
    editor.setPageIndex(count);
  }, [editor, page.width, page.height]);

  const removePage = useCallback(
    (index: number) => {
      if (editor.diagram.pages.length < 2) return;
      editor.changeDiagram((d) => ({ ...d, pages: d.pages.filter((_, i) => i !== index) }));
      editor.setPageIndex(Math.max(0, index - 1));
    },
    [editor],
  );

  /** Line settings apply to selected connectors and to the ones drawn next. */
  const setLine = useCallback(
    (patch: Partial<EdgeDefaults>) => {
      setEdgeDefaults((d) => ({ ...d, ...patch }));
      const ids = new Set(selection);
      // While drawing connectors the setting is for the next one, not the one just drawn.
      if (tool === "select" && page.edges.some((e) => ids.has(e.id))) {
        editor.changePage((p) => ({ ...p, edges: p.edges.map((e) => (ids.has(e.id) ? { ...e, ...patch } : e)) }));
      }
    },
    [editor, page.edges, selection, tool],
  );

  // ----- keyboard -----
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e: KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && key === "s") {
      e.preventDefault();
      void save();
      return;
    }
    if (mod && key === "o") {
      e.preventDefault();
      fileRef.current?.click();
      return;
    }
    if (viewer || isTyping(e.target) || editing) return;
    if (shared.readOnly && !(mod && (key === "a" || key === "c"))) return;
    if (mod) {
      if (key === "z") {
        e.preventDefault();
        if (e.shiftKey) editor.redo();
        else editor.undo();
      } else if (key === "y") {
        e.preventDefault();
        editor.redo();
      } else if (key === "a") {
        e.preventDefault();
        selectAll();
      } else if (key === "d") {
        e.preventDefault();
        duplicate();
      } else if (key === "c") {
        copy();
      } else if (key === "x") {
        copy();
        deleteSelection();
      } else if (key === "v") {
        paste();
      }
      return;
    }
    if (e.altKey) return;
    const step = e.shiftKey ? GRID : 1;
    switch (e.key) {
      case "Delete":
      case "Backspace":
        e.preventDefault();
        deleteSelection();
        break;
      case "Escape":
        setCommentDraft(null);
        editor.select([]);
        setTool("select");
        break;
      case "Enter":
      case "F2":
        if (selection.length === 1 && selection[0]) {
          e.preventDefault();
          setEditing(selection[0]);
        }
        break;
      case "ArrowLeft":
        if (selection.length) (e.preventDefault(), nudge(-step, 0));
        break;
      case "ArrowRight":
        if (selection.length) (e.preventDefault(), nudge(step, 0));
        break;
      case "ArrowUp":
        if (selection.length) (e.preventDefault(), nudge(0, -step));
        break;
      case "ArrowDown":
        if (selection.length) (e.preventDefault(), nudge(0, step));
        break;
      case "v":
        setTool("select");
        break;
      case "c":
        setTool("connector");
        break;
      case "t":
        setTool("text");
        break;
      case "h":
        setTool("pan");
        break;
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ----- menus -----
  // Off while viewing another app's file, and in a shared drawing this person may only look at.
  const editorOff = viewer !== null || shared.readOnly;
  const menus: Menu[] = [
    {
      label: "File",
      items: [
        { label: "New", onSelect: newDrawing },
        { label: "Open…", shortcut: "Ctrl+O", onSelect: () => fileRef.current?.click() },
        { label: "Save as .vsdx", shortcut: "Ctrl+S", disabled: viewer !== null, onSelect: () => void save() },
        { label: "Export page as PNG", separatorBefore: true, onSelect: () => void exportAs("png") },
        { label: "Export page as SVG", onSelect: () => void exportAs("svg") },
        { label: "Export all pages as PDF", onSelect: () => void exportAs("pdf") },
      ],
    },
    {
      label: "Edit",
      items: [
        { label: "Undo", shortcut: "Ctrl+Z", disabled: editorOff || !editor.canUndo, onSelect: editor.undo },
        { label: "Redo", shortcut: "Ctrl+Y", disabled: editorOff || !editor.canRedo, onSelect: editor.redo },
        { label: "Copy", shortcut: "Ctrl+C", disabled: editorOff || selection.length === 0, separatorBefore: true, onSelect: copy },
        { label: "Paste", shortcut: "Ctrl+V", disabled: editorOff, onSelect: paste },
        { label: "Duplicate", shortcut: "Ctrl+D", disabled: editorOff || selection.length === 0, onSelect: duplicate },
        { label: "Delete", shortcut: "Del", disabled: editorOff || selection.length === 0, onSelect: deleteSelection },
        { label: "Select all", shortcut: "Ctrl+A", disabled: editorOff, separatorBefore: true, onSelect: selectAll },
      ],
    },
    {
      label: "View",
      items: [
        { label: "Zoom in", onSelect: () => zoomBy(1.25) },
        { label: "Zoom out", onSelect: () => zoomBy(0.8) },
        { label: "Fit page", onSelect: fit },
        { label: showGrid ? "Hide grid" : "Show grid", disabled: editorOff, separatorBefore: true, onSelect: () => setShowGrid((g) => !g) },
      ],
    },
    {
      label: "Insert",
      items: [
        { label: "Text box", shortcut: "T", disabled: editorOff, onSelect: () => setTool("text") },
        { label: "Connector", shortcut: "C", disabled: editorOff, onSelect: () => setTool("connector") },
        { label: "New page", disabled: editorOff, separatorBefore: true, onSelect: addPage },
      ],
    },
    {
      label: "Arrange",
      items: [
        { label: "Bring to front", disabled: editorOff || selection.length === 0, onSelect: () => order(true) },
        { label: "Send to back", disabled: editorOff || selection.length === 0, onSelect: () => order(false) },
      ],
    },
    aiAllowed
      ? {
          label: "AI",
          items: [
            { label: "Connect to Claude Code…", disabled: editorOff || loadingShared, onSelect: () => setMcpOpen(true) },
            { label: "Open the AI agent", disabled: editorOff, onSelect: () => setRightTab("ai") },
            { label: "Add comments", disabled: editorOff, onSelect: startCommenting },
            { label: showPins ? "Hide comment pins" : "Show comment pins", disabled: editorOff, onSelect: () => setShowPins((s) => !s) },
            { label: "AI agent settings…", separatorBefore: true, onSelect: () => setSettingsOpen(true) },
          ],
        }
      : {
          label: "Comments",
          items: [
            { label: "Add comments", disabled: editorOff, onSelect: startCommenting },
            { label: showPins ? "Hide comment pins" : "Show comment pins", disabled: editorOff, onSelect: () => setShowPins((s) => !s) },
          ],
        },
    { label: "Help", items: [{ label: "About OpenVisio", onSelect: () => setAboutOpen(true) }] },
  ];

  const zoom = viewer ? viewerZoom : view.zoom;
  const selectedNode = selection.length === 1 ? page.nodes.find((n) => n.id === selection[0]) : undefined;
  const selectionText = selection.length === 0 ? "Nothing selected" : selection.length === 1 ? `1 selected · ${selectedNode?.name ?? "Connector"}` : `${selection.length} selected`;
  const toolButton = (value: Tool, label: string, title: string) => (
    <button type="button" className={`btn${tool === value ? " on" : ""}`} title={title} aria-pressed={tool === value} disabled={editorOff} onClick={() => setTool(value)}>
      {label}
    </button>
  );

  return (
    <div
      className={`app${dragOver ? " drag-over" : ""}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        setDragOver(false);
        const file = e.dataTransfer.files[0];
        if (file) {
          e.preventDefault();
          void openFile(file);
        }
      }}
    >
      <nav className="menubar">
        <div className="logo">
          <img src="./favicon.svg" width={24} height={24} alt="" />
          OpenVisio
        </div>
        <MenuBar menus={menus} />
        {aiAllowed && !editorOff && !loadingShared && <ClaudeCode key={editor.documentVersion + ":" + (shared.id ?? "")}
          editor={editor} fileName={fileName} open={mcpOpen} show={setMcpOpen} busy={editing !== null || pointerDown}
          notice={setNotice} />}
        <div className="title">
          {viewer ? (
            <b className="viewer-name">{viewer.name}</b>
          ) : (
            <input value={fileName} onChange={(e) => setFileName(e.target.value)} aria-label="File name" spellCheck={false} />
          )}
          <span className="saved">
            {shared.id && !viewer ? (
              <span className={`live-badge${shared.status === "live" && !shared.ended ? "" : " amber"}`}>
                <i />
                {shared.ended
                  ? "Sharing ended"
                  : shared.status === "live"
                    ? shared.access === "view"
                      ? shared.owner
                        ? "Shared · View-only link"
                        : "Shared · View only"
                      : "Shared · Live"
                    : shared.status === "connecting"
                      ? "Connecting…"
                      : "Reconnecting…"}
              </span>
            ) : viewer ? "Read-only" : saved === "saved" ? "● Kept in this browser" : saved === "failed" ? "Not kept in this browser" : saved === "saving" ? "Saving…" : ""}
          </span>
        </div>
        {shared.id && shared.me && (
          <div className="avatars">
            <span title={`${shared.me.name} (you)`}>
              <Avatar name={shared.me.name} color={shared.me.color} />
            </span>
            {shared.peers.map((p) => (
              <button
                type="button"
                key={p.id}
                className={following === p.id ? "following" : undefined}
                title={`${p.name} · on ${pageNames.get(p.page) ?? "another page"}\n${following === p.id ? "Click to stop following" : `Click to follow ${p.name}'s view`}`}
                onClick={() => setFollowing(following === p.id ? null : p.id)}
              >
                <Avatar name={p.name} color={p.color} />
              </button>
            ))}
          </div>
        )}
        {shared.enabled && !viewer && (
          <button type="button" className="btn share-btn" onClick={() => setShareOpen(true)} title="Edit this drawing together with colleagues">
            <ShareIcon /> Share
          </button>
        )}
        <div className="quick">
          <button type="button" className="btn" onClick={newDrawing}>New</button>
          <button type="button" className="btn" onClick={() => fileRef.current?.click()}>Open</button>
          <button type="button" className="btn primary" disabled={viewer !== null} onClick={() => void save()} title="Download as a Visio .vsdx file">
            Save
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          hidden
          accept=".vsdx,.vsdm,.vstx,.vssx,application/vnd.ms-visio.drawing"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void openFile(file);
            e.target.value = "";
          }}
        />
      </nav>

      <div className="toolbar">
        {toolButton("select", "Select", "Select and move (V)")}
        {toolButton("connector", "Connector", "Draw connectors between shapes (C)")}
        {toolButton("text", "Text", "Click the page to add text (T)")}
        <button type="button" className="btn" disabled={editorOff || selection.length === 0} onClick={deleteSelection} title="Delete the selection (Del)">
          Delete
        </button>
        <span className="lbl">Line</span>
        <button type="button" className={`btn${edgeDefaults.routing === "orthogonal" ? " on" : ""}`} disabled={editorOff} onClick={() => setLine({ routing: "orthogonal" })}>
          Orthogonal
        </button>
        <button type="button" className={`btn${edgeDefaults.routing === "straight" ? " on" : ""}`} disabled={editorOff} onClick={() => setLine({ routing: "straight" })}>
          Straight
        </button>
        <div className="sep" />
        <button type="button" className={`btn${edgeDefaults.dash === "solid" ? " on" : ""}`} disabled={editorOff} onClick={() => setLine({ dash: "solid" })}>
          Solid
        </button>
        <button type="button" className={`btn${edgeDefaults.dash === "dashed" ? " on" : ""}`} disabled={editorOff} onClick={() => setLine({ dash: "dashed" })}>
          Dashed
        </button>
        <button type="button" className={`btn${edgeDefaults.endArrow ? " on" : ""}`} disabled={editorOff} aria-pressed={edgeDefaults.endArrow} onClick={() => setLine({ endArrow: !edgeDefaults.endArrow })}>
          → Arrow
        </button>
        <div className="sep" />
        <button type="button" className="btn" disabled={editorOff || !editor.canUndo} onClick={editor.undo} title="Undo (Ctrl+Z)">
          Undo
        </button>
        <button type="button" className="btn" disabled={editorOff || !editor.canRedo} onClick={editor.redo} title="Redo (Ctrl+Y)">
          Redo
        </button>
        <span className="hint">Scroll zoom · Right-drag pan · Double-click to edit text</span>
        {aiAllowed && (
          <button type="button" className={`btn ai${rightTab === "ai" ? " active" : ""}`} disabled={editorOff} onClick={() => setRightTab(rightTab === "ai" ? "shape" : "ai")}>
            ✦ AI agent
          </button>
        )}
        <div className="zoom">
          <button type="button" className="btn" onClick={() => zoomBy(0.8)} aria-label="Zoom out">−</button>
          <span>{Math.round(zoom * 100)}%</span>
          <button type="button" className="btn" onClick={() => zoomBy(1.25)} aria-label="Zoom in">+</button>
          <button type="button" className="btn" onClick={fit}>Fit</button>
        </div>
      </div>

      {viewer ? (
        <main className="viewing">
          <div className="banner">
            <span>
              <b>{viewer.name}</b> was made in another app and is shown as it is. Editing works on a copy; grouped shapes are taken apart and some Visio features are simplified.
            </span>
            <button type="button" className="btn primary" onClick={editCopy}>Edit a copy</button>
          </div>
          <div className="stage viewer" ref={stageRef}>
            {rendered ? (
              <div className="viewer-page" style={{ width: rendered.width * viewerZoom, height: rendered.height * viewerZoom }} dangerouslySetInnerHTML={{ __html: rendered.svg }} />
            ) : (
              <div className="empty">This page could not be drawn.</div>
            )}
          </div>
        </main>
      ) : (
        <main className={rightTab === "shape" ? undefined : "wide"}>
          <ShapesPanel
            customShapes={customShapes}
            onUpload={(files) => void uploadShapes(files)}
            onRemoveCustom={removeCustomShape}
            onPlace={placeShape}
            header={
              aiAllowed && <div className="aichips">
                <button type="button" style={{ background: "var(--ai)" }} onClick={() => askAi(QUICK_PROMPTS.review, "Review diagram")}>✦ AI review</button>
                <button type="button" style={{ background: "#e08a00" }} onClick={() => askAi(QUICK_PROMPTS.tidy, "Tidy layout")}>Tidy layout</button>
                <button type="button" style={{ background: "var(--primary)" }} onClick={() => askAi(QUICK_PROMPTS.fix, "Fix issues")}>AI fix</button>
                <button
                  type="button"
                  style={{ background: "#1d7f49" }}
                  onClick={() => {
                    setRightTab("ai");
                    if (!aiReady) setSettingsOpen(true);
                    setAiDraft((d) => ({ text: "Draw a diagram of ", n: (d?.n ?? 0) + 1 }));
                  }}
                >
                  Generate
                </button>
              </div>
            }
          />
          <div
            className="stage"
            ref={stageRef}
            onPointerDownCapture={() => {
              setPointerDown(true);
              setFollowing(null);
            }}
            onPointerUpCapture={() => setPointerDown(false)}
            onWheelCapture={() => setFollowing(null)}
          >
            <Canvas
              editor={editor}
              tool={tool}
              setTool={setTool}
              view={view}
              setView={setView}
              showGrid={showGrid}
              edgeDefaults={edgeDefaults}
              editing={editing}
              setEditing={setEditing}
              onDropShape={addShape}
              onPointerAt={setPointer}
              onTyping={setTyping}
              readOnly={shared.readOnly}
              onCommentAt={(point, node) => {
                const draft: CommentDraft = { point };
                if (node) draft.target = node;
                setCommentDraft(draft);
              }}
            />
            <CommentLayer
              page={page}
              view={view}
              showPins={showPins}
              active={activeComment}
              draft={commentDraft}
              ai={aiAllowed}
              onPick={(id) => {
                setActiveComment(id);
                setRightTab("comments");
              }}
              onAdd={addComment}
              onCancel={() => setCommentDraft(null)}
            />
            {shared.id && <PresenceLayer page={page} view={view} peers={shared.peers} />}
            {shared.id && (shared.ended || (shared.readOnly && !loadingShared)) && (
              <div className="share-banner" role="status">
                <span>
                  {shared.ended?.reason === "stopped"
                    ? `${shared.ended.by || "The owner"} stopped sharing this drawing. What you see here is the last version.`
                    : shared.ended
                      ? "The owner replaced the link to this drawing, so this one no longer works. Ask them for the new link."
                      : `View only: ${ownerPeer ? ownerPeer.name : "the owner"} lets people with this link look at the drawing but not change it.`}
                </span>
                <button type="button" className="btn" onClick={() => void save()}>Download a copy</button>
                {shared.ended && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      shared.leave();
                      restoreLocalRef.current();
                    }}
                  >
                    Close
                  </button>
                )}
              </div>
            )}
            {followed && (
              <div className="follow-banner" style={{ background: followed.color }}>
                Following {followed.name}
                <button type="button" onClick={() => setFollowing(null)}>Stop</button>
              </div>
            )}
            {!hasContent && restored && (
              <div className="welcome">
                <b>Start your diagram</b>
                <span>Drag a shape from the left onto the page, or open a .vsdx file.</span>
              </div>
            )}
            <div className="modebar" role="toolbar" aria-label="Pointer mode">
              <button type="button" className={tool !== "pan" && tool !== "comment" ? "on" : undefined} onClick={() => setTool("select")}>↖ Select</button>
              <button type="button" className={tool === "pan" ? "on" : undefined} onClick={() => setTool("pan")}>✋ Pan</button>
              <button type="button" className={tool === "comment" ? "on" : undefined} onClick={() => (tool === "comment" ? setTool("select") : startCommenting())} title="Click the diagram to pin a comment">
                💬 Comment {openComments > 0 && <i className="ct">{openComments}</i>}
              </button>
              {comments.length > 0 && (
                <>
                  <span className="sepv" />
                  <button type="button" aria-pressed={showPins} onClick={() => setShowPins((s) => !s)} title="Show or hide comment pins">
                    {showPins ? "👁 Pins" : "Pins off"}
                  </button>
                </>
              )}
            </div>
          </div>
          <aside className="right">
            <div className="ptabs" role="tablist">
              <button type="button" role="tab" aria-selected={rightTab === "shape"} className={rightTab === "shape" ? "on" : undefined} onClick={() => setRightTab("shape")}>Shape</button>
              <button type="button" role="tab" aria-selected={rightTab === "comments"} className={rightTab === "comments" ? "on" : undefined} onClick={() => setRightTab("comments")}>
                Comments{comments.length > 0 ? ` · ${comments.length}` : ""}
              </button>
              {aiAllowed && <button type="button" role="tab" aria-selected={rightTab === "ai"} className={rightTab === "ai" ? "on" : undefined} onClick={() => setRightTab("ai")}>✦ AI</button>}
            </div>
            {rightTab === "shape" && <PropertiesPanel editor={editor} onDuplicate={duplicate} onDelete={deleteSelection} onOrder={order} />}
            {rightTab === "comments" && (
              <CommentsPanel
                comments={comments}
                active={activeComment}
                ai={aiAllowed}
                aiReady={aiReady}
                aiBusy={ai.busy}
                onPick={setActiveComment}
                onChange={changeComments}
                onSend={sendComments}
                onStartCommenting={startCommenting}
              />
            )}
            {aiAllowed && rightTab === "ai" && (
              <AiPanel
                ai={ai}
                settings={aiSettings}
                pageSummary={`${page.nodes.length} ${page.nodes.length === 1 ? "shape" : "shapes"}, ${page.edges.length} ${page.edges.length === 1 ? "link" : "links"}`}
                hasSelection={selection.length > 0}
                onOpenSettings={() => setSettingsOpen(true)}
                draft={aiDraft}
              />
            )}
          </aside>
        </main>
      )}

      <footer>
        <div className="pages">
          {viewer
            ? viewerPages.map((p, i) => (
                <button type="button" key={p.id} className={i === viewer.pageIndex ? "on" : undefined} onClick={() => setViewer({ ...viewer, pageIndex: i })}>
                  {p.name}
                </button>
              ))
            : editor.diagram.pages.map((p, i) => (
                <span key={p.id} className={`page-tab${i === editor.pageIndex ? " on" : ""}`}>
                  <button
                    type="button"
                    onClick={() => {
                      setFollowing(null);
                      editor.setPageIndex(i);
                    }}
                  >
                    {p.name || `Page ${i + 1}`}
                    {shared.peers.some((peer) => peer.page === p.id) && (
                      <span className="dots">
                        {shared.peers
                          .filter((peer) => peer.page === p.id)
                          .map((peer) => (
                            <i key={peer.id} style={{ background: peer.color }} title={peer.name} />
                          ))}
                      </span>
                    )}
                  </button>
                  {i === editor.pageIndex && editor.diagram.pages.length > 1 && (
                    <button type="button" className="page-remove" aria-label={`Delete ${p.name}`} title="Delete this page" onClick={() => removePage(i)}>
                      ×
                    </button>
                  )}
                </span>
              ))}
          {!viewer && (
            <button type="button" className="add-page" onClick={addPage}>+ Page</button>
          )}
        </div>
        <div className="status">
          {shared.id && !viewer && (
            <span className={shared.status === "live" ? "live-text" : "amber-text"}>
              {shared.status === "live"
                ? `● Live · ${shared.peers.length + 1} ${shared.peers.length === 0 ? "person" : "people"}`
                : shared.status === "connecting"
                  ? "● Connecting…"
                  : `● Reconnecting…${shared.waiting > 0 ? ` ${shared.waiting} ${shared.waiting === 1 ? "change" : "changes"} waiting to be sent` : ""}`}
            </span>
          )}
          {!viewer && <span>{selectionText}</span>}
          {!viewer && pointer && (
            <span>
              X {(pointer[0] / PX_PER_INCH).toFixed(2)} in Y {(pointer[1] / PX_PER_INCH).toFixed(2)} in
            </span>
          )}
          <span>
            Page {(viewer ? viewer.pageIndex : editor.pageIndex) + 1} of {viewer ? viewerPages.length : editor.diagram.pages.length}
          </span>
          <span>{Math.round(zoom * 100)}%</span>
        </div>
      </footer>

      {notice && (
        <div className="toast" role="alert">
          <span>{notice}</span>
          <button type="button" className="btn" onClick={() => setNotice(null)}>Close</button>
        </div>
      )}
      {dragOver && <div className="drop-hint">Drop a .vsdx file to open it</div>}
      {shareOpen && <ShareDialog shared={shared} fileName={fileName} pageNames={pageNames} onClose={() => setShareOpen(false)} />}
      {shared.pendingJoin && !loadIdentity() && <JoinDialog info={shared.pendingJoin} onJoin={shared.join} onCancel={shared.cancelJoin} />}
      {shared.loading && (
        <div className="dim">
          <div className="dialog share-loading">Opening the shared drawing…</div>
        </div>
      )}
      {aiAllowed && settingsOpen && <AiSettingsDialog settings={aiSettings} server={serverAi} onSave={updateAiSettings} onClose={() => setSettingsOpen(false)} />}
      {aboutOpen && (
        <div className="dim" onMouseDown={() => setAboutOpen(false)}>
          <div className="dialog" role="dialog" aria-label="About OpenVisio" onMouseDown={(e) => e.stopPropagation()}>
            <h3>
              <img src="./favicon.svg" width={28} height={28} alt="" /> OpenVisio {__APP_VERSION__}
            </h3>
            <p>Draw diagrams in the browser and save them as Microsoft Visio .vsdx files.</p>
            <p>Drawings stay in this browser unless you share them, use an AI endpoint, pair a drawing with Claude Code or enable workspace backups.</p>
            <p className="muted">Open source under the MIT License. Not affiliated with Microsoft.</p>
            <div className="dfoot">
              <button type="button" className="btn primary" onClick={() => setAboutOpen(false)}>Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
