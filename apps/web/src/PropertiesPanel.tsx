import { useEffect, useState } from "react";
import { PAGE_SIZES, PX_PER_INCH, restyleNode, type Dash, type DiagramEdge, type DiagramNode, type NodeStyle } from "@openvisio/core";
import type { Editor } from "./store.js";

const FILLS = ["#dbe9f7", "#d8f0e0", "#fde7c7", "#ece1f7", "#fadcdc", "#ffffff", "#232a31"];
const LINES = ["#177dcc", "#22995a", "#e08a00", "#8a4fc9", "#d64545", "#6b7580", "#232a31"];
const WEIGHTS = [0.5, 0.75, 1, 1.5, 2, 3, 4, 6];
const SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 24, 32, 48];
const FONTS = ["Calibri", "Arial", "Segoe UI", "Times New Roman", "Courier New", "Microsoft YaHei", "SimSun"];
const PT = 0.75; // points per pixel

function NumberField({ label, value, onChange, step = 0.05, min, suffix }: { label: string; value: number; onChange(value: number): void; step?: number; min?: number; suffix?: string }) {
  const shown = String(Math.round(value * 100) / 100);
  const [text, setText] = useState(shown);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(shown);
  }, [shown, focused]);
  return (
    <label className="f">
      <small>{label}</small>
      <input
        type="number"
        value={text}
        step={step}
        min={min}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => {
          setText(e.target.value);
          const n = Number(e.target.value);
          if (e.target.value !== "" && Number.isFinite(n) && (min === undefined || n >= min)) onChange(n);
        }}
      />
      {suffix && <small>{suffix}</small>}
    </label>
  );
}

function ColorField({ label, value, onChange }: { label: string; value: string; onChange(value: string): void }) {
  const none = value === "none";
  return (
    <label className="f color" title={label}>
      <input type="color" value={none ? "#ffffff" : value} onChange={(e) => onChange(e.target.value)} aria-label={label} />
      <span>{none ? "None" : value.toUpperCase()}</span>
    </label>
  );
}

function Swatches({ colors, value, onChange, allowNone }: { colors: string[]; value: string; onChange(value: string): void; allowNone?: boolean }) {
  return (
    <div className="colors">
      {colors.map((c) => (
        <button type="button" key={c} className={c === value ? "on" : undefined} style={{ background: c }} onClick={() => onChange(c)} aria-label={c} />
      ))}
      {allowNone && (
        <button type="button" className={`none${value === "none" ? " on" : ""}`} onClick={() => onChange("none")} aria-label="None" title="None" />
      )}
    </div>
  );
}

