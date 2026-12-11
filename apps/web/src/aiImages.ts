/** Images attached to a message for the AI agent. */
import { openVsdx, renderPage, writeVsdx, type DiagramPage } from "@openvisio/core";

/** Longest side sent to the model; larger pictures are scaled down. */
const MAX_SIDE = 1568;
/** Files larger than this are refused before they are read. */
const MAX_FILE = 20 * 1024 * 1024;
export const MAX_IMAGES = 4;

export class ImageError extends Error {}

/**
 * Read an image file and return a data: URL small enough to send: scaled so
 * its longest side is at most 1568 pixels, as JPEG on a white background
 * (or PNG when it is small and already a PNG, to keep diagrams crisp).
 */
export async function prepareImage(file: Blob): Promise<string> {
  if (!file.type.startsWith("image/")) throw new ImageError("Only pictures can be attached.");
  if (file.size > MAX_FILE) throw new ImageError("That picture is larger than 20 MB.");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new ImageError("That picture could not be read.");
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new ImageError("That picture could not be read.");
  const keepPng = file.type === "image/png" && scale === 1 && file.size < 400 * 1024;
  if (!keepPng) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
  }
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return keepPng ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", 0.85);
}

/** The image files among a paste or a drop. */
export function imageFiles(items: DataTransfer | null): File[] {
  if (!items) return [];
  return [...items.files].filter((f) => f.type.startsWith("image/"));
}

/**
 * A picture of an editor page, drawn the way the viewer draws a saved file,
 * for models that can see images. Nothing if it cannot be drawn here.
 */
export async function pagePicture(page: DiagramPage): Promise<string | undefined> {
  try {
    const doc = openVsdx(writeVsdx({ pages: [page] }));
    const visio = doc.pages.find((p) => !p.background) ?? doc.pages[0];
    if (!visio) return undefined;
    const rendered = renderPage(doc, visio);
    const url = URL.createObjectURL(new Blob([rendered.svg], { type: "image/svg+xml" }));
    try {
      const img = new Image();
      img.decoding = "async";
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("The page could not be drawn."));
        img.src = url;
      });
      const scale = Math.min(2, MAX_SIDE / Math.max(rendered.width, rendered.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(rendered.width * scale));
      canvas.height = Math.max(1, Math.round(rendered.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) return undefined;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/jpeg", 0.85);
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch (e) {
    console.warn("No picture of the page for the AI check:", e);
    return undefined;
  }
}
