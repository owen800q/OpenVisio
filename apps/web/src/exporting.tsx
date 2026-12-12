/**
 * Export a page as SVG, PNG or PDF. This module is loaded only when an export
 * is asked for, because the PDF writer is large.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { renderPage, routePage, type DiagramPage, type Page, type VisioDocument } from "@openvisio/core";
import { PageShapes } from "./Canvas.js";

export interface PageImage {
  /** A standalone SVG document. */
  svg: string;
  /** Page size in pixels at 96 dpi. */
  width: number;
  height: number;
}

const PAPER = "#ffffff";

/** An editor page, drawn as on the canvas but without the grid, selection or hit areas. */
export function editorPageImage(page: DiagramPage): PageImage {
  const { width, height } = page;
  const svg = renderToStaticMarkup(
    <svg xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${width} ${height}`} width={width} height={height}>
      <rect width={width} height={height} fill={PAPER} />
      <PageShapes page={page} routes={routePage(page)} paper={PAPER} bare />
    </svg>,
  );
  return { svg, width, height };
}

/** A page of a file opened in the viewer, as the viewer shows it. */
export function viewerPageImage(doc: VisioDocument, page: Page): PageImage {
  const { svg, width, height } = renderPage(doc, page);
  return { svg, width, height };
}

export function svgFile(image: PageImage): Uint8Array {
  return new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>\n${image.svg}`);
}

/** Largest side of an exported bitmap, in pixels; browsers refuse much larger canvases. */
const MAX_SIDE = 8192;

/** Draw the page to a PNG, `scale` pixels for each 96-dpi pixel (2 gives 192 dpi). */
export async function pngFile(image: PageImage, scale = 2): Promise<Uint8Array> {
  const canvas = await drawToCanvas(image, scale);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("The page could not be turned into a PNG.");
  return new Uint8Array(await blob.arrayBuffer());
}

async function drawToCanvas(image: PageImage, scale: number): Promise<HTMLCanvasElement> {
  const factor = Math.min(scale, MAX_SIDE / Math.max(image.width, image.height, 1));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * factor));
  canvas.height = Math.max(1, Math.round(image.height * factor));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot draw the page.");
  const url = URL.createObjectURL(new Blob([image.svg], { type: "image/svg+xml" }));
  try {
    const picture = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("The page could not be drawn."));
      img.src = url;
    });
    context.fillStyle = PAPER;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  } finally {
    URL.revokeObjectURL(url);
  }
  return canvas;
}

/** PDF points per 96-dpi pixel. */
const PT = 72 / 96;

/**
 * The PDF's built-in fonts only cover Western European letters. A page with
 * other text (Chinese, Greek, Cyrillic, …) is placed as a sharp picture
 * instead, so its text still shows; every other page stays vector.
 */
function needsPicture(svg: string): boolean {
  // Text content only: everything between tags, with entities left as they are.
  const text = svg.replace(/<[^>]*>/g, "");
  // eslint-disable-next-line no-control-regex
  return /[^\x00-\xff–—‘’“”•…€]/.test(text);
}

/** One PDF with a page for each image, each the size of its drawing page. */
export async function pdfFile(images: PageImage[], title: string): Promise<Uint8Array> {
  const [{ jsPDF }] = await Promise.all([import("jspdf"), import("svg2pdf.js")]);
  const size = (image: PageImage): [number, number] => [image.width * PT, image.height * PT];
  const orientation = (image: PageImage) => (image.width > image.height ? "landscape" : "portrait");
  const first = images[0];
  if (!first) throw new Error("There is no page to export.");
  const pdf = new jsPDF({ unit: "pt", format: size(first), orientation: orientation(first), compress: true });
  pdf.setProperties({ title, creator: "OpenVisio" });

  // svg2pdf reads styles from the live document, so each page is attached while it is drawn.
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-100000px;top:0;width:0;height:0;overflow:hidden;";
  document.body.append(host);
  try {
    for (const [i, image] of images.entries()) {
      if (i > 0) pdf.addPage(size(image), orientation(image));
      const [w, h] = size(image);
      if (needsPicture(image.svg)) {
        const canvas = await drawToCanvas(image, 3);
        pdf.addImage(canvas, "PNG", 0, 0, w, h, undefined, "FAST");
        continue;
      }
      host.innerHTML = image.svg;
      const element = host.querySelector("svg");
      if (!element) continue;
      await pdf.svg(element, { x: 0, y: 0, width: w, height: h });
    }
  } finally {
    host.remove();
  }
  return new Uint8Array(pdf.output("arraybuffer"));
}
