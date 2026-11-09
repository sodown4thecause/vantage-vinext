/**
 * Post-sign-in target allowlist. Only same-origin paths survive: `//host` is
 * protocol-relative, and browsers treat `/\host` as `//host`, so a backslash
 * anywhere in the value disqualifies it.
 */
export function safeNext(value: string | undefined): string {
  if (!value) return "/workspace";
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) {
    return "/workspace";
  }
  return value;
}
