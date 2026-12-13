/**
 * Shared drawings in the editor: start sharing the current drawing, join one
 * by link, and keep the editor and the shared document in step.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Diagram } from "@openvisio/core";
import type { Editor } from "../store.js";
import { forgetOwnerKey, moveOwnerKey, saveIdentity, saveOwnerKey, type Identity } from "./identity.js";
import {
  createShare,
  fetchShareEnabled,
  fetchShareInfo,
  LOCAL,
  relinkShare,
  setShareAccess,
  SharedSession,
  stopShare,
  type Access,
  type Ended,
  type Peer,
  type PeerState,
  type ShareInfo,
  type ShareStatus,
} from "./session.js";
import { encodeDiagram, readDiagram, readName, writeDiagram, writeName } from "./ydiagram.js";

export interface Shared {
  /** Whether this server allows sharing. */
  enabled: boolean;
  /** The shared drawing open now, if any. */
  id: string | null;
  /** A link was opened and the person has not joined yet. */
  pendingJoin: ShareInfo | null;
  /** The shared drawing is open but its first copy has not arrived. */
  loading: boolean;
  status: ShareStatus;
  /** Local changes waiting for the connection. */
  waiting: number;
  peers: Peer[];
  me: Identity | null;
  start(identity: Identity): Promise<void>;
  join(identity: Identity): void;
  /** Close the shared drawing here; it stays on the server. */
  leave(): void;
  /** Do not join the linked drawing; open the one kept in this browser instead. */
  cancelJoin(): void;
  /** Tell the others where this person's pointer, selection and view are. */
  setPresence(state: PeerState): void;
  /** Whether people with the link can edit or only look. */
  access: Access;
  /** This browser shared the drawing and holds its owner key. */
  owner: boolean;
  /** Changes made here are not kept: a view-only link, or sharing has ended. */
  readOnly: boolean;
  /** The owner replaced the link or stopped sharing. */
  ended: Ended | null;
  setAccess(access: Access): Promise<void>;
  newLink(): Promise<void>;
  /** Remove the drawing from the server; it stays here as a drawing in this browser. */
  stopSharing(): Promise<void>;
}

/** The `?d=` id in the address, read once at start-up. */
export function sharedIdFromUrl(): string | null {
  const id = new URLSearchParams(window.location.search).get("d");
  return id && /^[a-z0-9]{12}$/.test(id) ? id : null;
}

function setUrlId(id: string | null): void {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set("d", id);
  else url.searchParams.delete("d");
  window.history.replaceState(null, "", url);
}

