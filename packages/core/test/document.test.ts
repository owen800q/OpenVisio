import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { openVsdx, renderPage, resolveShape, VsdxError } from "../src/index.js";

const fixture = (name: string) =>
  openVsdx(new Uint8Array(readFileSync(join(import.meta.dirname, "../../../fixtures/vsdx", name))));

describe("openVsdx", () => {
  it("reads pages, names and sizes", () => {
    const doc = fixture("test4_connectors.vsdx");
    expect(doc.pages.map((p) => p.name)).toEqual(["Page-1", "Page-2", "Page-3"]);
    expect(doc.pages[0]?.width).toBeCloseTo(8.2677, 3);
    expect(doc.pages[0]?.height).toBeCloseTo(11.6929, 3);
    expect(doc.masters.size).toBe(3);
  });

  it("reads shape text", () => {
    const doc = fixture("test4_connectors.vsdx");
    const texts = doc.pages[0]?.shapes.map((s) => s.text?.map((r) => r.text).join("").trim());
    expect(texts).toContain("Shape A");
    expect(texts).toContain("Shape B");
  });

  it("rejects files that are not ZIP packages", () => {
    expect(() => openVsdx(strToU8("not a zip"))).toThrow(VsdxError);
  });

  it("rejects ZIP files that are not Visio documents", () => {
    const zip = zipSync({ "hello.txt": strToU8("hello") });
    expect(() => openVsdx(zip)).toThrow(/not a Visio document/);
  });
});

describe("inheritance", () => {
  it("takes cells and geometry from the master when the shape has none of its own", () => {
    const doc = fixture("test_master.vsdx");
    const page = doc.pages[0];
    const instance = page?.shapes.find((s) => s.masterId !== undefined);
    expect(instance).toBeDefined();
    if (!instance) return;
    const resolved = resolveShape(doc, instance);
    expect(resolved.masterShape).toBeDefined();
    expect(resolved.geometry().length).toBeGreaterThan(0);
    // The line weight is not stored on the instance; it comes from the master or a style sheet.
    expect(instance.cells.has("LineWeight")).toBe(false);
    expect(resolved.value("LineWeight")).toBeDefined();
  });

  it("falls back to style sheets for cells no shape defines", () => {
    const doc = fixture("test1.vsdx");
    const shape = doc.pages[0]?.shapes[0];
    expect(shape).toBeDefined();
    if (!shape) return;
    const resolved = resolveShape(doc, shape);
    expect(shape.cells.has("LinePattern")).toBe(false);
    expect(resolved.value("LinePattern")).toBeDefined();
    expect(resolved.row("Character", 0).get("Size")).toBeDefined();
  });
});

describe("renderPage", () => {
  it("draws shape text and escapes markup characters", () => {
    const doc = fixture("test3_house.vsdx");
    const page = doc.pages[0];
    if (!page) throw new Error("no page");
    const { svg } = renderPage(doc, page);
    expect(svg).toContain("Shape Text");
    expect(svg).toContain('data-shape-id="');
    expect(svg).not.toMatch(/<script/i);
  });

  it("uses explicit colours from the file", () => {
    const doc = fixture("test12_colors.vsdx");
    const page = doc.pages[0];
    if (!page) throw new Error("no page");
    expect(renderPage(doc, page).svg).toContain('fill="#ff0000"');
  });
});
