import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_EDGE,
  DEFAULT_STYLE,
  activeRuns,
  edgeLabel,
  fontFamily as cssFontFamily,
  hitNode,
  layoutPieces,
  isNodeEnd,
  measureText,
  newId,
  nodeCenter,
  nodeOutline,
  pathData,
  routePage,
  toLocal,
  toPage,
  wrapText,
  type DiagramEdge,
  type DiagramNode,
  type DiagramPage,
  type EdgeEnd,
  type FillGradient,
  type Point,
  type TextLine,
} from "@openvisio/core";
import { DRAG_TYPE } from "./shapes.js";
import type { Editor } from "./store.js";

export type Tool = "select" | "connector" | "text" | "pan" | "comment";

export interface View {
  zoom: number;
  x: number;
  y: number;
}

export interface EdgeDefaults {
  routing: DiagramEdge["routing"];
  dash: DiagramEdge["dash"];
  endArrow: boolean;
}

export const GRID = 12;
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;
const MIN_SIZE = 8;
/** Space between a node's edge and its text, in pixels. */
const TEXT_PAD = 6;

const DASH: Record<string, (w: number) => string | undefined> = {
  solid: () => undefined,
  dashed: (w) => `${Math.max(6, w * 4)} ${Math.max(4, w * 3)}`,
  dotted: (w) => `${Math.max(1, w)} ${Math.max(3, w * 2.5)}`,
};

function fontFamily(name: string): string {
  return `'${name.replace(/['"\\<>&;]/g, "")}', Calibri, 'IBM Plex Sans', sans-serif`;
}

/** SVG gradient for a node's fill, in the node's own box (y down). */
function GradientDef({ id, gradient, w, h }: { id: string; gradient: FillGradient; w: number; h: number }) {
  const stops = gradient.stops.map((s, i) => (
    <stop key={i} offset={s.offset} stopColor={s.color} stopOpacity={s.opacity ?? 1} />
  ));
  if (gradient.kind === "radial") {
    const [fx, fy] = gradient.origin ?? [0.5, 0.5];
    const cx = fx * w;
    const cy = fy * h;
    const r = Math.max(Math.hypot(cx, cy), Math.hypot(w - cx, cy), Math.hypot(cx, h - cy), Math.hypot(w - cx, h - cy)) || 1;
    return (
      <radialGradient id={id} gradientUnits="userSpaceOnUse" cx={cx} cy={cy} r={r}>
        {stops}
      </radialGradient>
    );
  }
  const a = (gradient.angle * Math.PI) / 180;
  const dx = Math.cos(a);
  const dy = Math.sin(a);
  const half = Math.abs((w / 2) * dx) + Math.abs((h / 2) * dy);
  return (
    <linearGradient id={id} gradientUnits="userSpaceOnUse" x1={w / 2 - dx * half} y1={h / 2 - dy * half} x2={w / 2 + dx * half} y2={h / 2 + dy * half}>
      {stops}
    </linearGradient>
  );
}

/**
 * `bare` leaves out the invisible hit areas the canvas uses for the pointer,
 * so the drawing can be exported on its own.
 */
