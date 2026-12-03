/**
 * http(s)-only link guard for untrusted URLs that reach the DOM.
 *
 * A ledger `sourceUrl` or a founder-pasted link is data, never a trusted href:
 * `javascript:` and `data:` must not become a link. Returns the parsed URL so
 * the caller renders `url.href` — the exact string that was validated, with no
 * parser gap between the check and the attribute.
 *
 * Dependency-free pure module: no React, no DB, no env.
 */
export function parseSafeHttpUrl(value: unknown): URL | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    // A public citation never carries credentials (same rule as ledger sourceUrl).
    if (url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}
