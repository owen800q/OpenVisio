/**
 * What the app keeps in this browser: the drawing in progress and the
 * person's own uploaded shapes. Nothing here leaves the machine.
 */
import type { Diagram } from "@openvisio/core";

export interface CustomShape {
  id: string;
  name: string;
  dataUrl: string;
  w: number;
  h: number;
}

export interface SavedWork {
  name: string;
  diagram: Diagram;
}

const DB_NAME = "openvisio";
const STORE = "kv";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function get<T>(key: string): Promise<T | undefined> {
  const db = await open();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const request = db.transaction(STORE).objectStore(STORE).get(key);
      request.onsuccess = () => resolve(request.result as T | undefined);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

async function set(key: string, value: unknown): Promise<void> {
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export const loadWork = () => get<SavedWork>("work").catch(() => undefined);
export const saveWork = (work: SavedWork) => set("work", work);
export const loadCustomShapes = () => get<CustomShape[]>("shapes").then((s) => s ?? []).catch(() => []);
export const saveCustomShapes = (shapes: CustomShape[]) => set("shapes", shapes);