const NodeView = memo(function NodeView({ node, bare }: { node: DiagramNode; bare?: boolean }) {
  const { style } = node;
  const gradientId = `grad${useId().replace(/[^\w-]/g, "")}`;
  const outline = useMemo(() => nodeOutline(node), [node.type, node.w, node.h, node.path, style.rounding]);
  const isImage = node.type === "image";
  const isText = node.type === "text";
  const captionWidth = isImage ? Math.max(node.w, 160) : node.w;
  const runs = activeRuns(node);
  const maxWidth = Math.max(8, captionWidth - 2 * TEXT_PAD);
  // Mixed formatting is laid out run by run; plain text keeps the simple path.
  const rich: TextLine[] | undefined = useMemo(() => {
    if (!runs) return undefined;
    const pieces = runs.map((r) => {
      const font = r.fontFamily ?? style.fontFamily;
      return {
        text: r.text,
        format: {
          size: r.fontSize ?? style.fontSize,
          bold: r.bold ?? style.bold,
          italic: r.italic ?? style.italic,
          underline: r.underline ?? style.underline,
          strike: false,
          color: r.color ?? style.textColor,
          opacity: 1,
          font,
          family: cssFontFamily(font),
        },
      };
    });
    return layoutPieces(pieces, maxWidth);
  }, [runs, style, maxWidth]);
  const lines = rich ? [] : node.text ? wrapText(node.text, maxWidth, style.fontSize, style.bold, fontFamily(style.fontFamily)) : [];
  const lineHeight = style.fontSize * 1.25;
  const heights = rich ? rich.map((l) => l.size * 1.25) : lines.map(() => lineHeight);
  const textHeight = heights.reduce((a, b) => a + b, 0);
  const top = isImage
    ? node.h + 4
    : style.verticalAlign === "top"
      ? TEXT_PAD
      : style.verticalAlign === "bottom"
        ? node.h - TEXT_PAD - textHeight
        : (node.h - textHeight) / 2;
  const left = (node.w - captionWidth) / 2;
  const textX = style.align === "left" ? left + TEXT_PAD : style.align === "right" ? left + captionWidth - TEXT_PAD : node.w / 2;
  const anchor = style.align === "left" ? "start" : style.align === "right" ? "end" : "middle";
  const fillPaint = style.gradient ? `url(#${gradientId})` : style.fill;
  let y = top;
  const baselines = heights.map((h, i) => {
    const size = rich ? (rich[i]?.size ?? style.fontSize) : style.fontSize;
    const b = y + h / 2 + size * 0.35;
    y += h;
    return b;
  });
  return (
    <g
      data-id={node.id}
      transform={`translate(${node.x} ${node.y})${node.angle ? ` rotate(${node.angle} ${node.w / 2} ${node.h / 2})` : ""}`}
    >
      {isImage ? (
        node.image ? (
          <image href={node.image.dataUrl} width={node.w} height={node.h} preserveAspectRatio="none" />
        ) : (
          <rect width={node.w} height={node.h} fill="#f5f8fb" stroke="#a6b4c5" strokeDasharray="4 3" />
        )
      ) : (
        !isText && (
          <>
            {style.gradient && style.fill !== "none" && (
              <defs>
                <GradientDef id={gradientId} gradient={style.gradient} w={node.w} h={node.h} />
              </defs>
            )}
            {style.fill !== "none" && <path d={pathData(outline.filter((s) => s.closed))} fill={fillPaint} fillRule="evenodd" />}
            {style.stroke !== "none" && (
              <path
                d={pathData(outline)}
                fill="none"
                stroke={style.stroke}
                strokeWidth={style.strokeWidth}
                strokeDasharray={DASH[style.dash]?.(style.strokeWidth)}
                strokeLinejoin="round"
              />
            )}
          </>
        )
      )}
      {!bare && <rect className="hit" width={node.w} height={node.h} />}
      {(lines.length > 0 || (rich && rich.length > 0)) && (
        <text
          className="label"
          fontFamily={fontFamily(style.fontFamily)}
          fontSize={style.fontSize}
          fontWeight={style.bold ? 700 : 400}
          fontStyle={style.italic ? "italic" : undefined}
          textDecoration={style.underline ? "underline" : undefined}
          fill={style.textColor}
          textAnchor={anchor}
          xmlSpace="preserve"
        >
          {rich
            ? rich.map((line, i) =>
                line.pieces.map((piece, j) => (
                  <tspan
                    key={`${i}-${j}`}
                    x={j === 0 ? textX : undefined}
                    y={j === 0 ? baselines[i] : undefined}
                    fontFamily={piece.format.family}
                    fontSize={piece.format.size}
                    fontWeight={piece.format.bold ? 700 : 400}
                    fontStyle={piece.format.italic ? "italic" : "normal"}
                    textDecoration={piece.format.underline ? "underline" : "none"}
                    fill={piece.format.color}
                  >
                    {piece.text}
                  </tspan>
                )),
              )
            : lines.map((line, i) => (
                <tspan key={i} x={textX} y={baselines[i]}>
                  {line}
                </tspan>
              ))}
        </text>
      )}
    </g>
  );
});

