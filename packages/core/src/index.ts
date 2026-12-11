export { openVsdx } from "./parse.js";
export { renderPage, PX_PER_INCH, type RenderedPage } from "./render.js";
export { resolveShape, type ResolvedShape } from "./resolve.js";
export { buildGeometry, roundCorners, type GeometryPath, type Segment, type SubPath } from "./geometry.js";
export { parseColor } from "./color.js";
export { VsdxError, type OpcPackage } from "./opc.js";
export { walkShapes } from "./model.js";
export type {
  Cell,
  Layer,
  Master,
  Page,
  Row,
  Section,
  Shape,
  Sheet,
  StyleSheet,
  TextRun,
  VisioDocument,
} from "./model.js";
export { measureText, wrapText, setTextMeasurer, type FontSpec, type TextMeasurer } from "./text.js";
export { fontFamily, layoutPieces, type CharFormat, type TextLine, type TextPiece } from "./richtext.js";
export { parseTheme, resolveThemeColor, type Theme } from "./theme.js";
export { pageThemeContext, ThemeEvaluator, type ThemeContext } from "./themeval.js";
export { gradientGeometry, gradientStops } from "./render.js";
export * from "./editor/model.js";
export { GEOMETRIES, flatten, nodeOutline, pathData } from "./editor/library.js";
export * from "./editor/routing.js";
export { writeVsdx, type WriteOptions } from "./editor/write.js";
export { importVsdx } from "./editor/import.js";
export * from "./editor/ai.js";
export { closestInOrder, freeSpot, layeredLayout, type FlowDirection, type LayeredOptions, type LayoutItem, type Side } from "./editor/layout.js";
