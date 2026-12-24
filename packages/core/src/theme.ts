/**
 * Visio themes.
 *
 * Since Visio 2013 a shape's colours, line and fill can come from the
 * document's theme instead of fixed values. Such cells are stored as
 * `V="Themed"` (formula `THEMEVAL()`), and the shape's QuickStyle cells pick
 * the theme parts to use:
 *
 * - QuickStyleFillColor / LineColor / FontColor / ShadowColor choose a colour:
 *   0 to 8 are the fixed scheme colours (dk1, lt1, accent1 to accent6,
 *   background), 100 to 106 the colours of the page's colour variation.
 * - QuickStyleFillMatrix / LineMatrix / FontMatrix choose a style: 1 to 6 are
 *   entries of the theme's style lists, 100 to 103 the styles of the page's
 *   style variation, 0 the document's root style sheet.
 *
 * Shapes use the effect scheme, connectors the connector scheme. Theme
 * colours inside a style use `phClr`, which stands for the chosen colour.
 * See [MS-VSDX] 2.2.7.4 and ISO/IEC 29500-1 20.1 (DrawingML).
 */
import { child, children, getRelationships, readXml, type Element, type OpcPackage } from "./opc.js";

/** A DrawingML colour before `phClr` is known: a base colour and its modifiers. */
export interface ThemeColor {
  /** `#rrggbb`, or a scheme colour name such as `phClr` or `accent1`. */
  base: string;
  mods: [string, number][];
}

export interface GradientStop {
  /** 0 to 1. */
  pos: number;
  color: ThemeColor;
}

export type ThemeFill =
  | { kind: "none" }
  | { kind: "solid"; color: ThemeColor }
  | {
      kind: "gradient";
      stops: GradientStop[];
      /** Linear gradients: angle in degrees, clockwise on screen from left-to-right. */
      angle?: number;
      /** Path gradients: `circle`, `rect` or `shape`. */
      path?: string;
    };

export interface ThemeLine {
  /** Line width in inches. */
  width?: number;
  fill: ThemeFill;
  /** DrawingML preset dash, e.g. `solid` or `sysDash`. */
  dash?: string;
  /** DrawingML cap: `rnd`, `sq` or `flat`. */
  cap?: string;
}

/** Visio's own line extras for a line style (`vt:lineEx`). */
export interface ThemeLineEx {
  rounding?: number;
  beginArrow?: number;
  beginArrowSize?: number;
  endArrow?: number;
  endArrowSize?: number;
  pattern?: number;
}

export interface ThemeFont {
  color?: ThemeColor;
  /** Visio character style bits: 1 bold, 2 italic, 4 underline. */
  style?: number;
}

export interface FormatScheme {
  fills: ThemeFill[];
  lines: ThemeLine[];
  /**
   * Line extras by QuickStyle line style. Unlike `lines`, this list starts with
   * an entry for style 0, so style 1 is `lineEx[1]` but `lines[0]`.
   */
  lineEx: ThemeLineEx[];
  fonts: ThemeFont[];
  /** Visio fill pattern for each fill style (`vt:fillProps`). */
  fillPatterns: number[];
}

export interface VariationStyle {
  fill: number;
  line: number;
  font: number;
}

export interface Theme {
  name: string;
  /** Scheme colours by name: dk1, lt1, dk2, lt2, accent1..6, hlink, folHlink, bkgnd. */
  colors: Record<string, string>;
  /** Seven colours for each colour variation. */
  variationColors: string[][];
  /** Four styles for each style variation. */
  variationStyles: VariationStyle[][];
  shapes: FormatScheme;
  connectors: FormatScheme;
  minorFont?: string;
  majorFont?: string;
}

const REL_THEME = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme";

const COLOR_ELEMENTS = new Set(["srgbClr", "sysClr", "schemeClr", "scrgbClr", "hslClr", "prstClr"]);

const PRESET_COLORS: Record<string, string> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  yellow: "#ffff00",
  gray: "#808080",
};

