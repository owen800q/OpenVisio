/** Who this browser is in shared drawings: a name and a colour, asked for once. */

export interface Identity {
  name: string;
  color: string;
}

export const COLORS = ["#177dcc", "#d6336c", "#1f9d6b", "#e07a00", "#6f52d9", "#0e9aa7", "#8a5a2b"];

const KEY = "openvisio.identity";

export function loadIdentity(): Identity | null {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Identity> | null;
    if (value && typeof value.name === "string" && value.name.trim() && typeof value.color === "string") return { name: value.name, color: value.color };
  } catch {
    // Unreadable: ask again.
  }
  return null;
}

export function saveIdentity(identity: Identity): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(identity));
  } catch {
    // Private mode: the name is asked for again next time.
  }
}

export function suggestedColor(): string {
  return COLORS[Math.floor(Math.random() * COLORS.length)] as string;
}

/** Owner keys of the drawings this browser shared, by drawing id. */
export function saveOwnerKey(id: string, key: string): void {
  try {
    const keys = JSON.parse(localStorage.getItem("openvisio.owned") ?? "{}") as Record<string, string>;
    keys[id] = key;
    localStorage.setItem("openvisio.owned", JSON.stringify(keys));
  } catch {
    // Without storage the drawing is still shared; only owner controls need the key.
  }
}

export function isOwner(id: string): boolean {
  try {
    const keys = JSON.parse(localStorage.getItem("openvisio.owned") ?? "{}") as Record<string, string>;
    return typeof keys[id] === "string";
  } catch {
    return false;
  }
}
