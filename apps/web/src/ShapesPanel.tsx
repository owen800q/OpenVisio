import { useMemo, useRef, useState } from "react";
import { nodeOutline, pathData } from "@openvisio/core";
import { IMAGE_TYPES } from "./files.js";
import { BUILT_IN, CATEGORIES, DRAG_TYPE, type ShapeDef } from "./shapes.js";
import type { CustomShape } from "./storage.js";

function Preview({ def }: { def: ShapeDef }) {
  if (def.image) return <img className="tile" src={def.image} alt="" draggable={false} />;
  if (def.type === "text") return <span className="tile tile-text">T</span>;
  const w = 22;
  const h = Math.max(10, Math.min(16, (w * def.h) / def.w));
  const outline = nodeOutline({ type: def.type, w, h });
  return (
    <svg className="tile" viewBox={`-1 ${-1 - (16 - h) / 2} 24 18`}>
      <path d={pathData(outline.filter((s) => s.closed))} fill={def.style?.fill ?? "#ffffff"} />
      <path d={pathData(outline)} fill="none" stroke={def.style?.stroke ?? "#232a31"} strokeWidth={1.4} strokeLinejoin="round" />
    </svg>
  );
}

export interface ShapesPanelProps {
  customShapes: CustomShape[];
  onUpload(files: File[]): void;
  onRemoveCustom(id: string): void;
  /** Place a shape in the middle of the view. */
  onPlace(key: string): void;
  /** Shown above the search box. */
  header?: React.ReactNode;
}

export function ShapesPanel({ customShapes, onUpload, onRemoveCustom, onPlace, header }: ShapesPanelProps) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const fileRef = useRef<HTMLInputElement>(null);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matches = (def: ShapeDef) =>
      (category === null || def.category === category) &&
      (q === "" || `${def.name} ${def.category} ${def.keywords ?? ""}`.toLowerCase().includes(q));
    return CATEGORIES.map((name) => ({ name, items: BUILT_IN.filter((d) => d.category === name && matches(d)) })).filter((g) => g.items.length > 0);
  }, [query, category]);

  const dragStart = (key: string) => (e: React.DragEvent) => {
    e.dataTransfer.setData(DRAG_TYPE, key);
    e.dataTransfer.effectAllowed = "copy";
  };
  const toggle = (name: string) =>
    setClosed((c) => {
      const next = new Set(c);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  const searching = query.trim() !== "";
  const mine = customShapes.filter((s) => !searching || s.name.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <aside className="left">
      {header}
      <div className="tip">Drag or double-click to place on the page</div>
      <input className="search" type="search" placeholder="Search shapes or category" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search shapes" />
      <div className="stencils">
        <button type="button" className={`tag${category === null ? " on" : ""}`} onClick={() => setCategory(null)}>
          All
        </button>
        {CATEGORIES.map((name) => (
          <button type="button" key={name} className={`tag${category === name ? " on" : ""}`} onClick={() => setCategory(category === name ? null : name)}>
            {name}
          </button>
        ))}
      </div>
      <div className="shape-list">
        {groups.map((group) => {
          const open = searching || category !== null || !closed.has(group.name);
          return (
            <section key={group.name}>
              <button type="button" className="cat" onClick={() => toggle(group.name)} aria-expanded={open}>
                <span>
                  {group.name} <small>{group.items.length}</small>
                </span>
                <span>{open ? "▾" : "▸"}</span>
              </button>
              {open &&
                group.items.map((def) => (
                  <div key={def.key} className="item" draggable onDragStart={dragStart(def.key)} onDoubleClick={() => onPlace(def.key)} title={`${def.name}: drag onto the page`}>
                    <Preview def={def} />
                    <span className="n">{def.name}</span>
                  </div>
                ))}
            </section>
          );
        })}
        {groups.length === 0 && mine.length === 0 && <div className="empty">No shapes match “{query}”.</div>}
        {(category === null || searching) && (
          <section>
            <div className="cat">
              <span>
                My Shapes <small>{customShapes.length}</small>
              </span>
            </div>
            <div className="mine">
              {mine.map((shape) => (
                <div key={shape.id} className="mine-item" draggable onDragStart={dragStart(`custom-${shape.id}`)} onDoubleClick={() => onPlace(`custom-${shape.id}`)} title={shape.name}>
                  <img src={shape.dataUrl} alt="" draggable={false} />
                  <span>{shape.name}</span>
                  <button type="button" className="mine-remove" aria-label={`Remove ${shape.name}`} onClick={() => onRemoveCustom(shape.id)}>
                    ×
                  </button>
                </div>
              ))}
              <button type="button" className="mine-item add" onClick={() => fileRef.current?.click()}>
                <b>+</b>
                <span>Upload</span>
              </button>
            </div>
            <div className="tip">Your pictures stay in this browser.</div>
            <input
              ref={fileRef}
              type="file"
              hidden
              multiple
              accept={IMAGE_TYPES.join(",")}
              onChange={(e) => {
                onUpload([...(e.target.files ?? [])]);
                e.target.value = "";
              }}
            />
          </section>
        )}
      </div>
    </aside>
  );
}