function linePath(points: Point[]): string {
  return points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x} ${y}`).join("");
}

function arrowHead(tip: Point, from: Point, strokeWidth: number): string {
  const dx = tip[0] - from[0];
  const dy = tip[1] - from[1];
  const d = Math.hypot(dx, dy);
  if (d < 1e-6) return "";
  const length = Math.max(10, strokeWidth * 5);
  const ux = dx / d;
  const uy = dy / d;
  const half = length * 0.4;
  const bx = tip[0] - ux * length;
  const by = tip[1] - uy * length;
  return `M${tip[0]} ${tip[1]}L${bx - uy * half} ${by + ux * half}L${bx + uy * half} ${by - ux * half}Z`;
}

const EdgeView = memo(function EdgeView({ edge, route, bare, paper }: { edge: DiagramEdge; route: Point[]; bare?: boolean; paper: string }) {
  const first = route[0] as Point;
  const last = route[route.length - 1] as Point;
  const { x: lx, y: ly, fontSize } = edgeLabel(edge, route);
  const labelWidth = measureText(edge.text, fontSize) + 8;
  return (
    <g data-id={edge.id}>
      {!bare && <path d={linePath(route)} className="edge-hit" />}
      <path
        d={linePath(route)}
        fill="none"
        stroke={edge.stroke}
        strokeWidth={edge.strokeWidth}
        strokeDasharray={DASH[edge.dash]?.(edge.strokeWidth)}
        strokeLinejoin="round"
      />
      {edge.endArrow && <path d={arrowHead(last, route[route.length - 2] as Point, edge.strokeWidth)} fill={edge.stroke} />}
      {edge.startArrow && <path d={arrowHead(first, route[1] as Point, edge.strokeWidth)} fill={edge.stroke} />}
      {edge.text && (
        <>
          <rect x={lx - labelWidth / 2} y={ly - fontSize * 0.75} width={labelWidth} height={fontSize * 1.5} fill={paper} />
          <text className="label" x={lx} y={ly + fontSize / 3} textAnchor="middle" fontSize={fontSize} fill={edge.stroke} fontFamily="'IBM Plex Sans', sans-serif">
            {edge.text}
          </text>
        </>
      )}
    </g>
  );
});

/** The page colour on the canvas; edge labels are backed with it. */
const PAGE_COLOR = "#f4f6f8";

/** A page's shapes and connectors, in drawing order. Used by the canvas and by export. */
export function PageShapes({ page, routes, paper, bare }: { page: DiagramPage; routes: Map<string, Point[]>; paper: string; bare?: boolean }) {
  return (
    <>
      {page.nodes.map((node) => (
        <NodeView key={node.id} node={node} bare={bare} />
      ))}
      {page.edges.map((edge) => {
        const route = routes.get(edge.id);
        return route && route.length > 1 ? <EdgeView key={edge.id} edge={edge} route={route} bare={bare} paper={paper} /> : null;
      })}
    </>
  );
}

const HANDLES: [number, number][] = [
  [-1, -1], [0, -1], [1, -1],
  [-1, 0], [1, 0],
  [-1, 1], [0, 1], [1, 1],
];
const HANDLE_CURSORS = ["nwse-resize", "ns-resize", "nesw-resize", "ew-resize", "ew-resize", "nesw-resize", "ns-resize", "nwse-resize"];

type Drag =
  | { kind: "pan"; startX: number; startY: number; view: View }
  | {
      kind: "move";
      start: Point;
      key: string;
      nodes: Map<string, { x: number; y: number }>;
      edges: Map<string, { from: EdgeEnd; to: EdgeEnd }>;
      moved: boolean;
      /** Shape to deselect on release when the pointer did not move (shift-click). */
      toggle?: string;
    }
  | { kind: "resize"; key: string; node: DiagramNode; hx: number; hy: number }
  | { kind: "rotate"; key: string; node: DiagramNode }
  | { kind: "marquee"; start: Point; additive: boolean }
  | { kind: "connect"; from: EdgeEnd }
  | { kind: "text"; at: Point }
  | { kind: "comment"; at: Point }
  | { kind: "endpoint"; key: string; edge: string; end: "from" | "to" };

interface Ghost {
  marquee?: { x: number; y: number; w: number; h: number };
  line?: [Point, Point];
  target?: string;
}

export interface CanvasProps {
  editor: Editor;
  tool: Tool;
  setTool(tool: Tool): void;
  view: View;
  setView(update: (view: View) => View): void;
  showGrid: boolean;
  edgeDefaults: EdgeDefaults;
  editing: string | null;
  setEditing(id: string | null): void;
  onDropShape(key: string, point: Point): void;
  onPointerAt(point: Point | null): void;
  /** Comment mode: the page was clicked here, on this node if any. */
  onCommentAt(point: Point, node: string | undefined): void;
  /** The text being typed into a shape, as it is typed; null when typing ends. */
  onTyping?(text: string | null): void;
  /** Look only: dragging pans, and nothing on the page can be changed. */
  readOnly?: boolean;
}

function snap(value: number, off: boolean): number {
  return off ? Math.round(value) : Math.round(value / GRID) * GRID;
}

function topNodeAt(page: DiagramPage, point: Point, except?: string): DiagramNode | undefined {
  for (let i = page.nodes.length - 1; i >= 0; i--) {
    const node = page.nodes[i] as DiagramNode;
    if (node.id !== except && hitNode(node, point, 2)) return node;
  }
  return undefined;
}

export function Canvas(props: CanvasProps) {
  const { editor, tool, setTool, view, setView, showGrid, edgeDefaults, editing, setEditing, onDropShape, onPointerAt, onCommentAt, onTyping, readOnly } = props;
  const { page, selection } = editor;
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<Drag | null>(null);
  const [ghost, setGhost] = useState<Ghost>({});
  const [spaceDown, setSpaceDown] = useState(false);
  const routes = useMemo(() => routePage(page), [page]);
  const selected = useMemo(() => new Set(selection), [selection]);
  const latest = useRef({ page, view, selection });
  latest.current = { page, view, selection };

  const pagePoint = useCallback((e: { clientX: number; clientY: number }): Point => {
    const rect = (svgRef.current as SVGSVGElement).getBoundingClientRect();
    const v = latest.current.view;
    return [(e.clientX - rect.left - v.x) / v.zoom, (e.clientY - rect.top - v.y) / v.zoom];
  }, []);

  // Wheel zooms around the pointer. Registered by hand because React's wheel listener is passive.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = svg.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      setView((v) => {
        const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.zoom * Math.exp(-e.deltaY * 0.0015)));
        const k = zoom / v.zoom;
        return { zoom, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
      });
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [setView]);

  useEffect(() => {
    const typing = (e: KeyboardEvent) => e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
    const down = (e: KeyboardEvent) => {
      if (e.code === "Space" && !typing(e)) {
        e.preventDefault();
        setSpaceDown(true);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpaceDown(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, []);

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (editing) return;
    const svg = e.currentTarget;
    const point = pagePoint(e);
    const target = e.target as Element;
    svg.setPointerCapture(e.pointerId);

    if (e.button === 1 || e.button === 2 || tool === "pan" || spaceDown || readOnly) {
      drag.current = { kind: "pan", startX: e.clientX, startY: e.clientY, view };
      return;
    }
    if (e.button !== 0) return;

    if (tool === "comment") {
      // Opened on release, so the comment box keeps the keyboard focus.
      drag.current = { kind: "comment", at: point };
      return;
    }

    const handle = target.closest("[data-handle]")?.getAttribute("data-handle");
    if (handle && tool === "select") {
      const node = page.nodes.find((n) => n.id === selection[0]);
      const key = `drag:${newId("d")}`;
      if (handle === "rotate" && node) {
        drag.current = { kind: "rotate", key, node };
        return;
      }
      if ((handle === "from" || handle === "to") && selection[0]) {
        drag.current = { kind: "endpoint", key, edge: selection[0], end: handle };
        return;
      }
      const index = Number(handle);
      const direction = HANDLES[index];
      if (node && direction) {
        drag.current = { kind: "resize", key, node, hx: direction[0], hy: direction[1] };
        return;
      }
    }

    const id = target.closest("[data-id]")?.getAttribute("data-id") ?? undefined;

    if (tool === "connector") {
      const node = topNodeAt(page, point);
      const from: EdgeEnd = node ? { node: node.id } : { x: snap(point[0], e.altKey), y: snap(point[1], e.altKey) };
      drag.current = { kind: "connect", from };
      return;
    }

    if (tool === "text") {
      // The text box is made on release: making it now would lose focus to the rest of this click.
      drag.current = { kind: "text", at: [snap(point[0] - 72, e.altKey), snap(point[1] - 18, e.altKey)] };
      return;
    }

    if (id) {
      let ids = selection;
      let toggle: string | undefined;
      if (e.shiftKey) {
        if (selected.has(id)) toggle = id;
        else ids = [...selection, id];
      } else if (!selected.has(id)) {
        ids = [id];
      }
      editor.select(ids);
      const moving = new Set(ids);
      const move: Drag = {
        kind: "move",
        start: point,
        key: `drag:${newId("d")}`,
        nodes: new Map(page.nodes.filter((n) => moving.has(n.id)).map((n) => [n.id, { x: n.x, y: n.y }])),
        edges: new Map(page.edges.filter((ed) => moving.has(ed.id)).map((ed) => [ed.id, { from: ed.from, to: ed.to }])),
        moved: false,
      };
      if (toggle) move.toggle = toggle;
      drag.current = move;
      return;
    }

    if (!e.shiftKey) editor.select([]);
    drag.current = { kind: "marquee", start: point, additive: e.shiftKey };
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const point = pagePoint(e);
    onPointerAt(point);
    const d = drag.current;
    if (!d) {
      if (tool === "connector") {
        const hover = topNodeAt(page, point)?.id;
        setGhost((g) => (g.target === hover ? g : hover ? { target: hover } : {}));
      }
      return;
    }
    const free = e.altKey;
    switch (d.kind) {
      case "pan":
        setView(() => ({ zoom: d.view.zoom, x: d.view.x + e.clientX - d.startX, y: d.view.y + e.clientY - d.startY }));
        break;
      case "move": {
        let dx = point[0] - d.start[0];
        let dy = point[1] - d.start[1];
        if (!d.moved && Math.hypot(dx, dy) * view.zoom < 3) break;
        d.moved = true;
        const anchor = d.nodes.values().next().value;
        if (anchor) {
          dx = snap(anchor.x + dx, free) - anchor.x;
          dy = snap(anchor.y + dy, free) - anchor.y;
        } else {
          dx = snap(dx, free);
          dy = snap(dy, free);
        }
        const shift = (end: EdgeEnd): EdgeEnd => (isNodeEnd(end) ? end : { x: end.x + dx, y: end.y + dy });
        editor.changePage(
          (p) => ({
            ...p,
            nodes: p.nodes.map((n) => {
              const o = d.nodes.get(n.id);
              return o ? { ...n, x: o.x + dx, y: o.y + dy } : n;
            }),
            edges: p.edges.map((ed) => {
              const o = d.edges.get(ed.id);
              return o ? { ...ed, from: shift(o.from), to: shift(o.to) } : ed;
            }),
          }),
          { merge: d.key },
        );
        break;
      }
      case "resize": {
        const o = d.node;
        const local = toLocal(o, point);
        let l = 0;
        let t = 0;
        let r = o.w;
        let b = o.h;
        const snapLocal = (v: number, origin: number) => (o.angle === 0 ? snap(origin + v, free) - origin : v);
        if (d.hx < 0) l = Math.min(snapLocal(local[0], o.x), r - MIN_SIZE);
        if (d.hx > 0) r = Math.max(snapLocal(local[0], o.x), l + MIN_SIZE);
        if (d.hy < 0) t = Math.min(snapLocal(local[1], o.y), b - MIN_SIZE);
        if (d.hy > 0) b = Math.max(snapLocal(local[1], o.y), t + MIN_SIZE);
        // Pictures keep their proportions when dragged by a corner; so does anything with Shift.
        if (d.hx !== 0 && d.hy !== 0 && (o.type === "image" ? !e.shiftKey : e.shiftKey)) {
          const scale = Math.max((r - l) / o.w, (b - t) / o.h);
          if (d.hx < 0) l = r - o.w * scale;
          else r = l + o.w * scale;
          if (d.hy < 0) t = b - o.h * scale;
          else b = t + o.h * scale;
        }
        const w = r - l;
        const h = b - t;
        const [cx, cy] = toPage(o, [(l + r) / 2, (t + b) / 2]);
        const next = { x: Math.round((cx - w / 2) * 100) / 100, y: Math.round((cy - h / 2) * 100) / 100, w: Math.round(w * 100) / 100, h: Math.round(h * 100) / 100 };
        editor.changePage((p) => ({ ...p, nodes: p.nodes.map((n) => (n.id === o.id ? { ...n, ...next } : n)) }), { merge: d.key });
        break;
      }
      case "rotate": {
        const [cx, cy] = nodeCenter(d.node);
        let angle = (Math.atan2(point[1] - cy, point[0] - cx) * 180) / Math.PI + 90;
        angle = free ? Math.round(angle) : Math.round(angle / 15) * 15;
        angle = ((((angle + 180) % 360) + 360) % 360) - 180;
        editor.changePage((p) => ({ ...p, nodes: p.nodes.map((n) => (n.id === d.node.id ? { ...n, angle } : n)) }), { merge: d.key });
        break;
      }
      case "marquee": {
        const x = Math.min(d.start[0], point[0]);
        const y = Math.min(d.start[1], point[1]);
        setGhost({ marquee: { x, y, w: Math.abs(point[0] - d.start[0]), h: Math.abs(point[1] - d.start[1]) } });
        break;
      }
      case "connect": {
        const except = isNodeEnd(d.from) ? d.from.node : undefined;
        const hover = topNodeAt(page, point, except);
        const fromNode = isNodeEnd(d.from) ? page.nodes.find((n) => n.id === (d.from as { node: string }).node) : undefined;
        const start: Point = fromNode ? nodeCenter(fromNode) : isNodeEnd(d.from) ? point : [d.from.x, d.from.y];
        const next: Ghost = { line: [start, hover ? nodeCenter(hover) : point] };
        if (hover) next.target = hover.id;
        setGhost(next);
        break;
      }
      case "endpoint": {
        const edge = page.edges.find((ed) => ed.id === d.edge);
        if (!edge) break;
        const other = d.end === "from" ? edge.to : edge.from;
        const hover = topNodeAt(page, point, isNodeEnd(other) ? other.node : undefined);
        const end: EdgeEnd = hover ? { node: hover.id } : { x: snap(point[0], free), y: snap(point[1], free) };
        setGhost(hover ? { target: hover.id } : {});
        editor.changePage((p) => ({ ...p, edges: p.edges.map((ed) => (ed.id === d.edge ? { ...ed, [d.end]: end } : ed)) }), { merge: d.key });
        break;
      }
    }
  };

  const onPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (!d) return;
    const point = pagePoint(e);
    if (d.kind === "comment") {
      onCommentAt(d.at, topNodeAt(page, d.at)?.id);
    } else if (d.kind === "text") {
      const node: DiagramNode = {
        id: newId(),
        type: "text",
        name: "Text",
        x: d.at[0],
        y: d.at[1],
        w: 144,
        h: 36,
        angle: 0,
        text: "",
        style: { ...DEFAULT_STYLE, fill: "none", stroke: "none" },
      };
      editor.changePage((p) => ({ ...p, nodes: [...p.nodes, node] }));
      editor.select([node.id]);
      setTool("select");
      setEditing(node.id);
    } else if (d.kind === "move" && !d.moved && d.toggle) {
      editor.select(selection.filter((id) => id !== d.toggle));
    } else if (d.kind === "marquee") {
      const m = ghost.marquee;
      if (m && (m.w > 2 || m.h > 2)) {
        const inside = (x: number, y: number) => x >= m.x && x <= m.x + m.w && y >= m.y && y <= m.y + m.h;
        const ids = page.nodes.filter((n) => inside(n.x, n.y) && inside(n.x + n.w, n.y + n.h)).map((n) => n.id);
        for (const edge of page.edges) {
          const route = routes.get(edge.id);
          if (route && route.every(([x, y]) => inside(x, y))) ids.push(edge.id);
        }
        editor.select(d.additive ? [...new Set([...selection, ...ids])] : ids);
      }
    } else if (d.kind === "connect") {
      const except = isNodeEnd(d.from) ? d.from.node : undefined;
      const hover = topNodeAt(page, point, except);
      const to: EdgeEnd = hover ? { node: hover.id } : { x: snap(point[0], e.altKey), y: snap(point[1], e.altKey) };
      const fromNode = isNodeEnd(d.from) ? page.nodes.find((n) => n.id === (d.from as { node: string }).node) : undefined;
      const start: Point = fromNode ? nodeCenter(fromNode) : isNodeEnd(d.from) ? point : [d.from.x, d.from.y];
      // A drag that ends where it began, or inside the shape it started on, is not a connector.
      const tooShort = Math.hypot(point[0] - start[0], point[1] - start[1]) * view.zoom < 8;
      const inside = fromNode !== undefined && !hover && hitNode(fromNode, point);
      if (!tooShort && !inside) {
        const edge: DiagramEdge = { ...DEFAULT_EDGE, ...edgeDefaults, id: newId("e"), from: d.from, to };
        editor.changePage((p) => ({ ...p, edges: [...p.edges, edge] }));
        editor.select([edge.id]);
      }
    }
    setGhost({});
  };

  const onDoubleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (tool !== "select" || readOnly) return;
    // The pointer is captured by the canvas while pressed, so look up what is under it.
    const id = document.elementFromPoint(e.clientX, e.clientY)?.closest("[data-id]")?.getAttribute("data-id");
    if (id) {
      editor.select([id]);
      setEditing(id);
    }
  };

  const single = selection.length === 1 ? selection[0] : undefined;
  const singleNode = single ? page.nodes.find((n) => n.id === single) : undefined;
  const singleEdge = single ? page.edges.find((ed) => ed.id === single) : undefined;
  const hs = 8 / view.zoom;
  const cursor = drag.current?.kind === "pan" ? "grabbing" : tool === "pan" || spaceDown ? "grab" : tool === "connector" || tool === "comment" ? "crosshair" : tool === "text" ? "text" : "default";

  return (
    <>
      <svg
        ref={svgRef}
        className="canvas"
        style={{ cursor }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => onPointerAt(null)}
        onDoubleClick={onDoubleClick}
        onContextMenu={(e) => e.preventDefault()}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes(DRAG_TYPE)) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
          }
        }}
        onDrop={(e) => {
          const key = e.dataTransfer.getData(DRAG_TYPE);
          if (!key || readOnly) return;
          e.preventDefault();
          const [x, y] = pagePoint(e);
          onDropShape(key, [snap(x, e.altKey), snap(y, e.altKey)]);
        }}
      >
        <defs>
          <pattern id="ov-grid" width={GRID * 2} height={GRID * 2} patternUnits="userSpaceOnUse">
            <path d={`M${GRID * 2} 0H0V${GRID * 2}`} fill="none" stroke="var(--grid)" strokeWidth={1 / view.zoom} />
          </pattern>
        </defs>
        <g transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}>
          <rect className="page-shadow" x={3 / view.zoom} y={3 / view.zoom} width={page.width} height={page.height} />
          <rect className="page" width={page.width} height={page.height} />
          {showGrid && <rect width={page.width} height={page.height} fill="url(#ov-grid)" pointerEvents="none" />}
          <PageShapes page={page} routes={routes} paper={PAGE_COLOR} />

          {/* Selection */}
          <g className="selection" strokeWidth={1.5 / view.zoom}>
            {page.nodes
              .filter((n) => selected.has(n.id) || ghost.target === n.id)
              .map((n) => (
                <rect
                  key={n.id}
                  className={ghost.target === n.id ? "sel-target" : "sel-box"}
                  transform={`translate(${n.x} ${n.y})${n.angle ? ` rotate(${n.angle} ${n.w / 2} ${n.h / 2})` : ""}`}
                  width={n.w}
                  height={n.h}
                />
              ))}
            {page.edges
              .filter((ed) => selected.has(ed.id))
              .map((ed) => {
                const route = routes.get(ed.id);
                return route ? <path key={ed.id} className="sel-edge" d={linePath(route)} strokeWidth={Math.max(ed.strokeWidth, 2 / view.zoom)} /> : null;
              })}
            {singleNode && tool === "select" && !editing && (
              <g transform={`translate(${singleNode.x} ${singleNode.y})${singleNode.angle ? ` rotate(${singleNode.angle} ${singleNode.w / 2} ${singleNode.h / 2})` : ""}`}>
                <line className="sel-box" x1={singleNode.w / 2} y1={0} x2={singleNode.w / 2} y2={-24 / view.zoom} />
                <circle className="sel-rotate" data-handle="rotate" cx={singleNode.w / 2} cy={-24 / view.zoom} r={hs * 0.6} />
                {HANDLES.map(([hx, hy], i) => (
                  <rect
                    key={i}
                    className="sel-handle"
                    data-handle={i}
                    style={{ cursor: singleNode.angle === 0 ? HANDLE_CURSORS[i] : "move" }}
                    x={((hx + 1) / 2) * singleNode.w - hs / 2}
                    y={((hy + 1) / 2) * singleNode.h - hs / 2}
                    width={hs}
                    height={hs}
                  />
                ))}
              </g>
            )}
            {singleEdge &&
              tool === "select" &&
              (() => {
                const route = routes.get(singleEdge.id);
                if (!route) return null;
                const a = route[0] as Point;
                const b = route[route.length - 1] as Point;
                return (
                  <>
                    <circle className="sel-handle" data-handle="from" cx={a[0]} cy={a[1]} r={hs * 0.6} />
                    <circle className="sel-handle" data-handle="to" cx={b[0]} cy={b[1]} r={hs * 0.6} />
                  </>
                );
              })()}
            {ghost.line && <path className="ghost-line" d={linePath(ghost.line)} strokeDasharray={`${6 / view.zoom} ${4 / view.zoom}`} />}
            {ghost.marquee && <rect className="marquee" x={ghost.marquee.x} y={ghost.marquee.y} width={ghost.marquee.w} height={ghost.marquee.h} />}
          </g>
        </g>
      </svg>
      {editing && (
        <TextEditor
          key={editing}
          id={editing}
          editor={editor}
          view={view}
          routes={routes}
          onTyping={onTyping}
          close={() => {
            onTyping?.(null);
            setEditing(null);
          }}
        />
      )}
    </>
  );
}

function TextEditor({
  id,
  editor,
  view,
  routes,
  onTyping,
  close,
}: {
  id: string;
  editor: Editor;
  view: View;
  routes: Map<string, Point[]>;
  onTyping?: (text: string | null) => void;
  close: () => void;
}) {
  const node = editor.page.nodes.find((n) => n.id === id);
  const edge = editor.page.edges.find((e) => e.id === id);
  const [value, setValue] = useState(node?.text ?? edge?.text ?? "");
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);

  useLayoutEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  if (!node && !edge) return null;

  const commit = (text: string) => {
    if (done.current) return;
    done.current = true;
    const clean = text.replace(/\s+$/, "");
    editor.changePage((p) => {
      if (node) {
        // An empty text box has nothing to show, so it is removed.
        if (node.type === "text" && clean === "") return { ...p, nodes: p.nodes.filter((n) => n.id !== id) };
        return clean === node.text ? p : { ...p, nodes: p.nodes.map((n) => (n.id === id ? { ...n, text: clean } : n)) };
      }
      return clean === edge?.text ? p : { ...p, edges: p.edges.map((e) => (e.id === id ? { ...e, text: clean.replace(/\n/g, " ") } : e)) };
    });
    close();
  };

  let box: { left: number; top: number; width: number; height: number };
  let fontSize = 12;
  if (node) {
    const below = node.type === "image";
    const w = Math.max(node.w, below ? 160 : 60);
    fontSize = node.style.fontSize;
    box = {
      left: (node.x + node.w / 2 - w / 2) * view.zoom + view.x,
      top: (below ? node.y + node.h + 2 : node.y) * view.zoom + view.y,
      width: w * view.zoom,
      height: (below ? fontSize * 2.6 : Math.max(node.h, fontSize * 1.6)) * view.zoom,
    };
  } else {
    const label = edgeLabel(edge ?? {}, routes.get(id) ?? [[0, 0]]);
    const [mx, my] = [label.x, label.y];
    fontSize = label.fontSize;
    box = { left: (mx - 80) * view.zoom + view.x, top: (my - 14) * view.zoom + view.y, width: 160 * view.zoom, height: 28 * view.zoom };
  }

  return (
    <textarea
      ref={ref}
      className="text-editor"
      style={{ ...box, fontSize: fontSize * view.zoom, textAlign: node?.style.align ?? "center", fontWeight: node?.style.bold ? 700 : 400 }}
      value={value}
      placeholder="Type text"
      onChange={(e) => {
        setValue(e.target.value);
        onTyping?.(e.target.value);
      }}
      onBlur={() => commit(value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey || edge !== undefined))) {
          e.preventDefault();
          commit(value);
        }
      }}
    />
  );
}
