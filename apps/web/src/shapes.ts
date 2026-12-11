/** The shapes offered in the left panel. */
import { DEFAULT_STYLE, newId, type DiagramNode, type NodeStyle } from "@openvisio/core";
import { NETWORK_ICONS } from "./networkIcons.js";

export interface ShapeDef {
  key: string;
  name: string;
  category: string;
  /** Geometry type of the node this creates. */
  type: string;
  w: number;
  h: number;
  style?: Partial<NodeStyle>;
  text?: string;
  /** Picture for image shapes, as a `data:` URL. */
  image?: string;
  /** Extra words the search matches. */
  keywords?: string;
}

const BLUE = { fill: "#dbe9f7", stroke: "#177dcc" };
const ORANGE = { fill: "#fde7c7", stroke: "#e08a00" };
const GREEN = { fill: "#d8f0e0", stroke: "#22995a" };
const PURPLE = { fill: "#ece1f7", stroke: "#8a4fc9" };
const RED = { fill: "#fadcdc", stroke: "#d64545" };
const NO_BODY = { fill: "none", stroke: "none" };

function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

export const BUILT_IN: ShapeDef[] = [
  { key: "flow-process", name: "Process", category: "Flowchart", type: "rect", w: 144, h: 72, style: BLUE },
  { key: "flow-decision", name: "Decision", category: "Flowchart", type: "diamond", w: 144, h: 96, style: ORANGE },
  { key: "flow-terminator", name: "Start / End", category: "Flowchart", type: "terminator", w: 144, h: 48, style: GREEN, keywords: "terminator" },
  { key: "flow-data", name: "Data", category: "Flowchart", type: "parallelogram", w: 144, h: 60, style: PURPLE, keywords: "input output" },
  { key: "flow-document", name: "Document", category: "Flowchart", type: "document", w: 144, h: 72, style: RED },
  { key: "flow-subprocess", name: "Subprocess", category: "Flowchart", type: "subprocess", w: 144, h: 60, keywords: "predefined" },
  { key: "flow-database", name: "Data store", category: "Flowchart", type: "cylinder", w: 96, h: 96, style: BLUE, keywords: "database cylinder" },
  { key: "basic-rect", name: "Rectangle", category: "Basic", type: "rect", w: 144, h: 96, keywords: "box square" },
  { key: "basic-rounded", name: "Rounded rectangle", category: "Basic", type: "rounded", w: 144, h: 96 },
  { key: "basic-ellipse", name: "Ellipse", category: "Basic", type: "ellipse", w: 120, h: 96, keywords: "circle oval" },
  { key: "basic-triangle", name: "Triangle", category: "Basic", type: "triangle", w: 120, h: 96 },
  { key: "basic-hexagon", name: "Hexagon", category: "Basic", type: "hexagon", w: 144, h: 96 },
  { key: "basic-text", name: "Text", category: "Basic", type: "text", w: 144, h: 36, text: "Text", style: NO_BODY, keywords: "label" },
  {
    key: "basic-container",
    name: "Container",
    category: "Basic",
    type: "rounded",
    w: 384,
    h: 264,
    text: "Container",
    // Light, with the title at the top, so what is inside stays readable.
    style: { fill: "#f6f8fa", stroke: "#8b96a3", dash: "dashed", verticalAlign: "top", bold: true },
    keywords: "zone group frame boundary swimlane lane area region subnet vlan site",
  },
  ...NETWORK_ICONS.map(
    (icon): ShapeDef => ({
      key: `icon-${icon.id}`,
      name: icon.name,
      category: icon.cat,
      type: "image",
      w: 64,
      h: 64,
      text: icon.name,
      style: NO_BODY,
      image: svgDataUrl(icon.svg),
      keywords: `${icon.zh} ${icon.id}`,
    }),
  ),
];

export const CATEGORIES: string[] = [...new Set(BUILT_IN.map((s) => s.category))];

/** Data-transfer type used when dragging a shape from the panel. */
export const DRAG_TYPE = "application/x-openvisio-shape";

/** A new node for a shape definition, centred on a page point. */
export function createNode(def: ShapeDef, cx: number, cy: number): DiagramNode {
  const node: DiagramNode = {
    id: newId(),
    type: def.type,
    name: def.name,
    x: Math.round(cx - def.w / 2),
    y: Math.round(cy - def.h / 2),
    w: def.w,
    h: def.h,
    angle: 0,
    text: def.text ?? "",
    style: { ...DEFAULT_STYLE, ...def.style },
  };
  if (def.image) node.image = { dataUrl: def.image };
  return node;
}

/** Short names the AI agent uses for shapes: "process", "decision", "router", ... */
const AI_KEYS = new Map<string, ShapeDef>(
  BUILT_IN.map((def) => [
    def.type === "image"
      ? def.key.replace(/^icon-/, "")
      : def.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
    def,
  ]),
);

/** Words models use for shapes that the library names differently. */
const SYNONYMS: Record<string, string> = {
  start: "start-end", end: "start-end", stop: "start-end", begin: "start-end", terminal: "start-end", oval: "ellipse", circle: "ellipse",
  rect: "rectangle", box: "rectangle", square: "rectangle", step: "process", action: "process", task: "process", activity: "process",
  condition: "decision", choice: "decision", diamond: "decision", question: "decision", db: "data-store", database: "data-store", storage: "data-store",
  io: "data", input: "data", output: "data", report: "document", note: "text", title: "text", caption: "text",
  group: "container", zone: "container", frame: "container", swimlane: "container", lane: "container", boundary: "container",
};

/** Find a shape by the name the AI agent gave it; forgiving about spelling, prefixes and other tools' names. */
export function findAiShape(name: string): ShapeDef | undefined {
  const slug = name.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!slug) return undefined;
  const bare = slug.replace(/^(icon|flow|flowchart|basic|shape)-/, "");
  const direct = AI_KEYS.get(slug) ?? AI_KEYS.get(bare) ?? BUILT_IN.find((d) => d.key === slug || d.name.toLowerCase() === name.toLowerCase().trim());
  if (direct) return direct;
  const synonym = SYNONYMS[bare] ?? SYNONYMS[bare.replace(/s$/, "")];
  if (synonym && AI_KEYS.has(synonym)) return AI_KEYS.get(synonym);
  // The library's own search words, then its geometry names, e.g. "cylinder" or "parallelogram".
  const words = bare.split("-");
  return (
    BUILT_IN.find((d) => d.keywords?.toLowerCase().split(/\s+/).includes(bare)) ??
    BUILT_IN.find((d) => d.type === bare && d.type !== "image") ??
    (words.length > 1 ? BUILT_IN.find((d) => d.type === "image" && words.every((w) => `${d.key} ${d.name} ${d.keywords ?? ""}`.toLowerCase().includes(w))) : undefined)
  );
}

/** The shape list given to the AI agent, grouped by category. */
export const AI_CATALOGUE: string = CATEGORIES.map((category) => {
  const keys = [...AI_KEYS].filter(([, def]) => def.category === category).map(([key]) => key);
  return `${category}: ${keys.join(", ")}`;
}).join("\n");
