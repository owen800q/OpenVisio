import { useState } from "react";
import { AiError, PRESETS, chat, listModels, type AiSettings, type ServerAi } from "./ai.js";

export interface AiSettingsDialogProps {
  settings: AiSettings;
  server: ServerAi;
  onSave(settings: AiSettings): void;
  onClose(): void;
}

export function AiSettingsDialog({ settings, server, onSave, onClose }: AiSettingsDialogProps) {
  const [draft, setDraft] = useState<AiSettings>(settings);
  const [showKey, setShowKey] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [test, setTest] = useState<{ state: "idle" | "running" | "ok" | "failed"; text: string }>({ state: "idle", text: "" });
  const set = (patch: Partial<AiSettings>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setTest({ state: "idle", text: "" });
  };
  const preset = PRESETS.find((p) => p.name === draft.preset);
  const relay = draft.useRelay && server.relay;
  const effective: AiSettings = { ...draft, useRelay: relay };
  const canTry = effective.model.trim() !== "" && (relay || /^https?:\/\/\S+$/i.test(draft.baseUrl.trim()));

  const runTest = async () => {
    setTest({ state: "running", text: "Testing…" });
    const started = performance.now();
    try {
      await chat(effective, [{ role: "user", content: "Reply with the single word OK." }], undefined, 16);
      setTest({ state: "ok", text: `✓ Works · ${effective.model} · ${Math.round(performance.now() - started)} ms` });
    } catch (e) {
      setTest({ state: "failed", text: e instanceof AiError ? e.message : "The test failed." });
    }
  };

  const loadModels = async () => {
    try {
      const list = await listModels(effective);
      setModels(list);
      setTest({ state: list.length ? "ok" : "failed", text: list.length ? `${list.length} models found. Pick one in the Model box.` : "The endpoint lists no models. Type the model name." });
    } catch (e) {
      setTest({ state: "failed", text: e instanceof AiError ? e.message : "The models could not be listed." });
    }
  };

  return (
    <div className="dim" onMouseDown={onClose}>
      <div className="dialog wide" role="dialog" aria-label="AI agent settings" onMouseDown={(e) => e.stopPropagation()}>
        <h3>AI agent settings</h3>
        <div className="form">
          {server.relay && (
            <label className="chk">
              <input type="checkbox" checked={draft.useRelay} onChange={(e) => set({ useRelay: e.target.checked, model: draft.model || (e.target.checked ? (server.model ?? "") : "") })} />
              Use this OpenVisio server's AI relay{server.hasKey ? " (no key needed)" : ""}
            </label>
          )}
          {!relay && (
            <>
              <label>Provider · any OpenAI-compatible /chat/completions endpoint</label>
              <div className="pchips">
                {PRESETS.map((p) => (
                  <button type="button" key={p.name} className={p.name === draft.preset ? "on" : undefined} onClick={() => set({ preset: p.name, baseUrl: p.baseUrl || draft.baseUrl })}>
                    {p.name}
                  </button>
                ))}
              </div>
              <label htmlFor="ai-url">Base URL</label>
              <input id="ai-url" className="f" value={draft.baseUrl} placeholder="https://your-endpoint/v1" spellCheck={false} onChange={(e) => set({ baseUrl: e.target.value, preset: "Custom" })} />
            </>
          )}
          {!(relay && server.hasKey) && (
            <>
              <label htmlFor="ai-key">API key{preset?.local ? " (usually not needed for a local server)" : ""}</label>
              <div className="pair">
                <input id="ai-key" className="f" type={showKey ? "text" : "password"} value={draft.apiKey} autoComplete="off" spellCheck={false} onChange={(e) => set({ apiKey: e.target.value })} />
                <button type="button" className="btn line" onClick={() => setShowKey((s) => !s)}>
                  {showKey ? "Hide" : "Show"}
                </button>
              </div>
            </>
          )}
          <label htmlFor="ai-model">Model</label>
          <div className="pair">
            <input id="ai-model" className="f" list="ai-models" value={draft.model} placeholder={preset ? `e.g. ${preset.example}` : "model name"} spellCheck={false} onChange={(e) => set({ model: e.target.value })} />
            {!relay && (
              <button type="button" className="btn line" disabled={!/^https?:\/\/\S+$/i.test(draft.baseUrl.trim())} onClick={() => void loadModels()}>
                List models
              </button>
            )}
            <datalist id="ai-models">
              {models.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </div>
          <div className="two">
            <div>
              <label htmlFor="ai-temp">Temperature</label>
              <input id="ai-temp" className="f" type="number" min={0} max={2} step={0.1} value={draft.temperature} onChange={(e) => set({ temperature: Math.min(2, Math.max(0, Number(e.target.value) || 0)) })} />
            </div>
            <div>
              <label htmlFor="ai-max">Max output tokens (0 = endpoint default)</label>
              <input id="ai-max" className="f" type="number" min={0} step={256} value={draft.maxTokens} onChange={(e) => set({ maxTokens: Math.max(0, Math.round(Number(e.target.value) || 0)) })} />
            </div>
          </div>
          <label className="chk">
            <input type="checkbox" checked={draft.askFirst} onChange={(e) => set({ askFirst: e.target.checked })} />
            Ask before applying changes
          </label>
          <label className="chk">
            <input type="checkbox" checked={draft.jsonMode} onChange={(e) => set({ jsonMode: e.target.checked })} />
            Ask the endpoint for JSON output (used only where the endpoint supports it)
          </label>
          <label className="chk">
            <input type="checkbox" checked={draft.diagramTools} onChange={(e) => set({ diagramTools: e.target.checked })} />
            Let the agent inspect connections and simulate drafts (up to three extra rounds)
          </label>
          <label className="chk">
            <input type="checkbox" checked={draft.previewPictures} disabled={!draft.diagramTools} onChange={(e) => set({ previewPictures: e.target.checked })} />
            Allow the agent to request pictures of the current page and a simulated draft (vision models only)
          </label>
          <label className="chk">
            <input type="checkbox" checked={draft.autoRepair} onChange={(e) => set({ autoRepair: e.target.checked })} />
            Ask the agent to repair invalid edits and layout problems before applying (up to two extra requests)
          </label>
          <label className="chk">
            <input type="checkbox" checked={draft.selfCheck} onChange={(e) => set({ selfCheck: e.target.checked })} />
            Check the result after changes are applied, and suggest fixes (one more request each time)
          </label>
          <label className="chk">
            <input type="checkbox" checked={draft.checkWithPicture} disabled={!draft.selfCheck} onChange={(e) => set({ checkWithPicture: e.target.checked })} />
            Show the model a picture of the page when it checks (for models that can see images)
          </label>
          <div className="testline">
            <button type="button" className="btn line" disabled={!canTry || test.state === "running"} onClick={() => void runTest()}>
              ⚡ Test connection
            </button>
            <span className={test.state === "ok" ? "okline" : test.state === "failed" ? "badline" : "muted"}>{test.text}</span>
          </div>
          <div className="info">
            {relay
              ? "Requests go from your browser to this OpenVisio server, which passes them to the endpoint its administrator chose."
              : server.forward
                ? "The key is kept on this computer only. Requests go from the OpenVisio app straight to the endpoint."
                : "The key is kept in this browser only. Requests go from your browser straight to the endpoint, so it must accept calls from a browser (CORS). Local servers such as Ollama and LM Studio usually do. For others, whoever runs OpenVisio can turn on the server relay."}{" "}
            The page's shapes, text and connectors are sent with each request. Internal notes are never sent.
          </div>
        </div>
        <div className="dfoot">
          <button type="button" className="btn line" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              onSave({ ...draft, useRelay: relay, baseUrl: draft.baseUrl.trim(), model: draft.model.trim(), apiKey: draft.apiKey.trim() });
              onClose();
            }}
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
