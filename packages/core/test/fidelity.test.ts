import { readFileSync } from "node:fs";
import { join } from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_STYLE,
  activeRuns,
  createDiagram,
  importVsdx,
  openVsdx,
  pageThemeContext,
  renderPage,
  resolveShape,
  restyleNode,
  resolveThemeColor,
  roundCorners,
  writeVsdx,
  type DiagramNode,
} from "../src/index.js";

const FIXTURE = join(import.meta.dirname, "../../../fixtures/vsdx/test_master_multiple_child_shapes.vsdx");

function rect(): string {
  const row = (t: string, ix: number, x: number, y: number) => `<Row T='${t}' IX='${ix}'><Cell N='X' V='${x}'/><Cell N='Y' V='${y}'/></Row>`;
  return (
    `<Section N='Geometry' IX='0'><Cell N='NoFill' V='0'/><Cell N='NoLine' V='0'/><Cell N='NoShow' V='0'/>` +
    row("RelMoveTo", 1, 0, 0) + row("RelLineTo", 2, 1, 0) + row("RelLineTo", 3, 1, 1) + row("RelLineTo", 4, 0, 1) + row("RelLineTo", 5, 0, 0) +
    `</Section>`
  );
}

function shape(id: number, x: number, inner: string): string {
  return (
    `<Shape ID='${id}' NameU='Box.${id}' Type='Shape' LineStyle='3' FillStyle='3' TextStyle='3'>` +
    `<Cell N='PinX' V='${x}'/><Cell N='PinY' V='2'/><Cell N='Width' V='2'/><Cell N='Height' V='1'/>` +
    `<Cell N='LocPinX' V='1'/><Cell N='LocPinY' V='0.5'/>${inner}${rect()}</Shape>`
  );
}

/**
 * A file Visio saved with the Office theme, with test shapes added to its page:
 * 100 takes everything from the theme, 101 has a gradient, 102 mixes bold and
 * regular text, 103 has rounded corners.
 */
function themedFile(themeIndex = "59"): Uint8Array {
  const files = unzipSync(new Uint8Array(readFileSync(FIXTURE)));
  const pageName = "visio/pages/page1.xml";
  const shapes =
    shape(100, 1.5, `<Text>Themed</Text>`) +
    shape(
      101,
      4,
      `<Cell N='FillForegnd' V='#ff0000'/><Cell N='FillPattern' V='1'/><Cell N='FillGradientEnabled' V='1'/>` +
        `<Cell N='FillGradientDir' V='0'/><Cell N='FillGradientAngle' V='1.5707963267949'/>` +
        `<Section N='FillGradient'><Row IX='0'><Cell N='GradientStopColor' V='#ff0000'/><Cell N='GradientStopPosition' V='0'/></Row>` +
        `<Row IX='1'><Cell N='GradientStopColor' V='#0000ff'/><Cell N='GradientStopColorTrans' V='0.5'/><Cell N='GradientStopPosition' V='1'/></Row>` +
        `<Row IX='2' Del='1'/></Section>`,
    ) +
    shape(
      102,
      6.5,
      `<Cell N='FillForegnd' V='#ffffff'/><Section N='Character'><Row IX='0'><Cell N='Font' V='Calibri'/><Cell N='Color' V='#000000'/><Cell N='Style' V='1'/><Cell N='Size' V='0.125'/></Row>` +
        `<Row IX='1'><Cell N='Font' V='Calibri'/><Cell N='Color' V='#000000'/><Cell N='Style' V='0'/><Cell N='Size' V='0.125'/></Row></Section>` +
        `<Text><cp IX='0'/>Title\n<cp IX='1'/>Body text here</Text>`,
    ) +
    shape(103, 9, `<Cell N='FillForegnd' V='#eeeeee'/><Cell N='Rounding' V='0.1'/>`);
  let page = strFromU8(files[pageName]!);
  page = page.replace("</Shapes></PageContents>", `${shapes}</Shapes></PageContents>`);
  files[pageName] = strToU8(page);
  const pages = "visio/pages/pages.xml";
  files[pages] = strToU8(strFromU8(files[pages]!).replace(/<Cell N='ThemeIndex' V='\d+'/, `<Cell N='ThemeIndex' V='${themeIndex}'`));
  return zipSync(files);
}

