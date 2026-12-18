import type { AdapterEnv } from "@/lib/env";
import { fetchPublicText, isPublicHttpUrl } from "@/lib/http/public-fetch";

/**
 * Minimal Streamable HTTP MCP client for the Crawl4AI server (`md` and
 * `crawl` tools). Each call opens a session with `initialize`, sends the
 * `notifications/initialized` notification, then invokes the tool. Auth tokens
 * and raw provider payloads never appear in thrown errors.
 */
const PROTOCOL_VERSION = "2025-06-18";
const CLIENT_INFO = { name: "vantage", version: "0.1.0" };
const MAX_RESPONSE_BYTES = 4_000_000;
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_CRAWL_URLS = 10;

export type Crawl4aiFetch = (input: string, init?: RequestInit) => Promise<Response>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const cleanString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

export type Crawl4aiFilter = "fit" | "raw" | "bm25" | "llm";
const FILTERS: readonly Crawl4aiFilter[] = ["fit", "raw", "bm25", "llm"];

export type Crawl4aiClientOptions = {
  f?: Crawl4aiFilter;
  q?: string;
  c?: string;
  provider?: string;
  temperature?: number;
  mcpUrl?: string;
  authToken?: string;
  env?: AdapterEnv;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: Crawl4aiFetch;
};

export type Crawl4aiMarkdownResult = {
  url: string;
  markdown: string;
  filter?: string;
  query?: string;
  cache?: boolean;
  success: boolean;
};

type Connection = {
  url: string;
  token: string;
  timeoutMs: number;
  fetchImpl: Crawl4aiFetch;
  signal?: AbortSignal;
};

type Session = { conn: Connection; sessionId: string };

export function hasCrawl4aiConfig(env: AdapterEnv = process.env): boolean {
  return Boolean(cleanString(env.CRAWL4AI_MCP_URL) && cleanString(env.CRAWL4AI_AUTH_TOKEN));
}

function validateFilter(f: Crawl4aiFilter | undefined): void {
  if (f !== undefined && !FILTERS.includes(f)) throw new Error("Unsupported Crawl4AI filter");
}

function parseRpcPayload(text: string, contentType: string | null, expectedId: number): Record<string, unknown> | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const events: string[] = [];
  if ((contentType ?? "").toLowerCase().includes("text/event-stream") || /^data:/m.test(trimmed)) {
    for (const block of trimmed.split(/\r?\n\r?\n/)) {
      const dataLines = block.split(/\r?\n/).filter(line => line.startsWith("data:"));
      if (dataLines.length) events.push(dataLines.map(line => line.slice(5).trimStart()).join("\n"));
    }
  } else {
    events.push(trimmed);
  }
  let fallback: Record<string, unknown> | undefined;
  for (const event of events) {
    let parsed: unknown;
    try { parsed = JSON.parse(event); } catch { continue; }
    if (!isRecord(parsed)) continue;
    if (parsed.id === expectedId) return parsed;
    if (parsed.jsonrpc === "2.0" && (parsed.result !== undefined || isRecord(parsed.error))) fallback = parsed;
  }
  return fallback;
}

async function rpcRequest(
  conn: Connection,
  sessionId: string | null,
  body: Record<string, unknown>,
  expectedId: number | null,
): Promise<{ response: Response; payload?: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "X-Exedev-Authorization": `Bearer ${conn.token}`,
  };
  if (sessionId) {
    headers["mcp-session-id"] = sessionId;
    headers["MCP-Protocol-Version"] = PROTOCOL_VERSION;
  }
  const { response, text } = await fetchPublicText(conn.url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    ...(conn.signal ? { signal: conn.signal } : {}),
    cache: "no-store",
  }, MAX_RESPONSE_BYTES, conn.fetchImpl, conn.timeoutMs);
  if (!response.ok) throw new Error(`Crawl4AI MCP request failed (${response.status})`);
  if (expectedId === null) return { response };
  const payload = parseRpcPayload(text, response.headers.get("content-type"), expectedId);
  if (!payload) throw new Error("Invalid Crawl4AI MCP response");
  if (payload.error !== undefined && payload.error !== null) throw new Error("Crawl4AI MCP request rejected");
  return { response, payload };
}

async function openSession(opts: Crawl4aiClientOptions): Promise<Session> {
  opts.signal?.throwIfAborted();
  const env = opts.env ?? process.env;
  const url = cleanString(opts.mcpUrl) ?? cleanString(env.CRAWL4AI_MCP_URL);
  if (!url) throw new Error("CRAWL4AI_MCP_URL is not configured");
  if (!isPublicHttpUrl(url)) throw new Error("CRAWL4AI_MCP_URL must be a public HTTP(S) URL");
  const token = cleanString(opts.authToken) ?? cleanString(env.CRAWL4AI_AUTH_TOKEN);
  if (!token) throw new Error("CRAWL4AI_AUTH_TOKEN is not configured");
  const conn: Connection = {
    url,
    token,
    timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    fetchImpl: opts.fetchImpl ?? fetch,
    ...(opts.signal ? { signal: opts.signal } : {}),
  };
  const init = await rpcRequest(conn, null, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    },
  }, 1);
  const sessionId = cleanString(init.response.headers.get("mcp-session-id"));
  if (!sessionId) throw new Error("Crawl4AI MCP session was not established");
  await rpcRequest(conn, sessionId, { jsonrpc: "2.0", method: "notifications/initialized" }, null);
  return { conn, sessionId };
}

