/** Renders a page to SVG markup from cached cell values. */
import { parseColor } from "./color.js";
import { buildGeometry, type Segment, type SubPath } from "./geometry.js";
import type { Page, VisioDocument } from "./model.js";
import { getPart, getRelationships } from "./opc.js";
import { resolveShape, type ResolvedShape } from "./resolve.js";
import { measureText, wrapText } from "./text.js";

/** Pixels per inch of the SVG output. */
export const PX_PER_INCH = 96;

/** Affine matrix [a b c d e f]: x' = a x + c y + e, y' = b x + d y + f. */
type Matrix = [number, number, number, number, number, number];

function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

function apply(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function placement(pinX: number, pinY: number, angle: number, flipX: boolean, flipY: boolean, locX: number, locY: number): Matrix {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const sx = flipX ? -1 : 1;
  const sy = flipY ? -1 : 1;
  const m: Matrix = [cos * sx, sin * sx, -sin * sy, cos * sy, pinX, pinY];
  return multiply(m, [1, 0, 0, 1, -locX, -locY]);
}

function fmt(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function pathData(subPaths: SubPath[], m: Matrix): string {
  const parts: string[] = [];
  for (const sub of subPaths) {
    for (const s of sub.segments) {
      const [x, y] = apply(m, s.x, s.y);
      if (s.k === "C") {
        const [x1, y1] = apply(m, s.x1, s.y1);
        const [x2, y2] = apply(m, s.x2, s.y2);
        parts.push(`C${fmt(x1)} ${fmt(y1)} ${fmt(x2)} ${fmt(y2)} ${fmt(x)} ${fmt(y)}`);
      } else {
        parts.push(`${s.k}${fmt(x)} ${fmt(y)}`);
      }
    }
    if (sub.closed) parts.push("Z");
  }
  return parts.join("");
}

const DASHES: Record<string, number[]> = {
  "2": [6, 3],
  "3": [1, 3],
  "4": [6, 3, 1, 3],
  "5": [6, 3, 1, 3, 1, 3],
};

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
};

function base64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

interface Context {
  doc: VisioDocument;
  page: Page;
  hiddenLayers: Set<number>;
  imageTargets: Map<string, string>;
  out: string[];
  shapeCount: number;
}

function isHiddenByLayer(ctx: Context, rs: ResolvedShape): boolean {
  if (ctx.hiddenLayers.size === 0) return false;
  const member = rs.value("LayerMember");
  if (!member) return false;
  const layers = member.split(";").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n));
  return layers.length > 0 && layers.every((l) => ctx.hiddenLayers.has(l));
}

/** Direction-preserving end points of an open path, in pixels. */
function endPoints(sub: SubPath, m: Matrix) {
  const pts: [number, number][] = [];
  for (const s of sub.segments) {
    if (s.k === "C") pts.push(apply(m, s.x1, s.y1), apply(m, s.x2, s.y2));
    pts.push(apply(m, s.x, s.y));
  }
  return pts;
}

function arrowHead(tip: [number, number], from: [number, number], length: number, color: string): string {
  const dx = tip[0] - from[0];
  const dy = tip[1] - from[1];
  const d = Math.hypot(dx, dy);
  if (d < 1e-6) return "";
  const ux = dx / d;
  const uy = dy / d;
  const half = length * 0.35;
  const bx = tip[0] - ux * length;
  const by = tip[1] - uy * length;
  return `<path class="ov-arrow" d="M${fmt(tip[0])} ${fmt(tip[1])}L${fmt(bx - uy * half)} ${fmt(by + ux * half)}L${fmt(bx + uy * half)} ${fmt(by - ux * half)}Z" fill="${color}"/>`;
}

