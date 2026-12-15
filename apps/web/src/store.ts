/** Editor state: the diagram, the selection and the undo history. */
import { useCallback, useMemo, useRef, useState } from "react";
import { createDiagram, followWaypoints, type Diagram, type DiagramPage } from "@openvisio/core";

const HISTORY_LIMIT = 200;

interface State {
  documentVersion: number;
  diagram: Diagram;
  pageIndex: number;
  selection: string[];
  past: Diagram[];
  future: Diagram[];
  /** Whether the last change continued the one before it (same merge key). */
  merged: boolean;
  /** Bumped when an outside history changes, so the buttons update. */
  historyVersion: number;
}

/**
 * Undo and redo kept somewhere else: in a shared drawing each person undoes
 * only their own changes, which the shared document tracks.
 */
export interface ExternalHistory {
  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;
}

export interface ChangeOptions {
  /**
   * Changes with the same key that follow each other quickly count as one
   * undo step (typing in a field, dragging a shape).
   */
  merge?: string;
}

export interface Editor {
  documentVersion: number;
  diagram: Diagram;
  page: DiagramPage;
  pageIndex: number;
  selection: string[];
  canUndo: boolean;
  canRedo: boolean;
  /** Replace the current page. */
  changePage(update: (page: DiagramPage) => DiagramPage, options?: ChangeOptions): void;
  changeDiagram(update: (diagram: Diagram) => Diagram, options?: ChangeOptions): void;
  select(ids: string[]): void;
  setPageIndex(index: number): void;
  undo(): void;
  redo(): void;
  /** Start over with another diagram and an empty history. */
  reset(diagram: Diagram): void;
  /** Whether the last change continued the one before it. */
  lastChangeMerged: boolean;
  /** Show a diagram changed by someone else. It is not a step of this person's undo. */
  applyRemote(diagram: Diagram): void;
  /** Let undo and redo act on another history, or on the editor's own again with null. */
  setHistory(history: ExternalHistory | null): void;
  /** Tell the editor the outside history changed. */
  historyChanged(): void;
}

export function useEditor(): Editor {
  const [state, setState] = useState<State>(() => ({
    diagram: createDiagram(),
    pageIndex: 0,
    selection: [],
    past: [],
    future: [],
    merged: false,
    documentVersion: 0,
    historyVersion: 0,
  }));
  const history = useRef<ExternalHistory | null>(null);
  const lastMerge = useRef<{ key: string; time: number } | null>(null);

  const changeDiagram = useCallback((update: (diagram: Diagram) => Diagram, options: ChangeOptions = {}) => {
    const now = Date.now();
    const last = lastMerge.current;
    const merged = options.merge !== undefined && last !== null && last.key === options.merge && (now - last.time < 1500 || options.merge.startsWith("drag:"));
    lastMerge.current = options.merge !== undefined ? { key: options.merge, time: now } : null;
    setState((s) => {
      const diagram = update(s.diagram);
      if (diagram === s.diagram) return s;
      const pageIndex = Math.min(s.pageIndex, diagram.pages.length - 1);
      if (history.current) return { ...s, diagram, pageIndex, merged };
      if (merged && s.past.length > 0) return { ...s, diagram, pageIndex, future: [], merged };
      return { ...s, diagram, pageIndex, past: [...s.past.slice(-HISTORY_LIMIT + 1), s.diagram], future: [], merged };
    });
  }, []);

  const pageIndexRef = useRef(0);
  pageIndexRef.current = state.pageIndex;

  const changePage = useCallback(
    (update: (page: DiagramPage) => DiagramPage, options?: ChangeOptions) => {
      changeDiagram((diagram) => {
        const index = Math.min(pageIndexRef.current, diagram.pages.length - 1);
        const page = diagram.pages[index];
        if (!page) return diagram;
        const next = followWaypoints(page, update(page));
        if (next === page) return diagram;
        return { ...diagram, pages: diagram.pages.map((p, i) => (i === index ? next : p)) };
      }, options);
    },
    [changeDiagram],
  );

  const select = useCallback((ids: string[]) => {
    setState((s) => (s.selection.length === ids.length && s.selection.every((id, i) => id === ids[i]) ? s : { ...s, selection: ids }));
  }, []);

  const setPageIndex = useCallback((index: number) => {
    setState((s) => ({ ...s, pageIndex: Math.max(0, Math.min(index, s.diagram.pages.length - 1)), selection: [] }));
  }, []);

  const undo = useCallback(() => {
    lastMerge.current = null;
    if (history.current) {
      history.current.undo();
      return;
    }
    setState((s) => {
      const diagram = s.past[s.past.length - 1];
      if (!diagram) return s;
      return {
        diagram,
        pageIndex: Math.min(s.pageIndex, diagram.pages.length - 1),
        selection: [],
        past: s.past.slice(0, -1),
        future: [s.diagram, ...s.future],
        merged: false,
        documentVersion: s.documentVersion,
        historyVersion: s.historyVersion,
      };
    });
  }, []);

  const redo = useCallback(() => {
    lastMerge.current = null;
    if (history.current) {
      history.current.redo();
      return;
    }
    setState((s) => {
      const diagram = s.future[0];
      if (!diagram) return s;
      return {
        diagram,
        pageIndex: Math.min(s.pageIndex, diagram.pages.length - 1),
        selection: [],
        past: [...s.past, s.diagram],
        future: s.future.slice(1),
        merged: false,
        documentVersion: s.documentVersion,
        historyVersion: s.historyVersion,
      };
    });
  }, []);

  const reset = useCallback((diagram: Diagram) => {
    lastMerge.current = null;
    setState((s) => ({ diagram, documentVersion: s.documentVersion + 1, pageIndex: 0, selection: [], past: [], future: [], merged: false, historyVersion: s.historyVersion + 1 }));
  }, []);

  const applyRemote = useCallback((diagram: Diagram) => {
    setState((s) => {
      if (diagram === s.diagram) return s;
      const pageIndex = Math.max(0, Math.min(s.pageIndex, diagram.pages.length - 1));
      const page = diagram.pages[pageIndex];
      const exists = new Set([...(page?.nodes ?? []).map((n) => n.id), ...(page?.edges ?? []).map((e) => e.id)]);
      const selection = s.selection.filter((id) => exists.has(id));
      return { ...s, diagram, pageIndex, selection: selection.length === s.selection.length ? s.selection : selection };
    });
  }, []);

  const historyChanged = useCallback(() => {
    setState((s) => ({ ...s, historyVersion: s.historyVersion + 1 }));
  }, []);

  const setHistory = useCallback((next: ExternalHistory | null) => {
    history.current = next;
    lastMerge.current = null;
    setState((s) => ({ ...s, past: [], future: [], historyVersion: s.historyVersion + 1 }));
  }, []);

  return useMemo(
    () => ({
      documentVersion: state.documentVersion,
      diagram: state.diagram,
      page: state.diagram.pages[state.pageIndex] ?? (state.diagram.pages[0] as DiagramPage),
      pageIndex: state.pageIndex,
      selection: state.selection,
      canUndo: history.current ? history.current.canUndo() : state.past.length > 0,
      canRedo: history.current ? history.current.canRedo() : state.future.length > 0,
      lastChangeMerged: state.merged,
      changePage,
      changeDiagram,
      select,
      setPageIndex,
      undo,
      redo,
      reset,
      applyRemote,
      setHistory,
      historyChanged,
    }),
    [state, changePage, changeDiagram, select, setPageIndex, undo, redo, reset, applyRemote, setHistory, historyChanged],
  );
}
