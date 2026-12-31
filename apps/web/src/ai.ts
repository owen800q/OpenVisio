/**
 * Talking to an OpenAI-compatible chat endpoint.
 *
 * The settings, including the API key, are kept in this browser's local
 * storage. Requests go from the browser straight to the endpoint, or through
 * the OpenVisio server's relay when the person turns that on. In the desktop
 * app they go through the app, because most endpoints refuse browsers.
 */

export interface AiSettings {
  preset: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  /** 0 leaves the limit to the endpoint. */
  maxTokens: number;
  /** Show proposed changes and wait for Apply. */
  askFirst: boolean;
  /** Send requests through the OpenVisio server instead of straight to the endpoint. */
  useRelay: boolean;
  /** After changes are applied, have the agent review the result and suggest fixes. */
  selfCheck: boolean;
  /** Show the model a picture of the page when it checks its changes (needs a model that sees images). */
  checkWithPicture: boolean;
  /** Ask for JSON output (response_format json_object), on endpoints that accept it. */
  jsonMode: boolean;
  /** Try up to two corrections for invalid operations or newly introduced layout problems. */
  autoRepair: boolean;
  diagramTools: boolean;
  previewPictures: boolean;
}

export interface Preset {
  name: string;
  baseUrl: string;
  /** Example model name, shown as a hint only. */
  example: string;
  local?: boolean;
}

export const PRESETS: Preset[] = [
  { name: "OpenAI", baseUrl: "https://api.openai.com/v1", example: "gpt-4o-mini" },
  { name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", example: "deepseek-chat" },
  { name: "Moonshot (Kimi)", baseUrl: "https://api.moonshot.cn/v1", example: "moonshot-v1-8k" },
  { name: "Qwen (DashScope)", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", example: "qwen-plus" },
  { name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", example: "openai/gpt-4o-mini" },
  { name: "Ollama (local)", baseUrl: "http://localhost:11434/v1", example: "llama3.1", local: true },
  { name: "LM Studio (local)", baseUrl: "http://localhost:1234/v1", example: "the model you loaded", local: true },
  { name: "Custom", baseUrl: "", example: "model name" },
];

export const DEFAULT_SETTINGS: AiSettings = {
  preset: "Custom",
  baseUrl: "",
  apiKey: "",
  model: "",
  temperature: 0.2,
  maxTokens: 0,
  askFirst: true,
  useRelay: false,
  selfCheck: true,
  checkWithPicture: false,
  jsonMode: true,
  autoRepair: true,
  diagramTools: true,
  previewPictures: false,
};

const STORAGE_KEY = "openvisio.ai";

export function loadSettings(): AiSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<AiSettings> | null;
    return raw && typeof raw === "object" ? { ...DEFAULT_SETTINGS, ...raw } : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: AiSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Private windows may refuse storage; the settings then last until the tab closes.
  }
}

export function isConfigured(settings: AiSettings): boolean {
  return settings.model.trim() !== "" && (settings.useRelay || /^https?:\/\/\S+$/i.test(settings.baseUrl.trim()));
}

/** What this OpenVisio server offers for AI, if the app is served by one. */
export interface ServerAi {
  /** False when the server limits AI to other client addresses; the app then hides AI. */
  allowed: boolean;
  relay: boolean;
  /** The desktop app: it sends requests to whichever endpoint is set up. */
  forward: boolean;
  hasKey: boolean;
  model: string | null;
}

/** Set once the server says it is the desktop app's own. */
let forwards = false;

export async function fetchServerAi(): Promise<ServerAi> {
  // Served without an OpenVisio server (or by an older one): nothing limits AI.
  const none: ServerAi = { allowed: true, relay: false, forward: false, hasKey: false, model: null };
  try {
    const response = await fetch("./api/ai", { headers: { Accept: "application/json" } });
    if (!response.ok || !(response.headers.get("content-type") ?? "").includes("json")) return none;
    const data = (await response.json()) as Partial<ServerAi>;
    forwards = data.forward === true;
    return { allowed: data.allowed !== false, relay: data.relay === true, forward: forwards, hasKey: data.hasKey === true, model: typeof data.model === "string" ? data.model : null };
  } catch {
    return none;
  }
}

export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  /** Plain text, or text and images for models that accept images. */
  content: string | ContentPart[];
}

/** True when an endpoint's error says the model cannot take images. */
function refusesImages(messages: ChatMessage[], status: number, text: string): boolean {
  const hasImages = messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === "image_url"));
  return hasImages && status >= 400 && status < 500 && /image|vision|multimodal|multi-modal|image_url|content.*(array|list|type)/i.test(text);
}

export class AiError extends Error {}

async function request(settings: AiSettings, path: string, init: RequestInit = {}): Promise<Response> {
  if (settings.useRelay) return fetch(`./api/ai${path}`, { ...init, headers: headers(settings) });
  const url = `${settings.baseUrl.trim().replace(/\/+$/, "")}${path}`;
  if (!forwards) return fetch(url, { ...init, headers: headers(settings) });
  // A header takes plain ASCII only; URL writes any other character that way.
  const response = await fetch("./api/ai/forward", { ...init, headers: { ...headers(settings), "X-AI-Endpoint": new URL(url).href } });
  if (!response.headers.has("X-Forward-Failed")) return response;
  const data = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
  throw new AiError(data?.error?.message ?? "The endpoint could not be reached.");
}

function headers(settings: AiSettings): Record<string, string> {
  const result: Record<string, string> = { "Content-Type": "application/json" };
  if (settings.apiKey.trim()) result["Authorization"] = `Bearer ${settings.apiKey.trim()}`;
  return result;
}

