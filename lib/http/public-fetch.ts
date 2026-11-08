/**
 * Workers-safe port of the OpenNext `lib/http/public-fetch.ts` SSRF guard.
 * `node:net`'s `isIP` is replaced with a local check so the module never
 * depends on Node-only APIs beyond what `nodejs_compat` provides.
 * Provider payloads remain untrusted data; redirects are never followed.
 */

function isIpAddress(host: string): boolean {
  if (host.includes(":")) return true; // IPv6 (brackets already stripped)
  const parts = host.split(".");
  return parts.length === 4 && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

export function isPublicHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password &&
      (!url.port || ["80", "443"].includes(url.port)) && host.includes(".") && !isIpAddress(host) &&
      !/\.(localhost|local|internal)$/.test(host);
  } catch { return false; }
}

export async function fetchPublicText(
  url: string, init: RequestInit = {}, maxBytes = 64_000,
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response> = fetch,
  timeoutMs = 4_000,
): Promise<{ response: Response; text: string }> {
  if (!isPublicHttpUrl(url)) throw new Error("A public HTTP(S) URL is required.");
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  signal.throwIfAborted();
  const response = await fetchImpl(url, { ...init, redirect: "manual", signal });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return { response, text: "" };
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new Error("Response exceeds size limit.");
      text += decoder.decode(value, { stream: true });
    }
    return { response, text: text + decoder.decode() };
  } finally { await reader.cancel(); }
}