function hex2(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
}

function rgbHex(r: number, g: number, b: number): string {
  return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
}

/** Read the colour held by `el` (an element whose child is a DrawingML colour). */
function readColor(el: Element | undefined): ThemeColor | undefined {
  if (!el) return undefined;
  const colorEl = COLOR_ELEMENTS.has(el.localName ?? "") ? el : children(el).find((c) => COLOR_ELEMENTS.has(c.localName ?? ""));
  if (!colorEl) return undefined;
  const val = colorEl.getAttribute("val") ?? "";
  let base: string | undefined;
  switch (colorEl.localName) {
    case "srgbClr":
      base = /^[0-9a-f]{6}$/i.test(val) ? `#${val.toLowerCase()}` : undefined;
      break;
    case "sysClr": {
      const last = colorEl.getAttribute("lastClr") ?? "";
      base = /^[0-9a-f]{6}$/i.test(last) ? `#${last.toLowerCase()}` : val === "window" ? "#ffffff" : "#000000";
      break;
    }
    case "schemeClr":
      base = val || undefined;
      break;
    case "scrgbClr": {
      // Linear RGB in thousandths of a percent.
      const lin = (name: string) => {
        const c = Math.max(0, Math.min(1, Number(colorEl.getAttribute(name) ?? "0") / 100000));
        return 255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
      };
      base = rgbHex(lin("r"), lin("g"), lin("b"));
      break;
    }
    case "hslClr": {
      const [r, g, b] = hslToRgb(
        Number(colorEl.getAttribute("hue") ?? "0") / 60000 / 360,
        Number(colorEl.getAttribute("sat") ?? "0") / 100000,
        Number(colorEl.getAttribute("lum") ?? "0") / 100000,
      );
      base = rgbHex(r * 255, g * 255, b * 255);
      break;
    }
    case "prstClr":
      base = PRESET_COLORS[val] ?? "#000000";
      break;
  }
  if (!base) return undefined;
  const mods: [string, number][] = [];
  for (const m of children(colorEl)) {
    const v = Number(m.getAttribute("val"));
    if (m.localName && Number.isFinite(v)) mods.push([m.localName, v / 100000]);
  }
  return { base, mods };
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}

const SCHEME_ALIASES: Record<string, string> = { bg1: "lt1", tx1: "dk1", bg2: "lt2", tx2: "dk2" };

/**
 * Turn a theme colour into `#rrggbb` and an opacity. `placeholder` is the
 * colour that `phClr` stands for.
 */
export function resolveThemeColor(
  theme: Theme,
  color: ThemeColor,
  placeholder?: string,
): { color: string; alpha: number } {
  let hex: string;
  if (color.base.startsWith("#")) hex = color.base;
  else if (color.base === "phClr") hex = placeholder ?? theme.colors["accent1"] ?? "#000000";
  else hex = theme.colors[SCHEME_ALIASES[color.base] ?? color.base] ?? "#000000";

  let r = parseInt(hex.slice(1, 3), 16) / 255;
  let g = parseInt(hex.slice(3, 5), 16) / 255;
  let b = parseInt(hex.slice(5, 7), 16) / 255;
  let alpha = 1;
  const hsl = (fn: (h: number, s: number, l: number) => [number, number, number]) => {
    [r, g, b] = hslToRgb(...fn(...rgbToHsl(r, g, b)));
  };
  for (const [name, v] of color.mods) {
    switch (name) {
      case "tint":
        r += (1 - r) * (1 - v);
        g += (1 - g) * (1 - v);
        b += (1 - b) * (1 - v);
        break;
      case "shade":
        r *= v;
        g *= v;
        b *= v;
        break;
      case "lumMod":
        hsl((h, s, l) => [h, s, Math.min(1, l * v)]);
        break;
      case "lumOff":
        hsl((h, s, l) => [h, s, Math.max(0, Math.min(1, l + v))]);
        break;
      case "satMod":
        hsl((h, s, l) => [h, Math.min(1, s * v), l]);
        break;
      case "alpha":
        alpha = Math.max(0, Math.min(1, v));
        break;
    }
  }
  return { color: rgbHex(r * 255, g * 255, b * 255), alpha };
}