function renderText(ctx: Context, rs: ResolvedShape, m: Matrix, width: number, height: number): void {
  const runs = rs.text();
  if (!runs || runs.length === 0) return;
  const text = runs.map((r) => r.text).join("").replace(/[\r\n\u2028]+$/, "");
  if (text.trim() === "") return;

  const txtWidth = rs.number("TxtWidth", width);
  const txtHeight = rs.number("TxtHeight", height);
  const tm = multiply(
    m,
    placement(
      rs.number("TxtPinX", width / 2),
      rs.number("TxtPinY", height / 2),
      rs.number("TxtAngle", 0),
      false,
      false,
      rs.number("TxtLocPinX", txtWidth / 2),
      rs.number("TxtLocPinY", txtHeight / 2),
    ),
  );
  const [cx, cy] = apply(tm, txtWidth / 2, txtHeight / 2);
  // Keep glyphs unmirrored: derive the reading direction from the block's "up" vector.
  const [ox, oy] = apply(tm, 0, 0);
  const [upX, upY] = apply(tm, 0, 1);
  const angle = (Math.atan2(upX - ox, -(upY - oy)) * 180) / Math.PI;

  const firstRun = runs[0];
  const char = rs.row("Character", firstRun?.cp ?? 0);
  const para = rs.row("Paragraph", firstRun?.pp ?? 0);
  const sizeIn = Number(char.get("Size")?.v);
  const fontSize = (Number.isFinite(sizeIn) && sizeIn > 0 ? sizeIn : 8 / 72) * PX_PER_INCH;
  const style = Number(char.get("Style")?.v ?? "0") || 0;
  const bold = (style & 1) !== 0;
  const italic = (style & 2) !== 0;
  const underline = (style & 4) !== 0;
  const color = parseColor(ctx.doc, char.get("Color")?.v) ?? "#000000";
  const fontName = char.get("Font")?.v;
  const family =
    fontName && !/^\d+$/.test(fontName) && fontName !== "Themed"
      ? `'${fontName.replace(/['"\\<>&]/g, "")}', Calibri, Arial, sans-serif`
      : "Calibri, Arial, sans-serif";

  const margin = (name: string) => rs.number(name, 4 / 72) * PX_PER_INCH;
  const left = margin("LeftMargin");
  const right = margin("RightMargin");
  const boxW = txtWidth * PX_PER_INCH;
  const boxH = txtHeight * PX_PER_INCH;
  const lines = wrapText(text, boxW - left - right, fontSize, bold);
  const lineHeight = fontSize * 1.2;
  const total = lines.length * lineHeight;

  const hAlign = para.get("HorzAlign")?.v ?? "1";
  let x = (left - right) / 2;
  let anchor = "middle";
  if (hAlign === "0" || hAlign === "3") {
    x = -boxW / 2 + left;
    anchor = "start";
  } else if (hAlign === "2") {
    x = boxW / 2 - right;
    anchor = "end";
  }
  const vAlign = rs.value("VerticalAlign") ?? "1";
  let top = -total / 2;
  if (vAlign === "0") top = -boxH / 2 + margin("TopMargin");
  else if (vAlign === "2") top = boxH / 2 - margin("BottomMargin") - total;

  const transform = `translate(${fmt(cx)} ${fmt(cy)})${Math.abs(angle) > 0.01 ? ` rotate(${fmt(angle)})` : ""}`;

  // Opaque text background, used by connector labels so the line does not strike through them.
  const bkgnd = rs.value("TextBkgnd");
  if (bkgnd !== undefined && bkgnd !== "0" && bkgnd !== "") {
    const fill = /^\d+$/.test(bkgnd) ? parseColor(ctx.doc, String(Number(bkgnd) - 1)) : parseColor(ctx.doc, bkgnd);
    const w = Math.max(...lines.map((l) => measureText(l, fontSize, bold))) + 2;
    const bx = anchor === "middle" ? x - w / 2 : anchor === "start" ? x - 1 : x - w + 1;
    ctx.out.push(
      `<rect class="ov-text-bg" transform="${transform}" x="${fmt(bx)}" y="${fmt(top)}" width="${fmt(w)}" height="${fmt(total)}" fill="${fill ?? "#ffffff"}"/>`,
    );
  }

  const attrs = [
    `class="ov-text"`,
    `transform="${transform}"`,
    `font-family="${esc(family)}"`,
    `font-size="${fmt(fontSize)}"`,
    `fill="${color}"`,
    `text-anchor="${anchor}"`,
  ];
  if (bold) attrs.push(`font-weight="bold"`);
  if (italic) attrs.push(`font-style="italic"`);
  if (underline) attrs.push(`text-decoration="underline"`);
  const spans = lines
    .map((line, i) => `<tspan x="${fmt(x)}" y="${fmt(top + i * lineHeight + lineHeight / 2 + fontSize * 0.35)}">${esc(line)}</tspan>`)
    .join("");
  ctx.out.push(`<text ${attrs.join(" ")}>${spans}</text>`);
}

