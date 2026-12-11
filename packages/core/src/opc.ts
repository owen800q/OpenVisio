/**
 * Open Packaging Conventions (OPC) reader.
 *
 * A .vsdx file is a ZIP archive of "parts" (XML documents, images, ...) tied
 * together by relationship parts (`_rels/*.rels`). Every part is kept as raw
 * bytes so that a later writer can copy parts it does not understand
 * untouched.
 */
import { unzipSync } from "fflate";
import { DOMParser, type Document, type Element } from "@xmldom/xmldom";

export interface Relationship {
  id: string;
  type: string;
  /** Absolute part name of the target, e.g. `/visio/pages/page1.xml`. */
  target: string;
  external: boolean;
}

export interface OpcPackage {
  /** Part name (always with a leading slash) to raw bytes. */
  parts: Map<string, Uint8Array>;
}

export class VsdxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VsdxError";
  }
}

export function openPackage(bytes: Uint8Array): OpcPackage {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch {
    throw new VsdxError("File is not a ZIP package. Only .vsdx, .vsdm, .vssx and .vstx files are supported.");
  }
  const parts = new Map<string, Uint8Array>();
  for (const [name, data] of Object.entries(entries)) {
    if (name.endsWith("/")) continue;
    parts.set("/" + name.replace(/^\/+/, ""), data);
  }
  return { parts };
}

/** Case-insensitive part lookup; OPC part names are case-insensitive. */
export function getPart(pkg: OpcPackage, name: string): Uint8Array | undefined {
  const direct = pkg.parts.get(name);
  if (direct) return direct;
  const lower = name.toLowerCase();
  for (const [key, value] of pkg.parts) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

const decoder = new TextDecoder("utf-8");

export function parseXml(bytes: Uint8Array): Document {
  const text = decoder.decode(bytes);
  return new DOMParser({ onError: () => undefined }).parseFromString(text, "text/xml");
}

export function readXml(pkg: OpcPackage, name: string): Document | undefined {
  const bytes = getPart(pkg, name);
  return bytes ? parseXml(bytes) : undefined;
}

/** Path of the relationship part that belongs to `partName` ("" for the package root). */
function relsPartName(partName: string): string {
  if (partName === "") return "/_rels/.rels";
  const slash = partName.lastIndexOf("/");
  return `${partName.slice(0, slash)}/_rels/${partName.slice(slash + 1)}.rels`;
}

function resolveTarget(source: string, target: string): string {
  if (target.startsWith("/")) return target;
  const stack = source === "" ? [] : source.split("/").slice(1, -1);
  for (const segment of target.split("/")) {
    if (segment === "." || segment === "") continue;
    if (segment === "..") stack.pop();
    else stack.push(segment);
  }
  return "/" + stack.join("/");
}

export function getRelationships(pkg: OpcPackage, partName: string): Relationship[] {
  const doc = readXml(pkg, relsPartName(partName));
  if (!doc?.documentElement) return [];
  const result: Relationship[] = [];
  for (const el of children(doc.documentElement, "Relationship")) {
    const external = el.getAttribute("TargetMode") === "External";
    const target = el.getAttribute("Target") ?? "";
    result.push({
      id: el.getAttribute("Id") ?? "",
      type: el.getAttribute("Type") ?? "",
      target: external ? target : resolveTarget(partName, target),
      external,
    });
  }
  return result;
}

/** Direct child elements, optionally filtered by local name. */
export function children(parent: Element, localName?: string): Element[] {
  const result: Element[] = [];
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    if (node.nodeType !== 1) continue;
    const el = node as Element;
    if (!localName || el.localName === localName) result.push(el);
  }
  return result;
}

export function child(parent: Element, localName: string): Element | undefined {
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 1 && (node as Element).localName === localName) return node as Element;
  }
  return undefined;
}

export type { Document, Element };