describe("themes", () => {
  it("reads the theme part", () => {
    const doc = openVsdx(themedFile());
    const theme = doc.theme;
    expect(theme).toBeDefined();
    expect(theme?.colors["accent1"]).toBe("#4672c4");
    expect(theme?.variationColors[0]?.[0]).toBe("#4672c4");
    expect(theme?.variationStyles[0]?.[0]).toEqual({ fill: 4, line: 4, font: 4 });
    expect(theme?.shapes.fills).toHaveLength(6);
    expect(theme?.connectors.lines[0]?.width).toBeCloseTo(1 / 72, 6);
  });

  it("applies tints and shades", () => {
    const theme = openVsdx(themedFile()).theme!;
    expect(resolveThemeColor(theme, { base: "#808080", mods: [["shade", 0.5]] }).color).toBe("#404040");
    expect(resolveThemeColor(theme, { base: "#000000", mods: [["tint", 0.25]] }).color).toBe("#bfbfbf");
    expect(resolveThemeColor(theme, { base: "phClr", mods: [["alpha", 0.4]] }, "#123456")).toEqual({ color: "#123456", alpha: 0.4 });
  });

  it("fills a themed shape with the theme colours", () => {
    const doc = openVsdx(themedFile());
    const page = doc.pages[0]!;
    const rs = resolveShape(doc, page.shapes.find((s) => s.id === "100")!, undefined, pageThemeContext(doc, page));
    // The Office theme's first variant style: solid fill in the variant colour, text in light 1.
    expect(rs.cell("FillForegnd")?.v).toBe("Themed");
    expect(rs.value("FillForegnd")).toBe("#4672c4");
    expect(rs.value("FillPattern")).toBe("1");
    expect(rs.value("FillGradientEnabled")).toBe("0");
    expect(rs.row("Character", 0).get("Color")?.v).toBe("#feffff");
    expect(rs.row("Character", 0).get("Font")?.v).toBe("Calibri");
    expect(renderPage(doc, page).svg).toContain('fill="#4672c4"');
  });

  it("leaves themed cells alone on a page without a theme", () => {
    const doc = openVsdx(themedFile("0"));
    const page = doc.pages[0]!;
    expect(pageThemeContext(doc, page)).toBeUndefined();
    const rs = resolveShape(doc, page.shapes.find((s) => s.id === "100")!, undefined, pageThemeContext(doc, page));
    expect(rs.value("FillForegnd")).toBe("Themed");
    expect(renderPage(doc, page).svg).not.toContain('fill="#4672c4"');
  });

  it("brings theme colours into the editor", () => {
    const diagram = importVsdx(openVsdx(themedFile()));
    const node = diagram.pages[0]!.nodes.find((n) => n.text === "Themed");
    expect(node?.style.fill).toBe("#4672c4");
    expect(node?.style.textColor).toBe("#feffff");
  });
});

describe("gradients", () => {
  it("draws a linear gradient with every stop", () => {
    const doc = openVsdx(themedFile());
    const svg = renderPage(doc, doc.pages[0]!).svg;
    const gradient = /<linearGradient id="([^"]+)"[^>]*>(.*?)<\/linearGradient>/.exec(svg);
    expect(gradient).not.toBeNull();
    expect(gradient?.[2]).toBe('<stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff" stop-opacity="0.5"/>');
    expect(svg).toContain(`fill="url(#${gradient?.[1]})"`);
  });

  it("runs a 90 degree gradient from top to bottom", () => {
    const doc = openVsdx(themedFile());
    const svg = renderPage(doc, doc.pages[0]!).svg;
    // In the shape's own coordinates (y up) the gradient goes from the top edge down.
    const m = /<linearGradient[^>]* x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)"/.exec(svg);
    expect(m?.slice(1).map(Number)).toEqual([1, 1, 1, 0]);
  });

  it("keeps gradients through the editor and back", () => {
    const diagram = importVsdx(openVsdx(themedFile()));
    const node = diagram.pages[0]!.nodes.find((n) => n.style.gradient);
    expect(node?.style.gradient).toEqual({
      kind: "linear",
      angle: 90,
      stops: [
        { offset: 0, color: "#ff0000" },
        { offset: 1, color: "#0000ff", opacity: 0.5 },
      ],
    });
    const again = importVsdx(openVsdx(writeVsdx(diagram)));
    expect(again.pages[0]!.nodes.find((n) => n.id === node?.id)?.style.gradient).toEqual(node?.style.gradient);
  });

  it("drops the gradient when a new fill colour is picked", () => {
    const node: DiagramNode = {
      id: "n",
      type: "rect",
      name: "Box",
      x: 0,
      y: 0,
      w: 10,
      h: 10,
      angle: 0,
      text: "",
      style: { ...DEFAULT_STYLE, gradient: { kind: "linear", angle: 0, stops: [] } },
    };
    expect(restyleNode(node, { fill: "#00ff00" }).style.gradient).toBeUndefined();
    expect(restyleNode(node, { stroke: "#00ff00" }).style.gradient).toBeDefined();
  });
});

