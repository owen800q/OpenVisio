/** Images attached to a message for the AI agent. */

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