function renderForeign(ctx: Context, rs: ResolvedShape, m: Matrix, width: number, height: number): void {
  const foreign = rs.shape.foreign ?? rs.masterShape?.foreign;
  const target = foreign?.relId ? ctx.imageTargets.get(foreign.relId) : undefined;
  const bytes = target ? getPart(ctx.doc.pkg, target) : undefined;
  const mime = target ? IMAGE_TYPES[target.slice(target.lastIndexOf(".") + 1).toLowerCase()] : undefined;
  // Map the unit square (y down) onto the shape's rectangle.
  const im = multiply(m, [width, 0, 0, -height, 0, height]);
  const transform = `matrix(${im.map(fmt).join(" ")})`;
  if (bytes && mime) {
    ctx.out.push(
      `<image class="ov-image" transform="${transform}" width="1" height="1" preserveAspectRatio="none" href="data:${mime};base64,${base64(bytes)}"/>`,
    );
  } else {
    // Metafiles (EMF/WMF) and embedded objects cannot be drawn yet.
    ctx.out.push(
      `<rect class="ov-unsupported" transform="${transform}" width="1" height="1" fill="#f5f8fb" stroke="#a6b4c5" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/>`,
    );
  }
}

function renderShape(ctx: Context, rs: ResolvedShape, parent: Matrix): void {
  const { shape } = rs;
  if (shape.type === "Guide") return;
  if (isHiddenByLayer(ctx, rs)) return;
  ctx.shapeCount++;

  const width = rs.number("Width", 0);
  const height = rs.number("Height", 0);
  const m = multiply(
    parent,
    placement(
      rs.number("PinX", 0),
      rs.number("PinY", 0),
      rs.number("Angle", 0),
      rs.value("FlipX") === "1",
      rs.value("FlipY") === "1",
      rs.number("LocPinX", width / 2),
      rs.number("LocPinY", height / 2),
    ),
  );

  const name = shape.name ?? rs.master?.name;
  ctx.out.push(`<g class="ov-shape" data-shape-id="${esc(shape.id)}"${name ? ` data-name="${esc(name)}"` : ""}>`);

  const geometry = buildGeometry(rs.geometry(), width, height).filter((g) => !g.noShow);

  // Fill
  const fillPattern = rs.value("FillPattern") ?? "1";
  const fillColor = fillPattern === "0" ? undefined : (parseColor(ctx.doc, rs.value("FillForegnd")) ?? "#ffffff");
  const fillSubs = geometry.filter((g) => !g.noFill).flatMap((g) => g.subPaths.filter((s) => s.closed));

  // Line
  const linePattern = rs.value("LinePattern") ?? "1";
  const lineColor = parseColor(ctx.doc, rs.value("LineColor")) ?? "#000000";
  const lineWidth = Math.max(0.5, rs.number("LineWeight", 0.75 / 72) * PX_PER_INCH);
  const lineSubs = linePattern === "0" ? [] : geometry.filter((g) => !g.noLine).flatMap((g) => g.subPaths);

  const lineAttrs = () => {
    const attrs = [`stroke="${lineColor}"`, `stroke-width="${fmt(lineWidth)}"`, `stroke-linejoin="round"`];
    const dash = DASHES[linePattern] ?? (/^\d+$/.test(linePattern) && Number(linePattern) > 1 ? DASHES["2"] : undefined);
    if (dash) attrs.push(`stroke-dasharray="${dash.map((d) => fmt(d * Math.max(1, lineWidth))).join(" ")}"`);
    if ((rs.value("LineCap") ?? "0") === "0") attrs.push(`stroke-linecap="round"`);
    const trans = rs.number("LineColorTrans", 0);
    if (trans > 0) attrs.push(`stroke-opacity="${fmt(1 - trans)}"`);
    return attrs.join(" ");
  };
  const fillAttrs = () => {
    const trans = rs.number("FillForegndTrans", 0);
    return `fill="${fillColor}" fill-rule="evenodd"${trans > 0 ? ` fill-opacity="${fmt(1 - trans)}"` : ""}`;
  };

  if (shape.type === "Foreign" || shape.foreign) renderForeign(ctx, rs, m, width, height);

  const sameSubs = fillColor !== undefined && fillSubs.length === lineSubs.length && fillSubs.every((s, i) => s === lineSubs[i]);
  if (sameSubs && fillSubs.length > 0) {
    ctx.out.push(`<path d="${pathData(fillSubs, m)}" ${fillAttrs()} ${lineAttrs()}/>`);
  } else {
    if (fillColor !== undefined && fillSubs.length > 0) {
      ctx.out.push(`<path d="${pathData(fillSubs, m)}" ${fillAttrs()} stroke="none"/>`);
    }
    if (lineSubs.length > 0) {
      ctx.out.push(`<path d="${pathData(lineSubs, m)}" fill="none" ${lineAttrs()}/>`);
    }
  }

  // Arrowheads on the ends of open paths.
  if (linePattern !== "0") {
    const open = lineSubs.filter((s) => !s.closed);
    const first = open[0];
    const last = open[open.length - 1];
    const size = (name: string) => Math.max(8, lineWidth * 5) * (0.6 + 0.2 * rs.number(name, 2));
    const hasArrow = (name: string) => {
      const v = rs.value(name);
      return v !== undefined && /^\d+$/.test(v) && v !== "0";
    };
    if (first && hasArrow("BeginArrow")) {
      const pts = endPoints(first, m);
      if (pts[0] && pts[1]) ctx.out.push(arrowHead(pts[0], pts[1], size("BeginArrowSize"), lineColor));
    }
    if (last && hasArrow("EndArrow")) {
      const pts = endPoints(last, m);
      const tip = pts[pts.length - 1];
      const from = pts[pts.length - 2];
      if (tip && from) ctx.out.push(arrowHead(tip, from, size("EndArrowSize"), lineColor));
    }
  }

  for (const sub of rs.children()) renderShape(ctx, sub, m);
  renderText(ctx, rs, m, width, height);
  ctx.out.push(`</g>`);
}

