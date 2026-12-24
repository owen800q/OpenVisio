/**
 * Evaluates `THEMEVAL()` cells: the values that Visio stores as "Themed"
 * because they come from the document theme. See `theme.ts` for how the
 * QuickStyle cells select parts of the theme.
 */
import type { Page, Sheet, VisioDocument } from "./model.js";
import { resolveThemeColor, type FormatScheme, type Theme, type ThemeColor, type ThemeFill } from "./theme.js";

export interface ThemeContext {
  theme: Theme;
  /** Colour variation of the page (VariationColorIndex). */
  colorVariation: number;
  /** Style variation of the page (VariationStyleIndex). */
  styleVariation: number;
  /** The root style sheet, used by QuickStyle matrix 0. */
  rootStyle?: Sheet;
}

/** Reads a raw cell value of the shape being evaluated (shape, master, style sheets). */
export type CellReader = (name: string) => string | undefined;

function intValue(value: string | undefined): number | undefined {
  if (value === undefined || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : undefined;
}

/** Variation indices of 65534 and up mean "as the page". */
function variation(value: string | undefined, fallback: number): number {
  const n = intValue(value);
  return n === undefined || n < 0 || n >= 65534 ? fallback : n;
}

/**
 * The theme in effect on a page, or `undefined` when the page uses no theme.
 * A page with ThemeIndex 0 has had its theme removed ("No theme"), and themed
 * cells then fall back to plain defaults.
 */
export function pageThemeContext(doc: VisioDocument, page: Page): ThemeContext | undefined {
  if (!doc.theme) return undefined;
  if (intValue(page.sheet.cells.get("ThemeIndex")?.v) === 0) return undefined;
  const ctx: ThemeContext = {
    theme: doc.theme,
    colorVariation: variation(page.sheet.cells.get("VariationColorIndex")?.v, 0),
    styleVariation: variation(page.sheet.cells.get("VariationStyleIndex")?.v, 0),
  };
  const root = doc.styleSheets.get("0");
  if (root) ctx.rootStyle = root;
  return ctx;
}

const FILL_CELLS = new Set([
  "FillForegnd",
  "FillBkgnd",
  "FillPattern",
  "FillForegndTrans",
  "FillBkgndTrans",
  "FillGradientEnabled",
  "FillGradientAngle",
  "FillGradientDir",
  "RotateGradientWithShape",
  "UseGroupGradient",
  "GradientStopColor",
  "GradientStopColorTrans",
  "GradientStopPosition",
]);

const LINE_CELLS = new Set([
  "LineColor",
  "LineWeight",
  "LinePattern",
  "LineCap",
  "LineColorTrans",
  "Rounding",
  "BeginArrow",
  "EndArrow",
  "BeginArrowSize",
  "EndArrowSize",
  "CompoundType",
]);

const FONT_CELLS = new Set(["Color", "Font", "Style"]);

const DASH_PATTERNS: Record<string, number> = {
  solid: 1,
  dash: 2,
  sysDash: 2,
  lgDash: 2,
  dot: 3,
  sysDot: 3,
  dashDot: 4,
  sysDashDot: 4,
  lgDashDot: 4,
  lgDashDotDot: 5,
  sysDashDotDot: 5,
};

function fmt(n: number): string {
  return String(Math.round(n * 1e6) / 1e6);
}

export class ThemeEvaluator {
  constructor(
    private readonly ctx: ThemeContext,
    private readonly read: CellReader,
    private readonly connector: boolean,
  ) {}

  private get scheme(): FormatScheme {
    const { theme } = this.ctx;
    return this.connector && theme.connectors.lines.length > 0 ? theme.connectors : theme.shapes;
  }

  /** The colour picked by a QuickStyle colour index. */
  schemeColor(index: number): string {
    const { theme } = this.ctx;
    const fixed = ["dk1", "lt1", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "bkgnd"];
    if (index >= 0 && index <= 8) {
      const name = fixed[index] ?? "dk1";
      return theme.colors[name] ?? (name === "bkgnd" ? (theme.colors["lt1"] ?? "#ffffff") : "#000000");
    }
    const slot = index % 100;
    if (index >= 100 && slot <= 6) {
      const list = theme.variationColors;
      const colors = list[variation(this.read("VariationColorIndex"), this.ctx.colorVariation)] ?? list[0];
      const color = colors?.[slot];
      if (color) return color;
      return theme.colors[`accent${slot + 1}`] ?? theme.colors["accent1"] ?? "#000000";
    }
    return theme.colors["accent1"] ?? "#000000";
  }

  private quickColor(kind: "Fill" | "Line" | "Font" | "Shadow"): string {
    return this.schemeColor(intValue(this.read(`QuickStyle${kind}Color`)) ?? 100);
  }

  /** Style list index (1-based; 0 means the root style sheet). */
  private matrix(kind: "Fill" | "Line" | "Font"): number {
    const m = intValue(this.read(`QuickStyle${kind}Matrix`)) ?? 100;
    if (m >= 100 && m <= 103) {
      const list = this.ctx.theme.variationStyles;
      const styles = list[variation(this.read("VariationStyleIndex"), this.ctx.styleVariation)] ?? list[0];
      const style = styles?.[m - 100];
      if (!style) return 1;
      return kind === "Fill" ? style.fill : kind === "Line" ? style.line : style.font;
    }
    return m;
  }

  private rootValue(name: string, rowIx?: number, section?: string): string | undefined {
    const root = this.ctx.rootStyle;
    if (!root) return undefined;
    let v: string | undefined;
    if (section !== undefined) {
      const sec = root.sections.find((s) => s.n === section && !s.del);
      const row = sec?.rows.find((r) => (r.ix ?? 0) === (rowIx ?? 0)) ?? sec?.rows[0];
      v = row?.cells.get(name)?.v;
    } else {
      v = root.cells.get(name)?.v;
    }
    return v === "Themed" ? undefined : v;
  }

  private color(color: ThemeColor, placeholder: string) {
    return resolveThemeColor(this.ctx.theme, color, placeholder);
  }

  /** The theme fill of this shape, or `undefined` for the root style. */
  fill(): ThemeFill | undefined {
    const index = this.matrix("Fill");
    if (index <= 0) return undefined;
    return this.scheme.fills[index - 1] ?? this.ctx.theme.shapes.fills[index - 1] ?? { kind: "none" };
  }

  /**
   * The value of a themed cell, as Visio would cache it, or `undefined` when
   * the theme does not say.
   */
  value(name: string, rowIx = 0): string | undefined {
    if (FILL_CELLS.has(name)) return this.fillValue(name, rowIx);
    if (LINE_CELLS.has(name)) return this.lineValue(name);
    if (FONT_CELLS.has(name)) return this.fontValue(name, rowIx);
    if (name === "ShdwPattern") return "0";
    return undefined;
  }

  private fillValue(name: string, rowIx: number): string | undefined {
    const fill = this.fill();
    if (!fill) return this.rootValue(name, rowIx, name.startsWith("GradientStop") ? "FillGradient" : undefined);
    const ph = this.quickColor("Fill");
    const stops =
      fill.kind === "gradient"
        ? fill.stops
        : fill.kind === "solid"
          ? [
              { pos: 0, color: fill.color },
              { pos: 1, color: fill.color },
            ]
          : [];
    const first = stops[0];
    const last = stops[stops.length - 1];
    const index = this.matrix("Fill");
    switch (name) {
      case "FillForegnd":
        return first ? this.color(first.color, ph).color : undefined;
      case "FillBkgnd":
        return last ? this.color(last.color, ph).color : undefined;
      case "FillForegndTrans":
        return first ? fmt(1 - this.color(first.color, ph).alpha) : "0";
      case "FillBkgndTrans":
        return last ? fmt(1 - this.color(last.color, ph).alpha) : "0";
      case "FillPattern":
        return fill.kind === "none" ? "0" : String(this.scheme.fillPatterns[index - 1] ?? 1);
      case "FillGradientEnabled":
        return fill.kind === "gradient" ? "1" : "0";
      case "FillGradientAngle":
        return fill.kind === "gradient" && fill.angle !== undefined ? fmt((fill.angle * Math.PI) / 180) : "0";
      case "FillGradientDir":
        if (fill.kind !== "gradient" || fill.path === undefined) return "0";
        return fill.path === "rect" ? "10" : fill.path === "shape" ? "13" : "3";
      case "RotateGradientWithShape":
        return "1";
      case "UseGroupGradient":
        return "0";
      case "GradientStopColor": {
        const stop = stops[rowIx];
        return stop ? this.color(stop.color, ph).color : undefined;
      }
      case "GradientStopColorTrans": {
        const stop = stops[rowIx];
        return stop ? fmt(1 - this.color(stop.color, ph).alpha) : undefined;
      }
      case "GradientStopPosition": {
        const stop = stops[rowIx];
        return stop ? fmt(stop.pos) : undefined;
      }
    }
    return undefined;
  }

  private lineValue(name: string): string | undefined {
    const index = this.matrix("Line");
    if (index <= 0) return this.rootValue(name);
    const line = this.scheme.lines[index - 1] ?? this.ctx.theme.shapes.lines[index - 1];
    // This list has an entry for style 0; `lines` does not.
    const ex = this.scheme.lineEx[index] ?? {};
    if (!line) return undefined;
    const ph = this.quickColor("Line");
    const fill = line.fill;
    const color = fill.kind === "solid" ? fill.color : fill.kind === "gradient" ? fill.stops[0]?.color : undefined;
    switch (name) {
      case "LineColor":
        return color ? this.color(color, ph).color : undefined;
      case "LineColorTrans":
        return color ? fmt(1 - this.color(color, ph).alpha) : "0";
      case "LineWeight":
        return line.width !== undefined ? fmt(line.width) : undefined;
      case "LinePattern":
        if (fill.kind === "none") return "0";
        return String(ex.pattern ?? DASH_PATTERNS[line.dash ?? "solid"] ?? 1);
      case "LineCap":
        return line.cap === "sq" ? "2" : line.cap === "flat" ? "1" : "0";
      case "Rounding":
        return fmt(ex.rounding ?? 0);
      case "BeginArrow":
        return String(ex.beginArrow ?? 0);
      case "EndArrow":
        return String(ex.endArrow ?? 0);
      case "BeginArrowSize":
        return String(ex.beginArrowSize ?? 2);
      case "EndArrowSize":
        return String(ex.endArrowSize ?? 2);
      case "CompoundType":
        return "0";
    }
    return undefined;
  }

  private fontValue(name: string, rowIx: number): string | undefined {
    const index = this.matrix("Font");
    if (index <= 0) return this.rootValue(name, rowIx, "Character");
    const font = this.scheme.fonts[index - 1] ?? this.ctx.theme.shapes.fonts[index - 1];
    switch (name) {
      case "Color":
        return font?.color ? this.color(font.color, this.quickColor("Font")).color : "#000000";
      case "Font":
        return this.ctx.theme.minorFont;
      case "Style":
        return String(font?.style ?? 0);
    }
    return undefined;
  }
}