function Seg<T extends string>({ options, value, onChange }: { options: { value: T; label: React.ReactNode; title?: string }[]; value: T | null; onChange(value: T): void }) {
  return (
    <div className="seg">
      {options.map((o) => (
        <button type="button" key={o.value} className={o.value === value ? "on" : undefined} title={o.title} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Toggles({ items }: { items: { label: React.ReactNode; title: string; on: boolean; toggle(): void }[] }) {
  return (
    <div className="seg">
      {items.map((item) => (
        <button type="button" key={item.title} className={item.on ? "on" : undefined} title={item.title} aria-pressed={item.on} onClick={item.toggle}>
          {item.label}
        </button>
      ))}
    </div>
  );
}

function withOption(list: number[], value: number): number[] {
  return list.includes(value) ? list : [...list, value].sort((a, b) => a - b);
}

const DASHES: { value: Dash; label: string }[] = [
  { value: "solid", label: "Solid" },
  { value: "dashed", label: "Dashed" },
  { value: "dotted", label: "Dotted" },
];

export interface PropertiesPanelProps {
  editor: Editor;
  onDuplicate(): void;
  onDelete(): void;
  onOrder(front: boolean): void;
}

export function PropertiesPanel({ editor, onDuplicate, onDelete, onOrder }: PropertiesPanelProps) {
  const { page, selection } = editor;
  const ids = new Set(selection);
  const nodes = page.nodes.filter((n) => ids.has(n.id));
  const edges = page.edges.filter((e) => ids.has(e.id));
  const node = nodes[0];
  const edge = edges[0];

  const patchNodes = (patch: (n: DiagramNode) => Partial<DiagramNode>, merge: string) =>
    editor.changePage((p) => ({ ...p, nodes: p.nodes.map((n) => (ids.has(n.id) ? { ...n, ...patch(n) } : n)) }), { merge: `prop:${merge}:${selection.join()}` });
  const patchStyle = (style: Partial<NodeStyle>, merge: string) =>
    editor.changePage((p) => ({ ...p, nodes: p.nodes.map((n) => (ids.has(n.id) ? restyleNode(n, style) : n)) }), { merge: `prop:${merge}:${selection.join()}` });
  const patchEdges = (patch: Partial<DiagramEdge>, merge: string) =>
    editor.changePage((p) => ({ ...p, edges: p.edges.map((e) => (ids.has(e.id) ? { ...e, ...patch } : e)) }), { merge: `prop:${merge}:${selection.join()}` });

  if (node) {
    const s = node.style;
    const single = nodes.length === 1 && edges.length === 0;
    const hasBody = nodes.some((n) => n.type !== "image" && n.type !== "text");
    const weight = Math.round(s.strokeWidth * PT * 100) / 100;
    const size = Math.round(s.fontSize * PT * 100) / 100;
    return (
      <div className="props">
        <div className="sec">
          <h4>{single ? node.name : `${selection.length} selected`}</h4>
          {single && (
            <textarea className="f text" rows={2} value={node.text} placeholder="Text" aria-label="Text" onChange={(e) => patchNodes(() => ({ text: e.target.value }), "text")} />
          )}
        </div>
        {single && (
          <div className="sec">
            <h4>Size &amp; position</h4>
            <div className="row">
              <NumberField label="X" suffix="in" value={node.x / PX_PER_INCH} onChange={(v) => patchNodes(() => ({ x: v * PX_PER_INCH }), "x")} />
              <NumberField label="Y" suffix="in" value={node.y / PX_PER_INCH} onChange={(v) => patchNodes(() => ({ y: v * PX_PER_INCH }), "y")} />
            </div>
            <div className="row">
              <NumberField label="W" suffix="in" min={0.05} value={node.w / PX_PER_INCH} onChange={(v) => patchNodes(() => ({ w: v * PX_PER_INCH }), "w")} />
              <NumberField label="H" suffix="in" min={0.05} value={node.h / PX_PER_INCH} onChange={(v) => patchNodes(() => ({ h: v * PX_PER_INCH }), "h")} />
            </div>
            <div className="row">
              <NumberField label="∠" suffix="°" step={15} value={node.angle} onChange={(v) => patchNodes(() => ({ angle: ((((v + 180) % 360) + 360) % 360) - 180 }), "angle")} />
            </div>
          </div>
        )}
        {hasBody && (
          <div className="sec">
            <h4>Fill &amp; line</h4>
            <div className="row">
              <ColorField label="Fill colour" value={s.fill} onChange={(fill) => patchStyle({ fill }, "fill")} />
              <ColorField label="Line colour" value={s.stroke} onChange={(stroke) => patchStyle({ stroke }, "stroke")} />
            </div>
            <Swatches colors={FILLS} value={s.fill} onChange={(fill) => patchStyle({ fill }, "fill")} allowNone />
            <Swatches colors={LINES} value={s.stroke} onChange={(stroke) => patchStyle({ stroke }, "stroke")} allowNone />
            <div className="row" style={{ marginTop: 8 }}>
              <select className="f" value={weight} aria-label="Line weight" onChange={(e) => patchStyle({ strokeWidth: Number(e.target.value) / PT }, "weight")}>
                {withOption(WEIGHTS, weight).map((w) => (
                  <option key={w} value={w}>
                    {w} pt
                  </option>
                ))}
              </select>
              <select className="f" value={s.dash} aria-label="Line style" onChange={(e) => patchStyle({ dash: e.target.value as Dash }, "dash")}>
                {DASHES.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
        <div className="sec">
          <h4>Text</h4>
          <div className="row">
            <select className="f sans" value={s.fontFamily} aria-label="Font" onChange={(e) => patchStyle({ fontFamily: e.target.value }, "font")}>
              {(FONTS.includes(s.fontFamily) ? FONTS : [s.fontFamily, ...FONTS]).map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
            <select className="f" value={size} aria-label="Font size" onChange={(e) => patchStyle({ fontSize: Number(e.target.value) / PT }, "size")}>
              {withOption(SIZES, size).map((v) => (
                <option key={v} value={v}>
                  {v} pt
                </option>
              ))}
            </select>
          </div>
          <div className="row">
            <Toggles
              items={[
                { label: <b>B</b>, title: "Bold", on: s.bold, toggle: () => patchStyle({ bold: !s.bold }, "bold") },
                { label: <i>I</i>, title: "Italic", on: s.italic, toggle: () => patchStyle({ italic: !s.italic }, "italic") },
                { label: <u>U</u>, title: "Underline", on: s.underline, toggle: () => patchStyle({ underline: !s.underline }, "underline") },
              ]}
            />
            <Seg
              value={s.align}
              onChange={(align) => patchStyle({ align }, "align")}
              options={[
                { value: "left", label: "L", title: "Align left" },
                { value: "center", label: "C", title: "Centre" },
                { value: "right", label: "R", title: "Align right" },
              ]}
            />
            <Seg
              value={s.verticalAlign ?? "middle"}
              onChange={(verticalAlign) => patchStyle({ verticalAlign }, "verticalAlign")}
              options={[
                { value: "top", label: "T", title: "Align top" },
                { value: "middle", label: "M", title: "Align middle" },
                { value: "bottom", label: "B", title: "Align bottom" },
              ]}
            />
          </div>
          <div className="row">
            <ColorField label="Text colour" value={s.textColor} onChange={(textColor) => patchStyle({ textColor }, "textColor")} />
          </div>
        </div>
        <div className="sec">
          <h4>Arrange</h4>
          <div className="seg">
            <button type="button" onClick={() => onOrder(true)}>Front</button>
            <button type="button" onClick={() => onOrder(false)}>Back</button>
            <button type="button" onClick={onDuplicate}>Duplicate</button>
            <button type="button" onClick={onDelete}>Delete</button>
          </div>
        </div>
      </div>
    );
  }

  if (edge) {
    const weight = Math.round(edge.strokeWidth * PT * 100) / 100;
    return (
      <div className="props">
        <div className="sec">
          <h4>{edges.length === 1 ? "Connector" : `${edges.length} connectors`}</h4>
          {edges.length === 1 && <input className="f text" value={edge.text} placeholder="Label" aria-label="Label" onChange={(e) => patchEdges({ text: e.target.value }, "text")} />}
        </div>
        <div className="sec">
          <h4>Line</h4>
          <div className="row">
            <ColorField label="Line colour" value={edge.stroke} onChange={(stroke) => patchEdges({ stroke }, "stroke")} />
            <select className="f" value={weight} aria-label="Line weight" onChange={(e) => patchEdges({ strokeWidth: Number(e.target.value) / PT }, "weight")}>
              {withOption(WEIGHTS, weight).map((w) => (
                <option key={w} value={w}>
                  {w} pt
                </option>
              ))}
            </select>
          </div>
          <Swatches colors={LINES} value={edge.stroke} onChange={(stroke) => patchEdges({ stroke }, "stroke")} />
          <div style={{ marginTop: 8 }}>
            <Seg value={edge.dash} onChange={(dash) => patchEdges({ dash }, "dash")} options={DASHES} />
          </div>
        </div>
        <div className="sec">
          <h4>Route</h4>
          <Seg
            value={edge.routing}
            onChange={(routing) => patchEdges({ routing, waypoints: undefined }, "routing")}
            options={[
              { value: "orthogonal", label: "Orthogonal" },
              { value: "straight", label: "Straight" },
            ]}
          />
          <div style={{ marginTop: 8 }}>
            <Toggles
              items={[
                { label: "← Start arrow", title: "Arrow at the start", on: edge.startArrow, toggle: () => patchEdges({ startArrow: !edge.startArrow }, "start") },
                { label: "End arrow →", title: "Arrow at the end", on: edge.endArrow, toggle: () => patchEdges({ endArrow: !edge.endArrow }, "end") },
              ]}
            />
          </div>
        </div>
        <div className="sec">
          <h4>Arrange</h4>
          <div className="seg">
            <button type="button" onClick={onDelete}>Delete</button>
          </div>
        </div>
      </div>
    );
  }

  const preset = Object.entries(PAGE_SIZES).find(([, s]) => Math.abs(s.width - page.width) < 2 && Math.abs(s.height - page.height) < 2)?.[0] ?? "";
  return (
    <div className="props">
      <div className="sec">
        <h4>Page</h4>
        <input className="f text" value={page.name} aria-label="Page name" onChange={(e) => editor.changePage((p) => ({ ...p, name: e.target.value }), { merge: "page:name" })} />
      </div>
      <div className="sec">
        <h4>Size</h4>
        <select
          className="f sans"
          style={{ width: "100%", marginBottom: 6 }}
          value={preset}
          aria-label="Page size"
          onChange={(e) => {
            const size = PAGE_SIZES[e.target.value as keyof typeof PAGE_SIZES];
            if (size) editor.changePage((p) => ({ ...p, width: size.width, height: size.height }));
          }}
        >
          {preset === "" && <option value="">Custom</option>}
          {Object.keys(PAGE_SIZES).map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
        <div className="row">
          <NumberField label="W" suffix="in" min={1} step={0.5} value={page.width / PX_PER_INCH} onChange={(v) => editor.changePage((p) => ({ ...p, width: Math.round(v * PX_PER_INCH) }), { merge: "page:w" })} />
          <NumberField label="H" suffix="in" min={1} step={0.5} value={page.height / PX_PER_INCH} onChange={(v) => editor.changePage((p) => ({ ...p, height: Math.round(v * PX_PER_INCH) }), { merge: "page:h" })} />
        </div>
      </div>
      <div className="sec hint-block">
        <p>Drag a shape from the left onto the page. Use the Connector tool to join shapes.</p>
        <p>Select a shape to change its colours, line and text here.</p>
      </div>
    </div>
  );
}