function renderShapes(ctx: Context, page: Page, pageMatrix: Matrix): void {
  ctx.hiddenLayers = new Set(page.layers.filter((l) => !l.visible).map((l) => l.ix));
  ctx.imageTargets = new Map(getRelationships(ctx.doc.pkg, page.partName).map((r) => [r.id, r.target]));
  for (const shape of page.shapes) renderShape(ctx, resolveShape(ctx.doc, shape), pageMatrix);
}

export interface RenderedPage {
  svg: string;
  /** Page size in pixels at 96 dpi. */
  width: number;
  height: number;
  shapeCount: number;
}

export function renderPage(doc: VisioDocument, page: Page): RenderedPage {
  const width = page.width * PX_PER_INCH;
  const height = page.height * PX_PER_INCH;
  const pageMatrix: Matrix = [PX_PER_INCH, 0, 0, -PX_PER_INCH, 0, height];
  const ctx: Context = { doc, page, hiddenLayers: new Set(), imageTargets: new Map(), out: [], shapeCount: 0 };

  ctx.out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" class="ov-page" viewBox="0 0 ${fmt(width)} ${fmt(height)}" width="${fmt(width)}" height="${fmt(height)}">`,
    `<rect class="ov-paper" width="${fmt(width)}" height="${fmt(height)}" fill="#ffffff"/>`,
  );
  // Background pages are drawn first, deepest one at the bottom.
  const backgrounds: Page[] = [];
  const seen = new Set<string>([page.id]);
  let backId = page.backPageId;
  while (backId !== undefined && !seen.has(backId)) {
    seen.add(backId);
    const back = doc.pages.find((p) => p.id === backId);
    if (!back) break;
    backgrounds.unshift(back);
    backId = back.backPageId;
  }
  for (const back of backgrounds) renderShapes(ctx, back, pageMatrix);
  renderShapes(ctx, page, pageMatrix);
  ctx.out.push(`</svg>`);
  return { svg: ctx.out.join(""), width, height, shapeCount: ctx.shapeCount };
}

export type { Segment };