describe("mixed text formatting", () => {
  it("draws each run in its own format", () => {
    const doc = openVsdx(themedFile());
    const svg = renderPage(doc, doc.pages[0]!).svg;
    const text = /<g class="ov-shape" data-shape-id="102".*?(<text .*?<\/text>)/.exec(svg)?.[1] ?? "";
    // The <text> carries the first run's format; the body run switches bold off.
    expect(text).toMatch(/<text [^>]*font-weight="bold"><tspan [^>]*>Title<\/tspan>/);
    expect(text).toMatch(/<tspan [^>]*font-weight="normal">Body text here<\/tspan>/);
  });

  it("keeps the runs in the editor and in saved files", () => {
    const diagram = importVsdx(openVsdx(themedFile()));
    const node = diagram.pages[0]!.nodes.find((n) => n.text.startsWith("Title"))!;
    expect(node.text).toBe("Title\nBody text here");
    // The longer, regular run sets the node style; the title is marked bold.
    expect(node.style.bold).toBe(false);
    expect(node.runs).toEqual([{ text: "Title\n", bold: true }, { text: "Body text here" }]);
    const again = importVsdx(openVsdx(writeVsdx(diagram))).pages[0]!.nodes.find((n) => n.id === node.id);
    expect(again?.runs).toEqual(node.runs);
  });

  it("stops using runs once the text is edited or restyled", () => {
    const node = importVsdx(openVsdx(themedFile())).pages[0]!.nodes.find((n) => n.text.startsWith("Title"))!;
    expect(activeRuns(node)).toBeDefined();
    expect(activeRuns({ ...node, text: "Changed" })).toBeUndefined();
    expect(restyleNode(node, { bold: true }).runs).toBeUndefined();
    expect(restyleNode(node, { fill: "#ff0000" }).runs).toBeDefined();
  });

  it("writes cp markers that Visio reads", () => {
    const diagram = createDiagram();
    diagram.pages[0]!.nodes.push({
      id: "t",
      type: "rect",
      name: "Box",
      x: 10,
      y: 10,
      w: 100,
      h: 50,
      angle: 0,
      text: "A\nB",
      style: { ...DEFAULT_STYLE },
      runs: [{ text: "A\n", bold: true }, { text: "B" }],
    });
    const files = unzipSync(writeVsdx(diagram));
    const page = strFromU8(files["visio/pages/page1.xml"]!);
    expect(page).toContain("<Text><cp IX='1'/>A\n<cp IX='0'/>B</Text>");
    expect(page).toContain("<Row IX='1'><Cell N='Font' V='Calibri'/>");
  });
});

describe("rounded corners", () => {
  it("rounds every corner of a straight outline", () => {
    const sub = {
      closed: true,
      segments: [
        { k: "M" as const, x: 0, y: 0 },
        { k: "L" as const, x: 2, y: 0 },
        { k: "L" as const, x: 2, y: 1 },
        { k: "L" as const, x: 0, y: 1 },
        { k: "L" as const, x: 0, y: 0 },
      ],
    };
    const rounded = roundCorners(sub, 0.1);
    expect(rounded.segments.filter((s) => s.k === "C")).toHaveLength(4);
    expect(rounded.segments[0]).toEqual({ k: "M", x: 0, y: 0.1 });
    // A radius larger than half a side is cut down to fit.
    const big = roundCorners(sub, 5).segments.filter((s) => s.k === "L");
    expect(big.every((s) => s.y >= 0 && s.y <= 1)).toBe(true);
  });

  it("draws the Rounding cell and keeps it through the editor", () => {
    const doc = openVsdx(themedFile());
    const svg = renderPage(doc, doc.pages[0]!).svg;
    const path = /data-shape-id="103".*?<path d="([^"]+)"/.exec(svg)?.[1] ?? "";
    expect(path).toContain("C");
    const diagram = importVsdx(doc);
    const node = diagram.pages[0]!.nodes.find((n) => n.style.rounding);
    expect(node?.style.rounding).toBeCloseTo(9.6, 2);
    expect(node?.type).toBe("rect");
    const again = importVsdx(openVsdx(writeVsdx(diagram))).pages[0]!.nodes.find((n) => n.id === node?.id);
    expect(again?.style.rounding).toBeCloseTo(9.6, 2);
    expect(again?.type).toBe("rect");
  });
});