async function errorText(response: Response): Promise<string> {
  let detail = "";
  try {
    const text = await response.text();
    try {
      const data = JSON.parse(text) as { error?: { message?: unknown } | string; message?: unknown };
      const message = typeof data.error === "string" ? data.error : (data.error?.message ?? data.message);
      detail = typeof message === "string" ? message : text;
    } catch {
      detail = text;
    }
  } catch {
    // No body.
  }
  return `The endpoint answered ${response.status}${detail ? `: ${detail.replace(/\s+/g, " ").slice(0, 300)}` : "."}`;
}

export interface ChatAnswer {
  text: string;
  /** The endpoint stopped because the answer reached the token limit. */
  truncated: boolean;
}

/**
 * What an endpoint and model turned out to accept. Endpoints differ: some
 * refuse JSON mode, newer models want `max_completion_tokens` or a fixed
 * temperature. What worked is remembered for this session, so later
 * requests do not fail first.
 */
interface Accepts {
  json: boolean;
  tokens: "max_tokens" | "max_completion_tokens";
  temperature: boolean;
}

const accepted = new Map<string, Accepts>();

function acceptKey(settings: AiSettings): string {
  return `${settings.useRelay ? "relay" : settings.baseUrl.trim().replace(/\/+$/, "")}|${settings.model.trim()}`;
}

/** Send a chat and return the assistant's text. */
export async function chat(settings: AiSettings, messages: ChatMessage[], signal?: AbortSignal, maxTokens = settings.maxTokens): Promise<ChatAnswer> {
  const send = (body: Record<string, unknown>) =>
    request(settings, "/chat/completions", { method: "POST", body: JSON.stringify(body), signal: signal ?? null });
  const wantJson = settings.jsonMode !== false;
  const key = acceptKey(settings);
  let accepts: Accepts = accepted.get(key) ?? { json: true, tokens: "max_tokens", temperature: true };
  const build = (a: Accepts): Record<string, unknown> => {
    const body: Record<string, unknown> = { model: settings.model.trim(), messages };
    if (a.temperature) body["temperature"] = settings.temperature;
    if (maxTokens > 0) body[a.tokens] = maxTokens;
    if (wantJson && a.json) body["response_format"] = { type: "json_object" };
    return body;
  };
  let response: Response;
  try {
    response = await send(build(accepts));
    // Adjust to what the endpoint says it does not take, a step at a time.
    for (let attempt = 0; attempt < 4 && (response.status === 400 || response.status === 422); attempt++) {
      const text = await response.clone().text();
      const next = { ...accepts };
      if (wantJson && next.json && /response_format|json_object|json[ _]mode|json_schema|structured output/i.test(text)) next.json = false;
      else if (maxTokens > 0 && next.tokens === "max_tokens" && /max_completion_tokens|max_tokens/i.test(text)) next.tokens = "max_completion_tokens";
      else if (next.temperature && /temperature/i.test(text)) next.temperature = false;
      // A refusal that names nothing: JSON mode is the usual cause, so try once without it.
      else if (wantJson && next.json && attempt === 0) next.json = false;
      else break;
      const retry = await send(build(next));
      if (!retry.ok && retry.status !== 400 && retry.status !== 422) break;
      response = retry;
      accepts = next;
    }
    if (response.ok) accepted.set(key, accepts);
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw new AiError("Stopped.");
    if (e instanceof AiError) throw e;
    throw new AiError(
      settings.useRelay
        ? "The OpenVisio server's relay could not be reached."
        : forwards
          ? "The endpoint could not be reached. Check the address."
          : "The endpoint could not be reached. Check the address. If it is right, the service may not accept calls from a browser (CORS); ask whoever runs OpenVisio to turn on the server relay.",
    );
  }
  if (!response.ok) {
    const detail = await errorText(response.clone());
    if (refusesImages(messages, response.status, await response.text().catch(() => ""))) {
      throw new AiError(`This model does not seem to accept images. Choose a model that can see images in AI settings, or send the message without the image. (${detail})`);
    }
    throw new AiError(detail);
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new AiError("The endpoint's answer is not JSON. Is the base URL an OpenAI-compatible API?");
  }
  const choice = (data as { choices?: { message?: { content?: unknown }; finish_reason?: unknown }[] }).choices?.[0];
  const content = choice?.message?.content;
  const truncated = choice?.finish_reason === "length";
  let text: string | undefined;
  if (typeof content === "string") text = content;
  // Some services answer with a list of parts.
  else if (Array.isArray(content)) {
    text = content.map((part: unknown) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : "")).join("");
  }
  if (text === undefined) throw new AiError("The endpoint's answer has no message in it.");
  if (text.trim() === "" && !truncated && wantJson && accepts.json) {
    // Some endpoints answer JSON mode with nothing at all now and then; ask once more without it.
    return chat({ ...settings, jsonMode: false }, messages, signal, maxTokens);
  }
  return { text, truncated };
}

/** Names of the models the endpoint lists, when it supports listing. */
export async function listModels(settings: AiSettings): Promise<string[]> {
  if (settings.useRelay) return [];
  const response = await request(settings, "/models").catch((e: unknown) => {
    throw e instanceof AiError ? e : new AiError("The endpoint could not be reached.");
  });
  if (!response.ok) throw new AiError(await errorText(response));
  const data = (await response.json().catch(() => ({}))) as { data?: { id?: unknown }[] };
  return (data.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === "string").sort();
}
