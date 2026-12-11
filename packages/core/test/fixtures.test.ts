import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DOMParser } from "@xmldom/xmldom";
import { openVsdx, renderPage, walkShapes } from "../src/index.js";

const dir = join(import.meta.dirname, "../../../fixtures/vsdx");
const files = readdirSync(dir).filter((f) => f.endsWith(".vsdx"));
/** Set OV_DUMP=<folder> to write the rendered SVGs for a visual check. */
const dump = process.env.OV_DUMP;

describe("fixture files", () => {
  it("has fixtures to test", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)("%s opens and every page renders to well-formed SVG", (file) => {
    const doc = openVsdx(new Uint8Array(readFileSync(join(dir, file))));
    expect(doc.pages.length).toBeGreaterThan(0);
    doc.pages.forEach((page, i) => {
      const { svg, width, height, shapeCount } = renderPage(doc, page);
      expect(width).toBeGreaterThan(0);
      expect(height).toBeGreaterThan(0);
      expect(svg).not.toMatch(/NaN|Infinity|undefined/);
      const errors: string[] = [];
      new DOMParser({ onError: (level, message) => errors.push(`${level}: ${message}`) }).parseFromString(svg, "image/svg+xml");
      expect(errors).toEqual([]);
      const drawable = [...walkShapes(page.shapes)].filter((s) => s.type !== "Guide").length;
      expect(shapeCount).toBeGreaterThanOrEqual(drawable);
      if (dump) {
        mkdirSync(dump, { recursive: true });
        writeFileSync(join(dump, `${file.replace(/\.vsdx$/, "")}-${i + 1}.svg`), svg);
      }
    });
  });
});