function readFill(el: Element): ThemeFill | undefined {
  switch (el.localName) {
    case "noFill":
      return { kind: "none" };
    case "solidFill": {
      const color = readColor(el);
      return color ? { kind: "solid", color } : undefined;
    }
    case "gradFill": {
      const stops: GradientStop[] = [];
      const list = child(el, "gsLst");
      for (const gs of list ? children(list, "gs") : []) {
        const color = readColor(gs);
        if (color) stops.push({ pos: Number(gs.getAttribute("pos") ?? "0") / 100000, color });
      }
      if (stops.length === 0) return undefined;
      stops.sort((a, b) => a.pos - b.pos);
      const fill: ThemeFill = { kind: "gradient", stops };
      const lin = child(el, "lin");
      const path = child(el, "path");
      if (lin) fill.angle = Number(lin.getAttribute("ang") ?? "0") / 60000;
      else if (path) fill.path = path.getAttribute("path") ?? "circle";
      else fill.angle = 0;
      return fill;
    }
    default:
      return undefined;
  }
}

function readFills(list: Element | undefined): ThemeFill[] {
  if (!list) return [];
  return children(list).map((el) => readFill(el) ?? { kind: "none" });
}

function readLines(list: Element | undefined): ThemeLine[] {
  if (!list) return [];
  return children(list, "ln").map((ln) => {
    const fillEl = children(ln).find((c) => c.localName === "solidFill" || c.localName === "gradFill" || c.localName === "noFill");
    const line: ThemeLine = { fill: (fillEl && readFill(fillEl)) ?? { kind: "none" } };
    const w = Number(ln.getAttribute("w"));
    if (Number.isFinite(w) && ln.getAttribute("w") !== null) line.width = w / 914400;
    const cap = ln.getAttribute("cap");
    if (cap) line.cap = cap;
    const dash = child(ln, "prstDash")?.getAttribute("val");
    if (dash) line.dash = dash;
    return line;
  });
}

function emptyScheme(): FormatScheme {
  return { fills: [], lines: [], lineEx: [], fonts: [], fillPatterns: [] };
}

/** Find a Visio extension element anywhere below `root` by local name. */
function findAll(root: Element, localName: string): Element[] {
  const found: Element[] = [];
  const walk = (el: Element) => {
    for (const c of children(el)) {
      if (c.localName === localName) found.push(c);
      walk(c);
    }
  };
  walk(root);
  return found;
}

