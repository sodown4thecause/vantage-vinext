/** Request headers for Better Auth calls from the page and its actions. */
export async function requestHeaders(): Promise<Headers> {
  const { headers } = await import("next/headers");
  return new Headers(await headers());
}

/** The same-origin path back to a request; lib/auth/safe-next.ts accepts it. */
export function approvalPath(agentId: string, code: string, result?: string): string {
  const query = new URLSearchParams();
  if (agentId) query.set("agent_id", agentId);
  if (code) query.set("code", code);
  if (result) query.set("result", result);
  const search = query.toString();
  return search ? `/device/capabilities?${search}` : "/device/capabilities";
}