export function useShared(
  editor: Editor,
  options: {
    initialId: string | null;
    fileName: string;
    setFileName(name: string): void;
    onNotice(message: string): void;
    /** A link could not be opened: carry on with the drawing kept in this browser. */
    onLinkFailed(): void;
  },
): Shared {
  const [enabled, setEnabled] = useState(false);
  const [session, setSession] = useState<SharedSession | null>(null);
  const [pendingJoin, setPendingJoin] = useState<ShareInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<ShareStatus>("connecting");
  const [waiting, setWaiting] = useState(0);
  const [peers, setPeers] = useState<Peer[]>([]);
  const [me, setMe] = useState<Identity | null>(null);
  const [access, setAccessState] = useState<Access>("edit");
  const [owner, setOwner] = useState(false);
  const [ended, setEnded] = useState<Ended | null>(null);
  /** This browser asked the server to close the drawing, so the closing is no surprise. */
  const closing = useRef(false);
  const readOnly = ended !== null || (access === "view" && !owner);
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

  /** The diagram the shared document holds, as last written or read. */
  const base = useRef<Diagram | null>(null);
  const latest = useRef(editor.diagram);
  latest.current = editor.diagram;
  const opts = useRef(options);
  opts.current = options;
  const editorRef = useRef(editor);
  editorRef.current = editor;

  useEffect(() => {
    let cancelled = false;
    void fetchShareEnabled().then((on) => {
      if (cancelled) return;
      setEnabled(on);
      const id = opts.current.initialId;
      if (!id) return;
      if (!on) {
        opts.current.onNotice("This server does not offer shared drawings, so the link cannot be opened.");
        setUrlId(null);
        opts.current.onLinkFailed();
        return;
      }
      void fetchShareInfo(id).then((info) => {
        if (cancelled) return;
        if (info) setPendingJoin(info);
        else {
          opts.current.onNotice("This shared drawing does not exist any more, or the link is not complete.");
          setUrlId(null);
          opts.current.onLinkFailed();
        }
      });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const open = useCallback((id: string, identity: Identity) => {
    setLoading(true);
    setStatus("connecting");
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const s: SharedSession = new SharedSession(id, identity, {
      onSynced() {
        const diagram = readDiagram(s.doc);
        if (diagram.pages.length === 0) {
          opts.current.onNotice("The shared drawing is empty or damaged.");
        }
        base.current = diagram;
        const ed = editorRef.current;
        ed.reset(diagram);
        ed.setHistory({
          undo: () => s.undo.undo(),
          redo: () => s.undo.redo(),
          canUndo: () => s.undo.canUndo(),
          canRedo: () => s.undo.canRedo(),
        });
        const name = readName(s.doc);
        if (name) opts.current.setFileName(name);
        setLoading(false);
      },
      onChange() {
        // Several updates often arrive together; show them in one go.
        if (flushTimer) return;
        flushTimer = setTimeout(() => {
          flushTimer = null;
          if (!base.current) return;
          // Changes made here that are not in the document yet go in first.
          if (latest.current !== base.current) {
            writeDiagram(s.doc, base.current, latest.current, LOCAL);
            base.current = latest.current;
          }
          const next = readDiagram(s.doc, base.current);
          if (next !== base.current && next.pages.length > 0) {
            base.current = next;
            editorRef.current.applyRemote(next);
          }
          const name = readName(s.doc);
          if (name) opts.current.setFileName(name);
          editorRef.current.historyChanged();
        }, 0);
      },
      onStatus(next, count) {
        setStatus(next);
        setWaiting(count);
      },
      onPeers: setPeers,
      onError: (message) => opts.current.onNotice(message),
      onAccess(next, isOwner) {
        setAccessState(next);
        setOwner(isOwner);
      },
      onEnded(why) {
        if (closing.current) return;
        setEnded(why);
      },
    });
    s.undo.on("stack-item-added", () => editorRef.current.historyChanged());
    s.undo.on("stack-item-popped", () => editorRef.current.historyChanged());
    setMe(identity);
    setEnded(null);
    closing.current = false;
    setSession(s);
    setUrlId(id);
  }, []);

  // Close the connection when the component goes away.
  const sessionRef = useRef(session);
  sessionRef.current = session;
  useEffect(() => () => sessionRef.current?.destroy(), []);

  // Local edits go into the shared document.
  useEffect(() => {
    if (!session?.synced || !base.current) return;
    if (editor.diagram === base.current) return;
    if (readOnlyRef.current) {
      // Nothing changes in a drawing this person may only look at.
      editor.applyRemote(base.current);
      return;
    }
    if (!editor.lastChangeMerged) session.undo.stopCapturing();
    writeDiagram(session.doc, base.current, editor.diagram, LOCAL);
    base.current = editor.diagram;
  }, [editor.diagram, editor.lastChangeMerged, session, loading]);

  useEffect(() => {
    if (session?.synced && options.fileName && !readOnlyRef.current) writeName(session.doc, options.fileName, LOCAL);
  }, [options.fileName, session, loading]);

  const setPresence = useCallback((state: PeerState) => {
    sessionRef.current?.setPresence(editorRef.current.page.id, state);
  }, []);

  const start = useCallback(
    async (identity: Identity) => {
      saveIdentity(identity);
      const name = opts.current.fileName;
      const { id, ownerKey } = await createShare(encodeDiagram(editorRef.current.diagram, name), name, identity.name);
      saveOwnerKey(id, ownerKey);
      open(id, identity);
    },
    [open],
  );

  const join = useCallback(
    (identity: Identity) => {
      if (!pendingJoin) return;
      saveIdentity(identity);
      setPendingJoin(null);
      open(pendingJoin.id, identity);
    },
    [open, pendingJoin],
  );

  const leave = useCallback(() => {
    if (!session) return;
    session.destroy();
    base.current = null;
    setSession(null);
    setPeers([]);
    setLoading(false);
    setEnded(null);
    setAccessState("edit");
    setOwner(false);
    editorRef.current.setHistory(null);
    setUrlId(null);
  }, [session]);

  const setAccess = useCallback(
    async (next: Access) => {
      if (session) await setShareAccess(session.id, next);
    },
    [session],
  );

  const newLink = useCallback(async () => {
    if (!session || !me) return;
    closing.current = true;
    try {
      const id = await relinkShare(session.id);
      moveOwnerKey(session.id, id);
      session.destroy();
      base.current = null;
      editorRef.current.setHistory(null);
      open(id, me);
    } finally {
      closing.current = false;
    }
  }, [session, me, open]);

  const stopSharing = useCallback(async () => {
    if (!session) return;
    closing.current = true;
    try {
      await stopShare(session.id);
      forgetOwnerKey(session.id);
      leave();
    } finally {
      closing.current = false;
    }
  }, [session, leave]);

  const cancelJoin = useCallback(() => {
    setPendingJoin(null);
    setUrlId(null);
    opts.current.onLinkFailed();
  }, []);

  return {
    access,
    owner,
    readOnly,
    ended,
    setAccess,
    newLink,
    stopSharing,
    setPresence,
    cancelJoin,
    enabled,
    id: session?.id ?? null,
    pendingJoin,
    loading,
    status,
    waiting,
    peers,
    me,
    start,
    join,
    leave,
  };
}
