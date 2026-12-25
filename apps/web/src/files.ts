/** Reading pictures and writing .vsdx files in the browser. */
import { writeVsdx, type Diagram } from "@openvisio/core";

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/svg+xml", "image/webp"];

export function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The picture could not be read."));
    image.src = dataUrl;
  });
}

/** Natural size of a picture, scaled to fit a box of `max` pixels. */
export async function imageSize(dataUrl: string, max = 96): Promise<{ w: number; h: number }> {
  const image = await loadImage(dataUrl);
  const w = image.naturalWidth || max;
  const h = image.naturalHeight || max;
  const scale = max / Math.max(w, h);
  return { w: Math.max(8, Math.round(w * scale)), h: Math.max(8, Math.round(h * scale)) };
}

/** Draw a picture to a PNG, because Visio only shows bitmaps. */
async function toPng(dataUrl: string, size = 256): Promise<Uint8Array> {
  const image = await loadImage(dataUrl);
  const w = image.naturalWidth || size;
  const h = image.naturalHeight || size;
  const scale = size / Math.max(w, h);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No canvas");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("No PNG");
  return new Uint8Array(await blob.arrayBuffer());
}

/** Build the .vsdx bytes; pictures Visio cannot show are turned into PNGs first. */
export async function buildVsdx(diagram: Diagram, title: string): Promise<Uint8Array> {
  const urls = new Set<string>();
  for (const page of diagram.pages) {
    for (const node of page.nodes) {
      const url = node.image?.dataUrl;
      if (url && !/^data:image\/(png|jpeg);/.test(url)) urls.add(url);
    }
  }
  const pngs = new Map<string, Uint8Array>();
  await Promise.all(
    [...urls].map(async (url) => {
      try {
        pngs.set(url, await toPng(url));
      } catch {
        // Left out: the writer falls back to a plain box for this picture.
      }
    }),
  );
  return writeVsdx(diagram, {
    title,
    rasterize: (url) => {
      const bytes = pngs.get(url);
      return bytes ? { bytes, extension: "png" } : undefined;
    },
  });
}

/** Hand a finished file to the person: a browser download, or a Save dialog in the desktop app. */
export function download(bytes: Uint8Array, name: string, type = "application/vnd.ms-visio.drawing"): void {
  const blob = new Blob([bytes as BlobPart], { type });
  const desktop = window.openvisioDesktop;
  if (desktop) {
    void readAsDataUrl(blob).then((url) => desktop.save(name, url.slice(url.indexOf(",") + 1)));
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
