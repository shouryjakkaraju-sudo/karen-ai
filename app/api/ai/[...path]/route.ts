import type { NextRequest } from "next/server";

/**
 * Server-side proxy to the local OpenAI-compatible model server.
 *
 * Browsers cannot call http://localhost:11434/v1 directly unless that server sends
 * CORS headers, and most do not by default. Everything goes through this route.
 *
 * Upstream: AI_BASE_URL (default http://127.0.0.1:11434/v1). The Settings page can
 * override it per request with the x-karen-ai-base header, but only for loopback
 * hosts, so this cannot be used to reach arbitrary machines.
 *
 * Ollama special case: its OpenAI endpoint ignores think:false, so a thinking model
 * spends minutes on hidden reasoning before answering. When the upstream is Ollama
 * we call its native /api/chat instead and pass think:false, which is much faster.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ENV_BASE = (process.env.AI_BASE_URL || "http://127.0.0.1:11434/v1").replace(/\/+$/, "");
const API_KEY = process.env.AI_API_KEY?.trim() || "";
const THINKING = process.env.AI_THINKING === "1";
const LOOPBACK = new Set(["localhost", "127.0.0.1", "0.0.0.0", "::1", "[::1]"]);

interface ImagePart {
  type?: string;
  text?: string;
  image_url?: { url?: string };
}

interface ChatMessage {
  role?: string;
  content?: string | ImagePart[];
  images?: string[];
}

interface ChatBody {
  model?: string;
  messages?: ChatMessage[];
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  stream?: boolean;
  stop?: string | string[];
}

function upstreamBase(request: NextRequest): string {
  const override = request.headers.get("x-karen-ai-base")?.trim();
  if (override) {
    try {
      const u = new URL(override);
      if ((u.protocol === "http:" || u.protocol === "https:") && LOOPBACK.has(u.hostname)) {
        return override.replace(/\/+$/, "");
      }
    } catch {
      /* fall through to the configured base */
    }
  }
  return ENV_BASE;
}

/** Ollama answers /api/version; other OpenAI-compatible servers do not. */
const ollamaProbe = new Map<string, { at: number; ok: boolean }>();
async function isOllama(base: string): Promise<boolean> {
  const hit = ollamaProbe.get(base);
  if (hit && Date.now() - hit.at < 60_000) return hit.ok;
  let ok = false;
  try {
    const res = await fetch(`${base}/api/version`, { cache: "no-store", signal: AbortSignal.timeout(2500) });
    ok = res.ok;
  } catch {
    ok = false;
  }
  ollamaProbe.set(base, { at: Date.now(), ok });
  return ok;
}

/** OpenAI content parts become Ollama's text + base64 images. */
function toOllamaMessages(messages: ChatMessage[]): Array<Record<string, unknown>> {
  return messages.slice(-20).map((message) => {
    let text = "";
    const images: string[] = [];
    if (typeof message.content === "string") {
      text = message.content;
    } else if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (typeof part?.text === "string") text += part.text;
        if (part?.type === "image_url" && typeof part.image_url?.url === "string") {
          const url = part.image_url.url;
          const comma = url.indexOf(",");
          if (url.startsWith("data:") && comma > 0) images.push(url.slice(comma + 1));
        }
      }
    }
    if (Array.isArray(message.images)) images.push(...message.images);
    const role = message.role === "assistant" || message.role === "system" ? message.role : "user";
    const out: Record<string, unknown> = { role, content: text };
    if (images.length > 0) out.images = images;
    return out;
  });
}

function nativeOptions(body: ChatBody): Record<string, unknown> {
  const options: Record<string, unknown> = {};
  if (typeof body.temperature === "number") options.temperature = body.temperature;
  if (typeof body.top_p === "number") options.top_p = body.top_p;
  if (typeof body.max_tokens === "number") options.num_predict = body.max_tokens;
  if (body.stop) options.stop = body.stop;
  return options;
}

