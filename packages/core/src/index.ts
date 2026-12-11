export { openVsdx } from "./parse.js";
export { renderPage, PX_PER_INCH, type RenderedPage } from "./render.js";
export { resolveShape, type ResolvedShape } from "./resolve.js";
export { buildGeometry, type GeometryPath, type Segment, type SubPath } from "./geometry.js";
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
export { measureText, wrapText } from "./text.js";
export * from "./editor/model.js";
export { GEOMETRIES, flatten, nodeOutline, pathData } from "./editor/library.js";
export * from "./editor/routing.js";
export { writeVsdx, type WriteOptions } from "./editor/write.js";
export { importVsdx } from "./editor/import.js";
export * from "./editor/ai.js";
