/** Share a drawing with colleagues, and join one from a link. */
import { useState } from "react";
import { COLORS, isOwner, loadIdentity, suggestedColor, type Identity } from "./sync/identity.js";
import { shareLink, type ShareInfo } from "./sync/session.js";
import type { Shared } from "./sync/useShared.js";

export function ShareIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <circle cx="12" cy="3.5" r="2" />
      <circle cx="4" cy="8" r="2" />
      <circle cx="12" cy="12.5" r="2" />
      <path d="M5.8 7 10.2 4.5M5.8 9 10.2 11.5" />
    </svg>
  );
}

function initial(name: string): string {
  return (name.trim()[0] ?? "?").toUpperCase();
}

export function Avatar({ name, color, size }: { name: string; color: string; size?: number }) {
  return (
    <span className="av" style={{ background: color, width: size, height: size }}>
      {initial(name)}
    </span>
  );
}

function IdentityFields({ identity, onChange, autoFocus }: { identity: Identity; onChange(identity: Identity): void; autoFocus?: boolean }) {
  return (
    <>
      <label className="field">
        <span>Your name</span>
        <input value={identity.name} maxLength={60} autoFocus={autoFocus} onChange={(e) => onChange({ ...identity, name: e.target.value })} placeholder="How others see you" />
      </label>
      <div className="field">
        <span>Your colour</span>
        <div className="swatches" role="radiogroup" aria-label="Your colour">
          {COLORS.map((c) => (
            <button
              type="button"
              key={c}
              role="radio"
              aria-checked={identity.color === c}
              aria-label={c}
              className={identity.color === c ? "on" : undefined}
              style={{ background: c }}
              onClick={() => onChange({ ...identity, color: c })}
            />
          ))}
        </div>
      </div>
    </>
  );
}

function useIdentityDraft(): [Identity, (identity: Identity) => void] {
  return useState<Identity>(() => loadIdentity() ?? { name: "", color: suggestedColor() });
}

function title(name: string): string {
  return name.replace(/\.vsdx$/i, "") || "Drawing";
}

export function ShareDialog({ shared, fileName, pageNames, onClose }: { shared: Shared; fileName: string; pageNames: Map<string, string>; onClose(): void }) {
  const [identity, setIdentity] = useIdentityDraft();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const startSharing = async () => {
    if (!identity.name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await shared.start({ name: identity.name.trim(), color: identity.color });
    } catch (e) {
      setError(e instanceof Error ? e.message : "The drawing could not be shared.");
    } finally {
      setBusy(false);
    }
  };

  const act = async (step: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await step();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  };

  const link = shared.id ? shareLink(shared.id) : "";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
    } catch {
      // Not allowed on plain http in some browsers: select the text instead.
      (document.getElementById("share-link") as HTMLInputElement | null)?.select();
      document.execCommand("copy");
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="dim" onMouseDown={onClose}>
      <div className="dialog share-dialog" role="dialog" aria-label="Share this drawing" onMouseDown={(e) => e.stopPropagation()}>
        {!shared.id ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void startSharing();
            }}
          >
            <h3>
              <ShareIcon size={18} /> Share “{title(fileName)}”
            </h3>
            <p>Colleagues on your network open a link and edit this drawing with you, live. Nobody needs an account.</p>
            <IdentityFields identity={identity} onChange={setIdentity} autoFocus={!identity.name} />
            <div className="note">
              The drawing will be stored on this OpenVisio server, and anyone with the link can edit it. Until you press Start sharing, it stays in this browser only.
            </div>
            {error && <p className="share-error">{error}</p>}
            <div className="dfoot">
              <button type="button" className="btn" onClick={onClose}>Cancel</button>
              <button type="submit" className="btn primary" disabled={busy || !identity.name.trim()}>
                {busy ? "Sharing…" : "Start sharing"}
              </button>
            </div>
          </form>
        ) : (
          <>
            <h3>
              <ShareIcon size={18} /> Sharing “{title(fileName)}”
            </h3>
            <div className="field">
              <span>Link</span>
              <div className="linkrow">
                <input id="share-link" value={link} readOnly onFocus={(e) => e.target.select()} />
                <button type="button" className="btn primary" onClick={() => void copy()}>{copied ? "✓ Copied" : "Copy link"}</button>
              </div>
            </div>
            <div className="field">
              <span>People with the link can</span>
              {shared.owner ? (
                <div className="seg" role="radiogroup" aria-label="People with the link can">
                  {(["edit", "view"] as const).map((a) => (
                    <button
                      type="button"
                      key={a}
                      role="radio"
                      aria-checked={shared.access === a}
                      className={shared.access === a ? "on" : undefined}
                      disabled={busy}
                      onClick={() => void act(() => shared.setAccess(a))}
                    >
                      {a === "edit" ? "Edit" : "View only"}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="muted">{shared.access === "edit" ? "Edit the drawing." : "Look at the drawing. Only the person who shared it can change it."}</p>
              )}
            </div>
            <div className="field">
              <span>In this drawing now</span>
              <ul className="people">
                {shared.me && (
                  <li>
                    <Avatar name={shared.me.name} color={shared.me.color} size={24} />
                    {shared.me.name} <span className="muted">(you{isOwner(shared.id) ? ", owner" : ""})</span>
                  </li>
                )}
                {shared.peers.map((p) => (
                  <li key={p.id}>
                    <Avatar name={p.name} color={p.color} size={24} />
                    {p.name}
                    {p.owner && <span className="muted">(owner)</span>}
                    <span className="where">{pageNames.get(p.page) ?? ""}</span>
                  </li>
                ))}
              </ul>
            </div>
            {error && <p className="share-error">{error}</p>}
            <div className="dfoot">
              {shared.owner && (
                <>
                  <button
                    type="button"
                    className="btn danger left"
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm("Stop sharing? Everyone else is disconnected, and the drawing is removed from the server. It stays here, in this browser.")) {
                        void act(async () => {
                          await shared.stopSharing();
                          onClose();
                        });
                      }
                    }}
                  >
                    Stop sharing
                  </button>
                  <button
                    type="button"
                    className="btn line"
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm("Make a new link? The current link stops working, and people who are in the drawing now need the new link to come back.")) {
                        void act(() => shared.newLink());
                      }
                    }}
                  >
                    New link
                  </button>
                </>
              )}
              <button type="button" className="btn primary" onClick={onClose}>Done</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export function JoinDialog({ info, onJoin, onCancel }: { info: ShareInfo; onJoin(identity: Identity): void; onCancel(): void }) {
  const [identity, setIdentity] = useIdentityDraft();
  return (
    <div className="dim">
      <form
        className="dialog share-dialog"
        role="dialog"
        aria-label="Join a shared drawing"
        onSubmit={(e) => {
          e.preventDefault();
          if (identity.name.trim()) onJoin({ name: identity.name.trim(), color: identity.color });
        }}
      >
        <h3>Join “{title(info.name)}”</h3>
        <p>
          {info.ownerName ? <b>{info.ownerName}</b> : "Someone"} shared this drawing. Everyone in it sees your name next to your changes.
        </p>
        <IdentityFields identity={identity} onChange={setIdentity} autoFocus />
        <p className="muted small">Your name and colour are kept in this browser, so you are asked only once.</p>
        <div className="dfoot">
          <button type="button" className="btn" onClick={onCancel}>Not now</button>
          <button type="submit" className="btn primary" disabled={!identity.name.trim()}>Join</button>
        </div>
      </form>
    </div>
  );
}
