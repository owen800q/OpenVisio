/**
 * The connection to one shared drawing on the server: it keeps the shared
 * document in step with everyone else's, and reconnects when the network drops.
 */
import * as Y from "yjs";

export type ShareStatus = "connecting" | "live" | "reconnecting";

export interface Peer {
  id: number;
  name: string;
  color: string;
  /** Id of the page they are looking at. */
  page: string;
}

export interface ShareInfo {
  id: string;
  name: string;
  ownerName: string;
}

/** Origin of changes made in this browser; anything else came from elsewhere or from undo. */
export const LOCAL = Symbol("local");
const REMOTE = Symbol("remote");

export interface SessionEvents {
  /** The first full copy arrived; the drawing can be shown. */
  onSynced(): void;
  /** The document changed other than by `LOCAL` (someone else, or undo). */
  onChange(): void;
  onStatus(status: ShareStatus, waiting: number): void;
  onPeers(peers: Peer[]): void;
  onError(message: string): void;
}

export async function fetchShareEnabled(): Promise<boolean> {
  try {
    const response = await fetch("./api/share", { cache: "no-store" });
    if (!response.ok) return false;
    const body = (await response.json()) as { enabled?: boolean };
    return body.enabled === true;
  } catch {
    return false;
  }
}

export async function fetchShareInfo(id: string): Promise<ShareInfo | null> {
  try {
    const response = await fetch(`./api/shares/${encodeURIComponent(id)}`, { cache: "no-store" });
    if (!response.ok) return null;
    const body = (await response.json()) as Partial<ShareInfo>;
    return { id, name: String(body.name ?? ""), ownerName: String(body.ownerName ?? "") };
  } catch {
    return null;
  }
}

/** Store a drawing on the server. Returns its id and the key that marks this browser as its owner. */
export async function createShare(update: Uint8Array, name: string, owner: string): Promise<{ id: string; ownerKey: string }> {
  const query = new URLSearchParams({ name, owner });
  const response = await fetch(`./api/shares?${query}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: update as BodyInit,
  });
  const body = (await response.json().catch(() => ({}))) as { id?: string; ownerKey?: string; error?: { message?: string } };
  if (!response.ok || !body.id || !body.ownerKey) throw new Error(body.error?.message ?? "The server could not store the drawing.");
  return { id: body.id, ownerKey: body.ownerKey };
}

export function shareLink(id: string): string {
  return new URL(`/d/${id}`, window.location.href).href;
}

const RETRY_MS = [1000, 2000, 5000, 10000];

export class SharedSession {
  readonly doc = new Y.Doc();
  /** Undo and redo of this browser's own changes only. */
  readonly undo: Y.UndoManager;
  status: ShareStatus = "connecting";
  peers: Peer[] = [];
  synced = false;

  private socket: WebSocket | null = null;
  private open = false;
  /** Local changes not yet accepted by a live connection. */
  private waiting: Uint8Array[] = [];
  private retries = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private me = 0;
  private page = "";

  constructor(
    readonly id: string,
    private readonly identity: { name: string; color: string },
    private readonly events: SessionEvents,
  ) {
    this.undo = new Y.UndoManager([this.doc.getMap("pages"), this.doc.getArray("pageOrder")], {
      trackedOrigins: new Set([LOCAL]),
      captureTimeout: 1500,
    });
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE) return;
      if (this.open) this.sendUpdate(update);
      else {
        this.waiting.push(update);
        this.events.onStatus(this.status, this.waiting.length);
      }
    });
    this.doc.on("afterTransaction", (tr: Y.Transaction) => {
      if (tr.origin !== LOCAL && this.synced) this.events.onChange();
    });
    this.connect();
  }

  setPage(page: string): void {
    if (page === this.page) return;
    this.page = page;
    if (this.open) this.send(JSON.stringify({ t: "presence", page }));
  }

  destroy(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.socket?.close();
    this.undo.destroy();
    this.doc.destroy();
  }

  private send(data: string | Uint8Array): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(data as string | ArrayBufferView<ArrayBuffer>);
  }

  private sendUpdate(update: Uint8Array): void {
    const frame = new Uint8Array(update.length + 1);
    frame[0] = 1;
    frame.set(update, 1);
    this.send(frame);
  }

  private setStatus(status: ShareStatus): void {
    this.status = status;
    this.events.onStatus(status, this.waiting.length);
  }

  private connect(): void {
    if (this.closed) return;
    const url = new URL(`./api/shares/${this.id}/live`, window.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url);
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    socket.onopen = () => {
      socket.send(JSON.stringify({ t: "hello", name: this.identity.name, color: this.identity.color, page: this.page }));
    };
    socket.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        const bytes = new Uint8Array(event.data);
        if (bytes[0] === 1) Y.applyUpdate(this.doc, bytes.subarray(1), REMOTE);
        return;
      }
      this.message(JSON.parse(String(event.data)) as Record<string, unknown>);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.open = false;
      this.peers = [];
      this.events.onPeers(this.peers);
      if (this.closed) return;
      this.setStatus(this.synced ? "reconnecting" : "connecting");
      const delay = RETRY_MS[Math.min(this.retries, RETRY_MS.length - 1)] as number;
      this.retries += 1;
      this.timer = setTimeout(() => this.connect(), delay);
    };
  }

  private message(m: Record<string, unknown>): void {
    switch (m.t) {
      case "welcome":
        this.me = Number(m.you);
        this.peers = (m.peers as Peer[]) ?? [];
        this.events.onPeers(this.peers);
        break;
      case "synced": {
        this.retries = 0;
        this.open = true;
        const first = !this.synced;
        this.synced = true;
        for (const update of this.waiting.splice(0)) this.sendUpdate(update);
        if (m.compact === true) {
          // Many small changes are stored; replace them with the whole drawing.
          const state = Y.encodeStateAsUpdate(this.doc);
          const frame = new Uint8Array(state.length + 5);
          frame[0] = 2;
          new DataView(frame.buffer).setUint32(1, Number(m.count), true);
          frame.set(state, 5);
          this.send(frame);
        }
        if (this.page) this.send(JSON.stringify({ t: "presence", page: this.page }));
        this.setStatus("live");
        if (first) this.events.onSynced();
        else this.events.onChange();
        break;
      }
      case "join": {
        const peer = m.peer as Peer;
        if (peer.id !== this.me) this.peers = [...this.peers.filter((p) => p.id !== peer.id), peer];
        this.events.onPeers(this.peers);
        break;
      }
      case "presence":
        this.peers = this.peers.map((p) => (p.id === Number(m.id) ? { ...p, page: String(m.page ?? "") } : p));
        this.events.onPeers(this.peers);
        break;
      case "leave":
        this.peers = this.peers.filter((p) => p.id !== Number(m.id));
        this.events.onPeers(this.peers);
        break;
      case "error":
        this.events.onError(String(m.message ?? "The server refused a change."));
        break;
    }
  }
}