function numAttr(el: Element, name: string): number | undefined {
  const v = el.getAttribute(name);
  if (v === null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function readLineEx(list: Element | undefined): ThemeLineEx[] {
  if (!list) return [];
  return children(list, "lineStyle").map((style) => {
    const ex = child(style, "lineEx");
    const out: ThemeLineEx = {};
    if (!ex) return out;
    const set = (key: keyof ThemeLineEx, attr: string, scale = 1) => {
      const v = numAttr(ex, attr);
      if (v !== undefined) out[key] = v * scale;
    };
    set("rounding", "rndg", 1 / 914400);
    set("beginArrow", "start");
    set("beginArrowSize", "startSize");
    set("endArrow", "end");
    set("endArrowSize", "endSize");
    set("pattern", "pattern");
    return out;
  });
}

function readFonts(list: Element | undefined): ThemeFont[] {
  if (!list) return [];
  return children(list, "fontProps").map((props) => {
    const font: ThemeFont = {};
    const color = readColor(child(props, "color"));
    if (color) font.color = color;
    const style = numAttr(props, "style");
    if (style !== undefined) font.style = style;
    return font;
  });
}

/** Parse a theme part (`a:theme`). */
export function parseTheme(root: Element): Theme {
  const theme: Theme = {
    name: root.getAttribute("name") ?? "",
    colors: {},
    variationColors: [],
    variationStyles: [],
    shapes: emptyScheme(),
    connectors: emptyScheme(),
  };
  const elements = child(root, "themeElements");
  if (!elements) return theme;

  const clrScheme = child(elements, "clrScheme");
  if (clrScheme) {
    for (const el of children(clrScheme)) {
      if (el.localName === "extLst") continue;
      const color = readColor(el);
      if (color?.base.startsWith("#") && el.localName) theme.colors[el.localName] = color.base;
    }
    const bkgnd = findAll(clrScheme, "bkgnd")[0];
    const bk = readColor(bkgnd);
    if (bk?.base.startsWith("#")) theme.colors["bkgnd"] = bk.base;
    for (const scheme of findAll(clrScheme, "variationClrScheme")) {
      const colors: string[] = [];
      for (let i = 1; i <= 7; i++) {
        const c = readColor(child(scheme, `varColor${i}`));
        colors.push(c ? resolveThemeColor(theme, c).color : (theme.colors[`accent${i}`] ?? "#000000"));
      }
      theme.variationColors.push(colors);
    }
  }

  const fontScheme = child(elements, "fontScheme");
  const typeface = (name: string) => {
    const font = fontScheme ? child(fontScheme, name) : undefined;
    const latin = font ? child(font, "latin")?.getAttribute("typeface") : undefined;
    return latin || undefined;
  };
  const minor = typeface("minorFont");
  const major = typeface("majorFont");
  if (minor) theme.minorFont = minor;
  if (major) theme.majorFont = major;

  const fmtScheme = child(elements, "fmtScheme");
  if (fmtScheme) {
    theme.shapes.fills = readFills(child(fmtScheme, "fillStyleLst"));
    theme.shapes.lines = readLines(child(fmtScheme, "lnStyleLst"));
  }
  const connectorScheme = findAll(root, "fmtConnectorScheme")[0];
  if (connectorScheme) {
    theme.connectors.fills = readFills(child(connectorScheme, "fillStyleLst"));
    theme.connectors.lines = readLines(child(connectorScheme, "lnStyleLst"));
  }

  const fillStyles = findAll(root, "fillStyles")[0];
  if (fillStyles) {
    const patterns = children(fillStyles, "fillProps").map((p) => numAttr(p, "pattern") ?? 1);
    theme.shapes.fillPatterns = patterns;
    theme.connectors.fillPatterns = patterns;
  }
  const lineStyles = findAll(root, "lineStyles")[0];
  if (lineStyles) {
    theme.shapes.lineEx = readLineEx(child(lineStyles, "fmtSchemeLineStyles"));
    theme.connectors.lineEx = readLineEx(child(lineStyles, "fmtConnectorSchemeLineStyles"));
  }
  const fontGroup = findAll(root, "fontStylesGroup")[0];
  if (fontGroup) {
    theme.shapes.fonts = readFonts(child(fontGroup, "fontStyles"));
    theme.connectors.fonts = readFonts(child(fontGroup, "connectorFontStyles"));
  }
  for (const scheme of findAll(root, "variationStyleScheme")) {
    theme.variationStyles.push(
      children(scheme, "varStyle").map((s) => ({
        fill: numAttr(s, "fillIdx") ?? 1,
        line: numAttr(s, "lineIdx") ?? 1,
        font: numAttr(s, "fontIdx") ?? 1,
      })),
    );
  }
  return theme;
}

/** Read the document's theme, when it has one. */
export function readTheme(pkg: OpcPackage, documentPart: string): Theme | undefined {
  const rel = getRelationships(pkg, documentPart).find((r) => r.type === REL_THEME);
  const root = rel ? readXml(pkg, rel.target)?.documentElement : undefined;
  return root && root.localName === "theme" ? parseTheme(root) : undefined;
}
