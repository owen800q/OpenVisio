/** Writes a diagram as a .vsdx package. */
import { strToU8, zipSync } from "fflate";
import type { Segment, SubPath } from "../geometry.js";
import { nodeOutline } from "./library.js";
import {
  PX_PER_INCH,
  activeRuns,
  isNodeEnd,
  type Dash,
  type Diagram,
  type DiagramEdge,
  type DiagramNode,
  type DiagramPage,
  type FillGradient,
  type NodeStyle,
} from "./model.js";
import { edgeLabel, routePage, type Point } from "./routing.js";
import { DOCUMENT_XML, WINDOWS_XML } from "./template.js";

export interface WriteOptions {
  /**
   * Visio stores pictures as bitmaps. Return PNG or JPEG bytes for an image
   * `data:` URL, for example an SVG drawn to a canvas. Without it, PNG, JPEG
   * and GIF data URLs are embedded as they are and other pictures are
   * written as plain rectangles.
   */
  rasterize?: (dataUrl: string) => { bytes: Uint8Array; extension: "png" | "jpeg" } | undefined;
  /** Shown as the document title in file properties. */
  title?: string;
}

const NS_MAIN = "http://schemas.microsoft.com/office/visio/2012/main";
const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const XML_HEAD = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`;

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/'/g, "&apos;")
    .replace(/"/g, "&quot;")
    // Characters XML 1.0 cannot carry.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
}

function num(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Math.round(value * 1e8) / 1e8;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

const inch = (px: number) => px / PX_PER_INCH;

function cell(name: string, value: string | number, extra = ""): string {
  return `<Cell N='${name}' V='${typeof value === "number" ? num(value) : esc(value)}'${extra}/>`;
}

const LINE_PATTERN: Record<Dash, number> = { solid: 1, dashed: 2, dotted: 3 };

function colorCell(name: string, color: string): string {
  return /^#[0-9a-f]{6}$/i.test(color) ? cell(name, color.toLowerCase()) : "";
}

/** Radial gradient starts Visio knows (FillGradientDir 1 to 7), as fractions of the box from the top-left. */
const RADIAL_ORIGINS: [number, number, number][] = [
  [1, 1, 1],
  [2, 0, 1],
  [3, 0.5, 0.5],
  [4, 0.5, 1],
  [5, 0.5, 0],
  [6, 1, 0],
  [7, 0, 0],
];

function gradientCells(g: FillGradient): { cells: string[]; section: string } {
  const cells = [cell("FillGradientEnabled", 1)];
  if (g.kind === "radial") {
    const [ox, oy] = g.origin ?? [0.5, 0.5];
    const best = RADIAL_ORIGINS.reduce((a, b) => (Math.hypot(b[1] - ox, b[2] - oy) < Math.hypot(a[1] - ox, a[2] - oy) ? b : a));
    cells.push(cell("FillGradientDir", best[0]), cell("FillGradientAngle", 0));
  } else {
    cells.push(cell("FillGradientDir", 0), cell("FillGradientAngle", (g.angle * Math.PI) / 180));
  }
  cells.push(cell("RotateGradientWithShape", 1));
  const rows = g.stops
    .filter((stop) => /^#[0-9a-f]{6}$/i.test(stop.color))
    .slice(0, 10)
    .map(
      (stop, i) =>
        `<Row IX='${i}'>${colorCell("GradientStopColor", stop.color)}${cell("GradientStopColorTrans", 1 - (stop.opacity ?? 1))}` +
        `${cell("GradientStopPosition", Math.max(0, Math.min(1, stop.offset)))}</Row>`,
    )
    .join("");
  return { cells, section: `<Section N='FillGradient'>${rows}</Section>` };
}

function userRow(name: string, value: string): string {
  return `<Row N='${name}'><Cell N='Value' V='${esc(value)}' U='STR'/></Row>`;
}

function decodeDataUrl(dataUrl: string): { mime: string; bytes: Uint8Array } | undefined {
  const match = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(dataUrl);
  if (!match) return undefined;
  const [, mime = "", base64, payload = ""] = match;
  try {
    if (base64) {
      const binary = atob(payload);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return { mime, bytes };
    }
    return { mime, bytes: strToU8(decodeURIComponent(payload)) };
  } catch {
    return undefined;
  }
}

const BITMAP_TYPES: Record<string, "png" | "jpeg" | "gif"> = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/gif": "gif",
};

interface Media {
  name: string;
  bytes: Uint8Array;
  extension: string;
}

interface PageOutput {
  xml: string;
  /** Relationship id to media file name. */
  rels: { id: string; target: string }[];
}

class Writer {
  media: Media[] = [];
  private mediaByUrl = new Map<string, Media | null>();

  constructor(private options: WriteOptions) {}

  private mediaFor(dataUrl: string): Media | undefined {
    const known = this.mediaByUrl.get(dataUrl);
    if (known !== undefined) return known ?? undefined;
    let found: { bytes: Uint8Array; extension: string } | undefined = this.options.rasterize?.(dataUrl);
    if (!found) {
      const decoded = decodeDataUrl(dataUrl);
      const extension = decoded ? BITMAP_TYPES[decoded.mime] : undefined;
      if (decoded && extension) found = { bytes: decoded.bytes, extension };
    }
    const media = found ? { ...found, name: `image${this.media.length + 1}.${found.extension}` } : null;
    if (media) this.media.push(media);
    this.mediaByUrl.set(dataUrl, media);
    return media ?? undefined;
  }

  private geometry(subPaths: SubPath[], w: number, h: number, noFill: boolean): string {
    const rx = (x: number) => num(w > 0 ? x / w : 0);
    const ry = (y: number) => num(h > 0 ? 1 - y / h : 0);
    return subPaths
      .map((sub, ix) => {
        const rows = sub.segments
          .map((s: Segment, i) => {
            const row = i + 1;
            if (s.k === "M") return `<Row T='RelMoveTo' IX='${row}'><Cell N='X' V='${rx(s.x)}'/><Cell N='Y' V='${ry(s.y)}'/></Row>`;
            if (s.k === "L") return `<Row T='RelLineTo' IX='${row}'><Cell N='X' V='${rx(s.x)}'/><Cell N='Y' V='${ry(s.y)}'/></Row>`;
            return (
              `<Row T='RelCubBezTo' IX='${row}'><Cell N='X' V='${rx(s.x)}'/><Cell N='Y' V='${ry(s.y)}'/>` +
              `<Cell N='A' V='${rx(s.x1)}'/><Cell N='B' V='${ry(s.y1)}'/><Cell N='C' V='${rx(s.x2)}'/><Cell N='D' V='${ry(s.y2)}'/></Row>`
            );
          })
          .join("");
        return (
          `<Section N='Geometry' IX='${ix}'>${cell("NoFill", noFill || !sub.closed ? 1 : 0)}${cell("NoLine", 0)}` +
          `${cell("NoShow", 0)}${cell("NoSnap", 0)}${cell("NoQuickDrag", 0)}${rows}</Section>`
        );
      })
      .join("");
  }

  private textSections(style: NodeStyle, node?: DiagramNode): { sections: string; text: string } {
    const align = style.align === "left" ? 0 : style.align === "right" ? 2 : 1;
    const charRow = (ix: number, f: { fontFamily: string; fontSize: number; textColor: string; bold: boolean; italic: boolean; underline: boolean }) => {
      const bits = (f.bold ? 1 : 0) | (f.italic ? 2 : 0) | (f.underline ? 4 : 0);
      return (
        `<Row IX='${ix}'>${cell("Font", f.fontFamily)}${colorCell("Color", f.textColor)}` +
        `${cell("Style", bits)}${cell("Size", f.fontSize / PX_PER_INCH, " U='PT'")}</Row>`
      );
    };
    const rows = [charRow(0, style)];
    let text = node?.text ? esc(node.text) : "";
    const runs = node ? activeRuns(node) : undefined;
    if (runs) {
      // One Character row per distinct format; `cp` markers switch between them.
      const formatKey = (f: { fontFamily: string; fontSize: number; textColor: string; bold: boolean; italic: boolean; underline: boolean }) =>
        JSON.stringify([f.fontFamily, f.fontSize, f.textColor, f.bold, f.italic, f.underline]);
      const keys = new Map<string, number>([[formatKey(style), 0]]);
      const parts: string[] = [];
      for (const run of runs) {
        const f = {
          fontFamily: run.fontFamily ?? style.fontFamily,
          fontSize: run.fontSize ?? style.fontSize,
          textColor: run.color ?? style.textColor,
          bold: run.bold ?? style.bold,
          italic: run.italic ?? style.italic,
          underline: run.underline ?? style.underline,
        };
        const key = formatKey(f);
        let ix = keys.get(key);
        if (ix === undefined) {
          ix = rows.length;
          keys.set(key, ix);
          rows.push(charRow(ix, f));
        }
        parts.push(`<cp IX='${ix}'/>${esc(run.text)}`);
      }
      text = parts.join("");
    }
    return {
      sections:
        `<Section N='Character'>${rows.join("")}</Section>` +
        `<Section N='Paragraph'><Row IX='0'>${cell("HorzAlign", align)}</Row></Section>`,
      text,
    };
  }

  private node(node: DiagramNode, id: number, pageHeight: number, rels: PageOutput["rels"]): string {
    const w = inch(node.w);
    const h = inch(node.h);
    const cells = [
      cell("PinX", inch(node.x + node.w / 2)),
      cell("PinY", inch(pageHeight - (node.y + node.h / 2))),
      cell("Width", w),
      cell("Height", h),
      cell("LocPinX", w / 2, " F='Width*0.5'"),
      cell("LocPinY", h / 2, " F='Height*0.5'"),
      // Visio angles are counter-clockwise radians; the model is clockwise degrees.
      cell("Angle", (-node.angle * Math.PI) / 180),
      cell("FlipX", 0),
      cell("FlipY", 0),
      cell("ResizeMode", 0),
    ];
    const user = [userRow("OpenVisioType", node.type), userRow("OpenVisioName", node.name), userRow("OpenVisioId", node.id)];
    const media = node.image ? this.mediaFor(node.image.dataUrl) : undefined;
    if (node.image) user.push(userRow("OpenVisioImage", node.image.dataUrl));
    const isPicture = node.type === "image" && media !== undefined;
    const hasFill = node.style.fill !== "none" && node.type !== "text" && !isPicture;
    const hasLine = node.style.stroke !== "none" && node.type !== "text" && !isPicture;

    cells.push(cell("FillPattern", hasFill ? 1 : 0));
    if (hasFill) cells.push(colorCell("FillForegnd", node.style.fill));
    const gradient = hasFill && node.style.gradient ? gradientCells(node.style.gradient) : undefined;
    if (gradient) cells.push(...gradient.cells);
    if (!isPicture && (node.style.rounding ?? 0) > 0) cells.push(cell("Rounding", inch(node.style.rounding ?? 0)));
    cells.push(cell("LinePattern", hasLine ? LINE_PATTERN[node.style.dash] : 0));
    if (hasLine) cells.push(colorCell("LineColor", node.style.stroke));
    cells.push(cell("LineWeight", inch(node.style.strokeWidth)));
    const vAlign = node.style.verticalAlign;
    cells.push(cell("VerticalAlign", vAlign === "top" ? 0 : vAlign === "bottom" ? 2 : 1));

    let foreign = "";
    if (isPicture && media) {
      const relId = `rId${rels.length + 1}`;
      rels.push({ id: relId, target: `../media/${media.name}` });
      cells.push(cell("ImgOffsetX", 0), cell("ImgOffsetY", 0), cell("ImgWidth", w), cell("ImgHeight", h));
      foreign = `<ForeignData ForeignType='Bitmap' CompressionType='${media.extension.toUpperCase()}'><Rel r:id='${relId}'/></ForeignData>`;
    }
    if (node.type === "image") {
      // Captions of pictures sit under the picture.
      const textHeight = inch(node.style.fontSize * 1.6);
      const textWidth = Math.max(w, inch(160));
      cells.push(
        cell("TxtPinX", w / 2),
        cell("TxtPinY", -textHeight / 2),
        cell("TxtWidth", textWidth),
        cell("TxtHeight", textHeight),
        cell("TxtLocPinX", textWidth / 2),
        cell("TxtLocPinY", textHeight / 2),
      );
    }

    const type = isPicture ? "Foreign" : "Shape";
    const text = this.textSections(node.style, node);
    return (
      `<Shape ID='${id}' NameU='${esc(node.name || "Shape")}.${id}' Type='${type}' LineStyle='3' FillStyle='3' TextStyle='3'>` +
      cells.join("") +
      `<Section N='User'>${user.join("")}</Section>` +
      text.sections +
      (gradient?.section ?? "") +
      // Corners are written as the Rounding cell, so the outline itself stays straight.
      (isPicture ? "" : this.geometry(nodeOutline(node, false), node.w, node.h, !hasFill)) +
      foreign +
      (text.text ? `<Text>${text.text}</Text>` : "") +
      `</Shape>`
    );
  }

  private edge(edge: DiagramEdge, id: number, route: Point[], pageHeight: number): string {
    // Work in Visio page inches with y up.
    const pts = route.map(([x, y]): Point => [inch(x), inch(pageHeight - y)]);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const w = Math.max(Math.max(...xs) - minX, 0.01);
    const h = Math.max(Math.max(...ys) - minY, 0.01);
    const begin = pts[0] as Point;
    const end = pts[pts.length - 1] as Point;
    const label = edgeLabel(edge, route);
    const labelX = inch(label.x);
    const labelY = inch(pageHeight - label.y);
    const textWidth = inch(Math.max(40, (edge.text.length * 8 + 12) * (label.fontSize / 12)));
    const textHeight = inch(label.fontSize * 1.7);
    const cells = [
      cell("PinX", minX + w / 2),
      cell("PinY", minY + h / 2),
      cell("Width", w),
      cell("Height", h),
      cell("LocPinX", w / 2),
      cell("LocPinY", h / 2),
      cell("Angle", 0),
      cell("BeginX", begin[0]),
      cell("BeginY", begin[1]),
      cell("EndX", end[0]),
      cell("EndY", end[1]),
      cell("ObjType", 2),
      cell("FillPattern", 0),
      cell("LinePattern", LINE_PATTERN[edge.dash]),
      colorCell("LineColor", edge.stroke),
      cell("LineWeight", inch(edge.strokeWidth)),
      cell("BeginArrow", edge.startArrow ? 4 : 0),
      cell("EndArrow", edge.endArrow ? 4 : 0),
      cell("TxtPinX", labelX - minX),
      cell("TxtPinY", labelY - minY),
      cell("TxtWidth", textWidth),
      cell("TxtHeight", textHeight),
      cell("TxtLocPinX", textWidth / 2),
      cell("TxtLocPinY", textHeight / 2),
      cell("TextBkgnd", 2),
    ];
    // Bend points and fixed glue points come back from the saved path on import.
    const keep = [
      edge.waypoints?.length ? "waypoints" : "",
      isNodeEnd(edge.from) && edge.from.at ? "begin" : "",
      isNodeEnd(edge.to) && edge.to.at ? "end" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const rows = pts
      .map(([x, y], i) => `<Row T='${i === 0 ? "MoveTo" : "LineTo"}' IX='${i + 1}'><Cell N='X' V='${num(x - minX)}'/><Cell N='Y' V='${num(y - minY)}'/></Row>`)
      .join("");
    return (
      `<Shape ID='${id}' NameU='Connector.${id}' Type='Shape' LineStyle='3' FillStyle='3' TextStyle='3'>` +
      cells.join("") +
      `<Section N='User'>${userRow("OpenVisioType", "connector")}${userRow("OpenVisioRouting", edge.routing)}${userRow("OpenVisioId", edge.id)}${keep ? userRow("OpenVisioKeep", keep) : ""}</Section>` +
      `<Section N='Character'><Row IX='0'>${colorCell("Color", edge.stroke)}${cell("Size", label.fontSize / PX_PER_INCH, " U='PT'")}</Row></Section>` +
      `<Section N='Geometry' IX='0'>${cell("NoFill", 1)}${cell("NoLine", 0)}${cell("NoShow", 0)}${cell("NoSnap", 0)}${cell("NoQuickDrag", 0)}${rows}</Section>` +
      (edge.text ? `<Text>${esc(edge.text)}</Text>` : "") +
      `</Shape>`
    );
  }

  page(page: DiagramPage): PageOutput {
    const rels: PageOutput["rels"] = [];
    const ids = new Map<string, number>();
    let next = 1;
    for (const node of page.nodes) ids.set(node.id, next++);
    const shapes: string[] = page.nodes.map((node) => this.node(node, ids.get(node.id) as number, page.height, rels));
    const connects: string[] = [];
    const routes = routePage(page);
    for (const edge of page.edges) {
      const route = routes.get(edge.id);
      if (!route || route.length < 2) continue;
      const id = next++;
      shapes.push(this.edge(edge, id, route, page.height));
      const glue = (end: DiagramEdge["from"], cellName: string, part: number) => {
        const target = "node" in end ? ids.get(end.node) : undefined;
        if (target !== undefined) {
          connects.push(`<Connect FromSheet='${id}' FromCell='${cellName}' FromPart='${part}' ToSheet='${target}' ToCell='PinX' ToPart='3'/>`);
        }
      };
      glue(edge.from, "BeginX", 9);
      glue(edge.to, "EndX", 12);
    }
    const xml =
      `<?xml version='1.0' encoding='utf-8' ?>\n` +
      `<PageContents xmlns='${NS_MAIN}' xmlns:r='${NS_R}' xml:space='preserve'>` +
      (shapes.length ? `<Shapes>${shapes.join("")}</Shapes>` : "") +
      (connects.length ? `<Connects>${connects.join("")}</Connects>` : "") +
      `</PageContents>`;
    return { xml, rels };
  }
}

function pageSheet(page: DiagramPage): string {
  return (
    `<PageSheet LineStyle='0' FillStyle='0' TextStyle='0'>` +
    cell("PageWidth", inch(page.width)) +
    cell("PageHeight", inch(page.height)) +
    cell("ShdwOffsetX", 0.1181102362204724) +
    cell("ShdwOffsetY", -0.1181102362204724) +
    cell("PageScale", 0.03937007874015748, " U='MM'") +
    cell("DrawingScale", 0.03937007874015748, " U='MM'") +
    cell("DrawingSizeType", 3) +
    cell("DrawingScaleType", 0) +
    cell("InhibitSnap", 0) +
    cell("PageLockReplace", 0, " U='BOOL'") +
    cell("PageLockDuplicate", 0, " U='BOOL'") +
    cell("UIVisibility", 0) +
    cell("ShdwType", 0) +
    cell("ShdwObliqueAngle", 0) +
    cell("ShdwScaleFactor", 1) +
    cell("DrawingResizeType", 1) +
    (page.comments && page.comments.length > 0 ? `<Section N='User'>${userRow("OpenVisioComments", JSON.stringify(page.comments))}</Section>` : "") +
    `</PageSheet>`
  );
}

/** Build the bytes of a .vsdx file for a diagram. */
export function writeVsdx(diagram: Diagram, options: WriteOptions = {}): Uint8Array {
  const writer = new Writer(options);
  const files: Record<string, Uint8Array> = {};
  const put = (name: string, text: string) => {
    files[name] = strToU8(text);
  };
  const pages = diagram.pages.map((page) => writer.page(page));

  const overrides = [
    `<Override PartName="/visio/document.xml" ContentType="application/vnd.ms-visio.drawing.main+xml"/>`,
    `<Override PartName="/visio/pages/pages.xml" ContentType="application/vnd.ms-visio.pages+xml"/>`,
    ...pages.map((_, i) => `<Override PartName="/visio/pages/page${i + 1}.xml" ContentType="application/vnd.ms-visio.page+xml"/>`),
    `<Override PartName="/visio/windows.xml" ContentType="application/vnd.ms-visio.windows+xml"/>`,
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>`,
    `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>`,
  ];
  const extensions = new Set(writer.media.map((m) => m.extension));
  const defaults = [
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`,
    `<Default Extension="xml" ContentType="application/xml"/>`,
    ...[...extensions].map((e) => `<Default Extension="${e}" ContentType="image/${e}"/>`),
  ];
  put(
    "[Content_Types].xml",
    `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${defaults.join("")}${overrides.join("")}</Types>`,
  );

  const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`;
  const relsDoc = (items: string[]) =>
    `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.join("")}</Relationships>`;
  put(
    "_rels/.rels",
    relsDoc([
      rel("rId1", "http://schemas.microsoft.com/visio/2010/relationships/document", "visio/document.xml"),
      rel("rId2", "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties", "docProps/core.xml"),
      rel("rId3", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties", "docProps/app.xml"),
    ]),
  );
  put(
    "visio/_rels/document.xml.rels",
    relsDoc([
      rel("rId1", "http://schemas.microsoft.com/visio/2010/relationships/pages", "pages/pages.xml"),
      rel("rId2", "http://schemas.microsoft.com/visio/2010/relationships/windows", "windows.xml"),
    ]),
  );
  put("visio/document.xml", DOCUMENT_XML);
  put("visio/windows.xml", WINDOWS_XML);

  const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  put(
    "docProps/core.xml",
    `${XML_HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
      `<dc:title>${esc(options.title ?? "")}</dc:title><dc:creator>OpenVisio</dc:creator>` +
      `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`,
  );
  put(
    "docProps/app.xml",
    `${XML_HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>OpenVisio</Application></Properties>`,
  );

  put(
    "visio/pages/pages.xml",
    `<?xml version='1.0' encoding='utf-8' ?>\n<Pages xmlns='${NS_MAIN}' xmlns:r='${NS_R}' xml:space='preserve'>` +
      diagram.pages
        .map(
          (page, i) =>
            `<Page ID='${i}' NameU='${esc(page.name)}' Name='${esc(page.name)}' ViewScale='1' ViewCenterX='${num(inch(page.width / 2))}' ViewCenterY='${num(inch(page.height / 2))}'>` +
            `${pageSheet(page)}<Rel r:id='rId${i + 1}'/></Page>`,
        )
        .join("") +
      `</Pages>`,
  );
  put(
    "visio/pages/_rels/pages.xml.rels",
    relsDoc(pages.map((_, i) => rel(`rId${i + 1}`, "http://schemas.microsoft.com/visio/2010/relationships/page", `page${i + 1}.xml`))),
  );
  pages.forEach((page, i) => {
    put(`visio/pages/page${i + 1}.xml`, page.xml);
    if (page.rels.length > 0) {
      put(
        `visio/pages/_rels/page${i + 1}.xml.rels`,
        relsDoc(page.rels.map((r) => rel(r.id, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image", r.target))),
      );
    }
  });
  for (const media of writer.media) files[`visio/media/${media.name}`] = media.bytes;

  return zipSync(files, { level: 6 });
}