async function callTool(session: Session, name: string, args: Record<string, unknown>): Promise<string> {
  const { payload } = await rpcRequest(session.conn, session.sessionId, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name, arguments: args },
  }, 2);
  const result = payload?.result;
  if (!isRecord(result)) throw new Error("Invalid Crawl4AI MCP response");
  if (result.isError === true) throw new Error("Crawl4AI tool call failed");
  if (!Array.isArray(result.content) || !isRecord(result.content[0])) {
    throw new Error("Invalid Crawl4AI MCP response");
  }
  const text = result.content[0].text;
  if (typeof text !== "string") throw new Error("Invalid Crawl4AI MCP response");
  return text;
}

function parseMarkdownResult(text: string, inputUrl: string): Crawl4aiMarkdownResult {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new Error("Invalid Crawl4AI response"); }
  if (!isRecord(parsed) || typeof parsed.success !== "boolean" || typeof parsed.markdown !== "string") {
    throw new Error("Invalid Crawl4AI response");
  }
  const url = cleanString(parsed.url) ?? inputUrl;
  const filter = cleanString(parsed.filter);
  const query = cleanString(parsed.query);
  return {
    url,
    markdown: parsed.markdown,
    success: parsed.success,
    ...(filter ? { filter } : {}),
    ...(query ? { query } : {}),
    ...(typeof parsed.cache === "boolean" ? { cache: parsed.cache } : {}),
  };
}

function mdArguments(url: string, opts: Crawl4aiClientOptions): Record<string, unknown> {
  const args: Record<string, unknown> = { url };
  if (opts.f) args.f = opts.f;
  const q = cleanString(opts.q);
  if (q) args.q = q;
  const c = cleanString(opts.c);
  if (c) args.c = c;
  const provider = cleanString(opts.provider);
  if (provider) args.provider = provider;
  if (typeof opts.temperature === "number" && Number.isFinite(opts.temperature)) args.temperature = opts.temperature;
  return args;
}

export async function crawl4aiMarkdown(
  url: string,
  opts: Crawl4aiClientOptions = {},
): Promise<Crawl4aiMarkdownResult> {
  opts.signal?.throwIfAborted();
  if (!isPublicHttpUrl(url)) throw new Error("A public HTTP(S) URL is required.");
  validateFilter(opts.f);
  const args = mdArguments(url, opts);
  const session = await openSession(opts);
  const text = await callTool(session, "md", args);
  return parseMarkdownResult(text, url);
}

function parseCrawlPages(text: string, inputUrls: string[]): Crawl4aiMarkdownResult[] {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new Error("Invalid Crawl4AI response"); }
  const rows = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.results)
      ? parsed.results
      : isRecord(parsed) && typeof parsed.markdown === "string"
        ? [parsed]
        : undefined;
  if (!rows) throw new Error("Invalid Crawl4AI response");
  return rows.map((row, index) => {
    if (!isRecord(row) || typeof row.markdown !== "string") throw new Error("Invalid Crawl4AI response");
    const url = cleanString(row.url) ?? inputUrls[index] ?? "";
    return {
      url,
      markdown: row.markdown,
      success: typeof row.success === "boolean" ? row.success : true,
      ...(cleanString(row.filter) ? { filter: cleanString(row.filter) } : {}),
      ...(cleanString(row.query) ? { query: cleanString(row.query) } : {}),
      ...(typeof row.cache === "boolean" ? { cache: row.cache } : {}),
    };
  });
}

export type Crawl4aiCrawlOptions = Omit<Crawl4aiClientOptions, "q" | "c" | "provider" | "temperature">;

/** Best-effort batch crawl through the server's `crawl` tool. */
export async function crawl4aiCrawl(
  urls: readonly string[],
  opts: Crawl4aiCrawlOptions = {},
): Promise<Crawl4aiMarkdownResult[]> {
  opts.signal?.throwIfAborted();
  validateFilter(opts.f);
  const capped = [...new Set(urls.map(url => url.trim()).filter(url => isPublicHttpUrl(url)))].slice(0, MAX_CRAWL_URLS);
  if (!capped.length) throw new Error("Crawl4AI crawl needs at least one public URL");
  const args: Record<string, unknown> = { urls: capped, ...(opts.f ? { f: opts.f } : {}) };
  const session = await openSession(opts);
  const text = await callTool(session, "crawl", args);
  return parseCrawlPages(text, capped);
}