async function forward(request: NextRequest, path: string[]): Promise<Response> {
  const base = upstreamBase(request);
  let url = `${base}/${path.map(encodeURIComponent).join("/")}${request.nextUrl.search}`;

  const headers = new Headers({ accept: "application/json" });
  const type = request.headers.get("content-type");
  if (type) headers.set("content-type", type);
  if (API_KEY) headers.set("authorization", `Bearer ${API_KEY}`);

  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  let body: ArrayBuffer | undefined;
  if (hasBody) {
    try {
      body = await request.arrayBuffer();
    } catch {
      body = undefined;
    }
  }

  // Thinking models burn minutes on hidden reasoning, and Ollama's OpenAI
  // endpoint ignores think:false. Translate chat requests to its native API.
  // Native routes live at the server root, not under /v1.
  const root = base.replace(/\/v1$/, "");
  let payload: BodyInit | undefined = body;
  let native: ChatBody | null = null;
  const isChat = request.method === "POST" && path.length === 2 && path[0] === "chat" && path[1] === "completions";
  if (isChat && body && (await isOllama(root))) {
    try {
      const parsed = JSON.parse(new TextDecoder().decode(body)) as ChatBody;
      if (parsed && parsed.stream !== true && Array.isArray(parsed.messages)) {
        native = parsed;
        url = `${root}/api/chat`;
        payload = new TextEncoder().encode(
          JSON.stringify({
            model: parsed.model,
            messages: toOllamaMessages(parsed.messages),
            stream: false,
            think: THINKING,
            options: nativeOptions(parsed),
          }),
        );
      }
    } catch {
      /* not JSON: pass through unchanged */
    }
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error("The AI server took too long.")), 280_000);
  const cancel = () => controller.abort(new Error("The browser closed the request."));
  request.signal.addEventListener("abort", cancel, { once: true });

  let upstream: Response;
  try {
    upstream = await fetch(url, {
      method: request.method,
      headers,
      body: payload,
      cache: "no-store",
      signal: controller.signal,
    });
  } catch (e) {
    const cause = e instanceof Error ? e.message : String(e);
    return Response.json(
      {
        error: {
          message:
            `Could not reach the AI server at ${base} (${cause}). ` +
            "Start Ollama on port 11434, or set AI_BASE_URL to the right address.",
          type: "upstream_unreachable",
        },
      },
      { status: 502 },
    );
  } finally {
    clearTimeout(timeout);
    request.signal.removeEventListener("abort", cancel);
  }

  if (native) {
    if (!upstream.ok) {
      const text = (await upstream.text()).slice(0, 300);
      return Response.json(
        { error: { message: text || `The AI server answered with status ${upstream.status}.` } },
        { status: upstream.status },
      );
    }
    const data = (await upstream.json().catch(() => null)) as {
      model?: string;
      message?: { content?: string };
      done?: boolean;
      done_reason?: string;
      prompt_eval_count?: number;
      eval_count?: number;
    } | null;
    if (data) {
      const content = typeof data.message?.content === "string" ? data.message.content : "";
      const promptTokens = data.prompt_eval_count ?? 0;
      const completionTokens = data.eval_count ?? 0;
      return Response.json(
        {
          id: `ollama-${Date.now()}`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: data.model || native.model || "",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content },
              finish_reason: data.done_reason || (data.done ? "stop" : "length"),
            },
          ],
          usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
        },
        { headers: { "cache-control": "no-store" } },
      );
    }
  }

  const out = new Headers({ "cache-control": "no-store" });
  const contentType = upstream.headers.get("content-type");
  if (contentType) out.set("content-type", contentType);
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

type Context = { params: Promise<{ path: string[] }> };

export async function GET(request: NextRequest, { params }: Context) {
  return forward(request, (await params).path);
}

export async function POST(request: NextRequest, { params }: Context) {
  return forward(request, (await params).path);
}

export async function PUT(request: NextRequest, { params }: Context) {
  return forward(request, (await params).path);
}

export async function DELETE(request: NextRequest, { params }: Context) {
  return forward(request, (await params).path);
}
