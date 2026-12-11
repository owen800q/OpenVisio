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
