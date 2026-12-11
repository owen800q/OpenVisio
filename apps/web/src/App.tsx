import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openVsdx, renderPage, VsdxError, type VisioDocument } from "@openvisio/core";
import { Icon } from "./Icon.js";
import { MenuBar, type Menu } from "./MenuBar.js";

const ZOOM_STEPS = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8];
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 16;

interface OpenFile {
  name: string;
  doc: VisioDocument;
}

function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function App() {
  const [file, setFile] = useState<OpenFile | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [zoom, setZoomValue] = useState(1);
  // While true, the page is kept fitted to the window; any manual zoom turns it off.
  const [fitMode, setFitMode] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("Ready.");
  const [dragOver, setDragOver] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);

  // Background pages are drawn behind the pages that use them, not listed as tabs.
  const pages = useMemo(() => {
    if (!file) return [];
    const foreground = file.doc.pages.filter((p) => !p.background);
    return foreground.length > 0 ? foreground : file.doc.pages;
  }, [file]);
  const page = pages[pageIndex];

  const rendered = useMemo(() => {
    if (!file || !page) return null;
    try {
      return renderPage(file.doc, page);
    } catch (e) {
      console.error(e);
      return null;
    }
  }, [file, page]);

  const fitZoom = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport || !rendered) return 1;
    const margin = 48;
    return clampZoom(
      Math.min((viewport.clientWidth - margin) / rendered.width, (viewport.clientHeight - margin) / rendered.height),
    );
  }, [rendered]);

  const setZoom = useCallback((value: number | ((z: number) => number)) => {
    setFitMode(false);
    setZoomValue(value);
  }, []);
  const fitPage = useCallback(() => {
    setFitMode(true);
    setZoomValue(fitZoom());
  }, [fitZoom]);

  const load = useCallback((name: string, bytes: Uint8Array) => {
    try {
      const doc = openVsdx(bytes);
      if (doc.pages.length === 0) throw new VsdxError("The document has no pages.");
      setFile({ name, doc });
      setPageIndex(0);
      setError(null);
      setStatus(`Document ${name} opened.`);
    } catch (e) {
      console.error(e);
      setError(e instanceof VsdxError ? e.message : `File ${name} could not be read.`);
      setStatus("Error.");
    }
  }, []);

  const loadFile = useCallback(
    async (f: File) => {
      if (/\.(vsd|vss|vst)$/i.test(f.name)) {
        setError("Legacy binary .vsd files are not supported yet. Save the file as .vsdx in Visio.");
        setStatus("Error.");
        return;
      }
      load(f.name, new Uint8Array(await f.arrayBuffer()));
    },
    [load],
  );

  // `?file=samples/x.vsdx` opens a file served from the same origin.
  useEffect(() => {
    const param = new URLSearchParams(window.location.search).get("file");
    if (!param) return;
    const url = new URL(param, window.location.href);
    if (url.origin !== window.location.origin) {
      setError("Only files on this server can be opened by link.");
      return;
    }
    let cancelled = false;
    setStatus("Loading…");
    fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.arrayBuffer();
      })
      .then((buffer) => {
        if (!cancelled) load(url.pathname.split("/").pop() || "document.vsdx", new Uint8Array(buffer));
      })
      .catch(() => {
        if (!cancelled) {
          setError(`File ${param} could not be loaded.`);
          setStatus("Error.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [load]);

  // Fit a newly shown page into the window.
  useEffect(() => {
    setFitMode(true);
  }, [file, pageIndex]);

  // Keep the page fitted while the window is resized.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !fitMode || !rendered) return;
    const refit = () => setZoomValue(fitZoom());
    refit();
    const observer = new ResizeObserver(refit);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [fitMode, rendered, fitZoom]);

  const zoomBy = useCallback(
    (direction: 1 | -1) => {
      setZoom((z) => {
      const next =
        direction > 0 ? ZOOM_STEPS.find((s) => s > z + 1e-6) : [...ZOOM_STEPS].reverse().find((s) => s < z - 1e-6);
        return clampZoom(next ?? z);
      });
    },
    [setZoom],
  );

  const openDialog = useCallback(() => inputRef.current?.click(), []);

  // Keyboard shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "o") {
        e.preventDefault();
        openDialog();
      } else if (mod && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        zoomBy(1);
      } else if (mod && e.key === "-") {
        e.preventDefault();
        zoomBy(-1);
      } else if (mod && e.key === "0") {
        e.preventDefault();
        fitPage();
      } else if (e.key === "PageDown") {
        setPageIndex((i) => Math.min(pages.length - 1, i + 1));
      } else if (e.key === "PageUp") {
        setPageIndex((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openDialog, zoomBy, fitPage, pages.length]);

  // Ctrl + wheel zooms around the pointer; a passive listener cannot cancel the browser zoom.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const rect = viewport.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      setZoom((z) => {
        const next = clampZoom(z * Math.exp(-e.deltaY * 0.0015));
        const ratio = next / z;
        requestAnimationFrame(() => {
          viewport.scrollLeft = (viewport.scrollLeft + px) * ratio - px;
          viewport.scrollTop = (viewport.scrollTop + py) * ratio - py;
        });
        return next;
      });
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [setZoom]);

  // Drag with the mouse to pan.
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    const viewport = e.currentTarget;
    pan.current = { x: e.clientX, y: e.clientY, left: viewport.scrollLeft, top: viewport.scrollTop };
    viewport.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pan.current) return;
    e.currentTarget.scrollLeft = pan.current.left - (e.clientX - pan.current.x);
    e.currentTarget.scrollTop = pan.current.top - (e.clientY - pan.current.y);
  };
  const onPointerUp = () => {
    pan.current = null;
  };

  const menus: Menu[] = [
    {
      label: "File",
      items: [{ label: "Open…", shortcut: "Ctrl+O", onSelect: openDialog }],
    },
    {
      label: "View",
      items: [
        { label: "Zoom In", shortcut: "Ctrl++", disabled: !rendered, onSelect: () => zoomBy(1) },
        { label: "Zoom Out", shortcut: "Ctrl+-", disabled: !rendered, onSelect: () => zoomBy(-1) },
        { label: "Fit Page", shortcut: "Ctrl+0", disabled: !rendered, onSelect: () => fitPage() },
        { label: "Actual Size", disabled: !rendered, onSelect: () => setZoom(1) },
        {
          label: "Next Page",
          shortcut: "PgDn",
          separatorBefore: true,
          disabled: pageIndex >= pages.length - 1,
          onSelect: () => setPageIndex((i) => i + 1),
        },
        {
          label: "Previous Page",
          shortcut: "PgUp",
          disabled: pageIndex <= 0,
          onSelect: () => setPageIndex((i) => i - 1),
        },
      ],
    },
    { label: "Help", items: [{ label: "About OpenVisio", onSelect: () => setAboutOpen(true) }] },
  ];

  return (
    <div
      className={`sap-window ov-app${dragOver ? " ov-drag-over" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const dropped = e.dataTransfer.files[0];
        if (dropped) void loadFile(dropped);
      }}
    >
      <div className="sap-titlebar">
        <Icon name="chart" size={14} />
        <span>{file ? `OpenVisio - [${file.name}]` : "OpenVisio"}</span>
      </div>
      <MenuBar menus={menus} />
      <div className="sap-toolbar">
        <button type="button" className="sap-btn toolbar" title="Open (Ctrl+O)" onClick={openDialog}>
          <Icon name="open" />
          <span>Open</span>
        </button>
        <span className="sep" />
        <button type="button" className="sap-btn toolbar icon-only" title="Zoom Out" disabled={!rendered} onClick={() => zoomBy(-1)}>
          <Icon name="minus" />
        </button>
        <span className="ov-zoom" title="Zoom">{rendered ? `${Math.round(zoom * 100)}%` : "—"}</span>
        <button type="button" className="sap-btn toolbar icon-only" title="Zoom In" disabled={!rendered} onClick={() => zoomBy(1)}>
          <Icon name="plus" />
        </button>
        <button type="button" className="sap-btn toolbar" title="Fit Page (Ctrl+0)" disabled={!rendered} onClick={() => fitPage()}>
          <Icon name="find" />
          <span>Fit Page</span>
        </button>
        <input
          ref={inputRef}
          type="file"
          accept=".vsdx,.vsdm,.vssx,.vssm,.vstx,.vstm"
          hidden
          onChange={(e) => {
            const picked = e.target.files?.[0];
            if (picked) void loadFile(picked);
            e.target.value = "";
          }}
        />
      </div>

      {error && (
        <div className="sap-message error ov-message" role="alert">
          <Icon name="error" />
          <span>{error}</span>
          <span className="x" role="button" aria-label="Close" onClick={() => setError(null)}>
            ×
          </span>
        </div>
      )}

      <div
        className="ov-viewport"
        ref={viewportRef}
        onPointerDown={rendered ? onPointerDown : undefined}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        {rendered ? (
          <div className="ov-stage">
            <div
              className="ov-sheet"
              style={{ width: rendered.width * zoom, height: rendered.height * zoom }}
              dangerouslySetInnerHTML={{ __html: rendered.svg }}
            />
          </div>
        ) : (
          <div className="ov-empty">
            <div className="ov-empty-icon">
              <Icon name="document" size={32} />
            </div>
            <div className="ov-empty-title">No Document</div>
            <div className="ov-empty-help">Open a .vsdx file, or drop it on this window.</div>
            <button type="button" className="sap-btn" onClick={openDialog}>
              <Icon name="open" />
              <span>Open…</span>
            </button>
          </div>
        )}
      </div>

      {pages.length > 0 && (
        <div className="ov-pagebar">
          <div className="sap-tabs ov-pagetabs" role="tablist">
            {pages.map((p, i) => (
              <div
                key={p.id}
                role="tab"
                aria-selected={i === pageIndex}
                className={`sap-tab${i === pageIndex ? " is-active" : ""}`}
                onClick={() => setPageIndex(i)}
              >
                {p.name}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="sap-statusbar">
        <span>{status}</span>
        {rendered && page && (
          <span className="ov-status-right">
            Page {pageIndex + 1} of {pages.length} | {rendered.shapeCount} shapes | {page.width.toFixed(2)} × {page.height.toFixed(2)} in
          </span>
        )}
      </div>

      {aboutOpen && (
        <div className="ov-overlay" onMouseDown={() => setAboutOpen(false)}>
          <div className="sap-dialog ov-about" role="dialog" aria-label="About OpenVisio" onMouseDown={(e) => e.stopPropagation()}>
            <div className="sap-titlebar">
              <Icon name="info" size={14} />
              <span>About OpenVisio</span>
            </div>
            <div className="body">
              <p>
                <b>OpenVisio {__APP_VERSION__}</b>
              </p>
              <p>Viewer for Microsoft Visio .vsdx diagrams. Files are read in this browser and are not uploaded.</p>
              <p>Apache License 2.0.</p>
            </div>
            <div className="footer">
              <button type="button" className="sap-btn" onClick={() => setAboutOpen(false)}>
                OK
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
