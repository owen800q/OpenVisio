/** Editor state: the diagram, the selection and the undo history. */
import { useCallback, useMemo, useRef, useState } from "react";
import { createDiagram, type Diagram, type DiagramPage } from "@openvisio/core";

const HISTORY_LIMIT = 200;

interface State {
  diagram: Diagram;
  pageIndex: number;
  selection: string[];
  past: Diagram[];
  future: Diagram[];
}

export interface ChangeOptions {
  /**
   * Changes with the same key that follow each other quickly count as one
   * undo step (typing in a field, dragging a shape).
   */
  merge?: string;
}

export interface Editor {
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
}

export function useEditor(): Editor {
  const [state, setState] = useState<State>(() => ({
    diagram: createDiagram(),
    pageIndex: 0,
    selection: [],
    past: [],
    future: [],
  }));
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
      if (merged && s.past.length > 0) return { ...s, diagram, pageIndex, future: [] };
      return { ...s, diagram, pageIndex, past: [...s.past.slice(-HISTORY_LIMIT + 1), s.diagram], future: [] };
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
        const next = update(page);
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
    setState((s) => {
      const diagram = s.past[s.past.length - 1];
      if (!diagram) return s;
      return {
        diagram,
        pageIndex: Math.min(s.pageIndex, diagram.pages.length - 1),
        selection: [],
        past: s.past.slice(0, -1),
        future: [s.diagram, ...s.future],
      };
    });
  }, []);

  const redo = useCallback(() => {
    lastMerge.current = null;
    setState((s) => {
      const diagram = s.future[0];
      if (!diagram) return s;
      return {
        diagram,
        pageIndex: Math.min(s.pageIndex, diagram.pages.length - 1),
        selection: [],
        past: [...s.past, s.diagram],
        future: s.future.slice(1),
      };
    });
  }, []);

  const reset = useCallback((diagram: Diagram) => {
    lastMerge.current = null;
    setState({ diagram, pageIndex: 0, selection: [], past: [], future: [] });
  }, []);

  return useMemo(
    () => ({
      diagram: state.diagram,
      page: state.diagram.pages[state.pageIndex] ?? (state.diagram.pages[0] as DiagramPage),
      pageIndex: state.pageIndex,
      selection: state.selection,
      canUndo: state.past.length > 0,
      canRedo: state.future.length > 0,
      changePage,
      changeDiagram,
      select,
      setPageIndex,
      undo,
      redo,
      reset,
    }),
    [state, changePage, changeDiagram, select, setPageIndex, undo, redo, reset],
  );
}
