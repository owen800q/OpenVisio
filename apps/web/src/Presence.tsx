/**
 * Other people in a shared drawing, drawn over the canvas: their pointers
 * with name tags, and outlines in their colour around what they selected.
 */
import { useEffect, useState } from "react";
import type { DiagramPage, Point } from "@openvisio/core";
import type { View } from "./Canvas.js";
import type { Peer } from "./sync/session.js";

/** A pointer that has not moved for this long fades away. */
const CURSOR_IDLE_MS = 10_000;

function Pointer({ color }: { color: string }) {
  return (
    <svg width="18" height="20" viewBox="0 0 18 20" aria-hidden="true">
      <path d="M1 1 L1 16 L5 12 L8 19 L11 17.6 L8 11 L14 11 Z" fill={color} stroke="#fff" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

export function PresenceLayer({ page, view, peers }: { page: DiagramPage; view: View; peers: Peer[] }) {
  // Re-check every second so idle pointers fade.
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const screen = ([x, y]: Point): Point => [x * view.zoom + view.x, y * view.zoom + view.y];
  const here = peers.filter((p) => p.page === page.id && p.state);

  return (
    <div className="presence" aria-hidden="true">
      {here.map((peer) => {
        const state = peer.state ?? {};
        const ids = new Set([...(state.selection ?? []), ...(state.editing ? [state.editing] : [])]);
        const nodes = page.nodes.filter((n) => ids.has(n.id));
        const doing = state.editing ? "typing" : state.down && nodes.length > 0 ? "moving" : "";
        const typing = state.editing && typeof state.typing === "string" ? state.typing : null;
        return nodes.map((n, i) => {
          const [left, top] = screen([n.x, n.y]);
          return (
            <div
              key={`${peer.id}-${n.id}`}
              className="rsel"
              style={{
                left: left - 3,
                top: top - 3,
                width: n.w * view.zoom + 6,
                height: n.h * view.zoom + 6,
                borderColor: peer.color,
                transform: n.angle ? `rotate(${n.angle}deg)` : undefined,
              }}
            >
              {i === 0 && (
                <b style={{ background: peer.color }}>
                  {peer.name}
                  {doing && ` · ${doing}`}
                </b>
              )}
              {i === 0 && typing !== null && n.id === state.editing && (
                <span className="rtyping" style={{ borderColor: peer.color }}>
                  {typing.slice(0, 200)}
                  <i style={{ background: peer.color }} />
                </span>
              )}
            </div>
          );
        });
      })}
      {here.map((peer) => {
        const cursor = peer.state?.cursor;
        if (!cursor) return null;
        const [left, top] = screen(cursor);
        const idle = now - (peer.seen ?? 0) > CURSOR_IDLE_MS;
        return (
          <div key={peer.id} className={`rcursor${idle ? " idle" : ""}`} style={{ left, top }}>
            <Pointer color={peer.color} />
            <b style={{ background: peer.color }}>{peer.name}</b>
          </div>
        );
      })}
    </div>
  );
}
