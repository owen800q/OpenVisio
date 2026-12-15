import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AiCompare } from "../AiCompare.js";
import type { Editor } from "../store.js";
import { connect, secret, type Options, type Question } from "./connection.js";
import type { Access } from "./drawing.js";

function Dialog({ children, close }: { children: ReactNode; close(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog className="dialog mcp-dialog" aria-label="Claude Code" ref={ref}
    onKeyDown={(e) => e.stopPropagation()} onCancel={close}>
    <h3>Claude Code <button className="ico" onClick={close} aria-label="Close">×</button></h3>
    {children}
  </dialog>;
}

// The pairing outlives the drawing, so the registered Claude Code server keeps working
// after opening another diagram or reloading. The workspace key stays per tab.
const PAIRING = "openvisio.mcp";

function loadPairing(): Options | undefined {
  try {
    const p = JSON.parse(localStorage.getItem(PAIRING) ?? "null") as Partial<Options> | null;
    if (!p || !/^[0-9a-f]{64}$/.test(p.token ?? "") || !/^[0-9a-f]{32}$/.test(p.folder ?? "")
      || !(p.access === "read" || p.access === "review" || p.access === "auto")) return undefined;
    const workspaceKey = p.access === "read" ? "" : sessionStorage.getItem(PAIRING + ".key") ?? "";
    return { token: p.token!, folder: p.folder!, access: p.access, workspaceKey };
  } catch { return undefined; }
}

function savePairing(options?: Options) {
  try {
    if (!options) {
      localStorage.removeItem(PAIRING);
      sessionStorage.removeItem(PAIRING + ".key");
      return;
    }
    const { token, folder, access, workspaceKey } = options;
    localStorage.setItem(PAIRING, JSON.stringify({ token, folder, access }));
    if (workspaceKey) sessionStorage.setItem(PAIRING + ".key", workspaceKey);
    else sessionStorage.removeItem(PAIRING + ".key");
  } catch { /* Storage blocked: the pairing lasts for this drawing only. */ }
}

interface Props {
  editor: Editor;
  fileName: string;
  open: boolean;
  show(open: boolean): void;
  busy: boolean;
  notice(text: string): void;
}

export function ClaudeCode({ editor, fileName, open, show, busy, notice }: Props) {
  const [config, setConfig] = useState<{ enabled: boolean; workspace: boolean }>();
  const [options, setOptions] = useState<Options | undefined>(loadPairing);
  const [access, setAccess] = useState<Access>("review");
  const [status, setStatus] = useState("Connecting");
  const [key, setKey] = useState("");
  const [saved, setSaved] = useState("");
  const [reveal, setReveal] = useState(false);
  const [question, ask] = useState<Question | null>(null);
  const [copied, setCopied] = useState(false);
  const channel = useRef<ReturnType<typeof connect> | null>(null);
  const revision = useMemo(() => secret(16), [editor.diagram, editor.page, fileName, options]);
  const view = { editor, diagram: editor.diagram, page: editor.page, selection: editor.selection, revision, fileName, busy };
  const latest = useRef(view);
  useLayoutEffect(() => { latest.current = view; });

  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    void fetch("./api/mcp", { cache: "no-store", signal: request.signal })
      .then((r) => r.json()).then(setConfig)
      .catch(() => { if (!request.signal.aborted) setConfig({ enabled: false, workspace: false }); });
    return () => request.abort();
  }, [open]);

  useLayoutEffect(() => {
    if (!options) return;
    const client = connect(options, {
      current: () => latest.current, status: setStatus, saved: setSaved, question: ask, notice,
    });
    channel.current = client;
    return () => { channel.current = null; client.stop(); };
  }, [options, notice]);
  useEffect(() => { channel.current?.changed(); }, [editor.diagram, options]);

  function close() { show(false); setReveal(false); setCopied(false); setKey(""); }
  const endpoint = new URL("./mcp", location.href).href;
  const command = options ? `claude mcp add --transport http openvisio-${options.folder.slice(0, 6)} '${endpoint.replaceAll("'", "%27")}' --header 'Authorization: Bearer ${options.token}'` : "";
  const insecure = location.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  const mode = { read: "Read only", review: "Review every edit", auto: "Auto-apply routine edits" };

  return <>
    {options && <button className="btn line mcp-status" onClick={() => show(true)} title={status + " · " + mode[options.access]}>
      {status === "Connected" ? "● Claude Code" : "Claude · " + status}
    </button>}
    {open && <Dialog close={close}>
      <p className="mcp-file">{fileName}</p>
      {!config ? <p>Checking server…</p> : !config.enabled ? <>
        <p>To connect a drawing, start the OpenVisio server with MCP enabled.</p>
        <code>openvisio --enable-mcp</code>
      </> : <>
        {insecure && <p className="mcp-warning">This connection is unencrypted. Use HTTPS or a localhost tunnel for private drawings and credentials.</p>}
        {!options ? <>
          <p>Allow Claude Code to inspect this drawing’s active page, selection and rendered image. Keep this tab open for live edits.</p>
          <label>Access
            <select className="f" value={access} onChange={(e) => setAccess(e.target.value as Access)}>
              {Object.entries(mode).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          {access === "auto" && <p>Deletions and edits with warnings still require approval.</p>}
          {config.workspace && access !== "read" && <>
            <label>Workspace key (optional)
              <input className="f" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
            </label>
            <p>Enter the server workspace key to automatically save versioned copies of the entire drawing, including notes. Leave blank to use browser downloads.</p>
          </>}
          <div className="mcp-actions"><button className="btn ai" onClick={() => {
            setStatus("Connecting"); setSaved("");
            const next = { token: secret(), folder: secret(16), access, workspaceKey: access === "read" ? "" : key.trim() };
            savePairing(next);
            setOptions(next);
            setKey("");
          }}>Connect this drawing</button></div>
        </> : <>
          <p><b>{status}</b> · {mode[options.access]}</p>
          <p>Run the pairing command in your project terminal, then start Claude Code and check <code>/mcp</code>. The pairing carries over to other drawings you open in this browser, so you run the command once. Anyone with the command has this access until you disconnect.</p>
          {reveal && <textarea className="f" aria-label="Pairing command" readOnly value={command} onFocus={(e) => e.target.select()} />}
          <div className="mcp-actions">
            <button className="btn ai" disabled={status !== "Connected"} onClick={async () => {
              try { await navigator.clipboard.writeText(command); setCopied(true); }
              catch { setReveal(true); }
            }}>{copied ? "Copied" : "Copy command"}</button>
            <button className="btn line" onClick={() => setReveal(!reveal)}>{reveal ? "Hide" : "Show command"}</button>
          </div>
          <p>To remove the entry after disconnecting, run <code>claude mcp remove openvisio-{options.folder.slice(0, 6)}</code>.</p>
          {options.workspaceKey && <p className="mcp-file">Workspace · {saved || "Saving…"}</p>}
          <div className="mcp-actions">
            <button className="btn line" onClick={() => { savePairing(undefined); setOptions(undefined); close(); }}>Disconnect</button>
            <button className="btn ai" onClick={close}>Done</button>
          </div>
        </>}
      </>}
    </Dialog>}
    {question?.preview && <AiCompare title="Claude Code · Review changes" full={question.preview}
      onClose={() => question.resolve(false)} onApply={(chosen) => question.resolve(chosen ?? true)} />}
    {question?.action && <Dialog close={() => question.resolve(false)}>
      <p>{question.action}</p>
      <div className="mcp-actions">
        <button className="btn line" onClick={() => question.resolve(false)}>Decline</button>
        <button className="btn ai" onClick={() => question.resolve(true)}>Allow</button>
      </div>
    </Dialog>}
  </>;
}
