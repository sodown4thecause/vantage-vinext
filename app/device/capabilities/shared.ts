const MESSAGES: Record<string, string> = {
  approved: "Agent connected.",
  denied: "Request cancelled. The agent has no access.",
  revoked: "Agent removed. It can no longer use your workspace.",
  invalid_user_code: "That code does not match. Check the code your agent is showing.",
  fresh_session_required: "Sign in again, then approve.",
  approval_expired: "This request expired. Ask your agent to request approval again.",
  agent_limit_reached: "You have too many connected agents. Remove one first.",
  capability_request_owner_mismatch: "This device belongs to another account.",
  failed: "That did not work. Try again.",
};

const known = (result: string) => Object.hasOwn(MESSAGES, result);
/** Words for a result in the link; anything we did not put there says nothing. */
export const messageFor = (result: string) => (known(result) ? MESSAGES[result] : "");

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
  if (result) query.set("result", known(result) ? result : "failed");
  const search = query.toString();
  return search ? `/device/capabilities?${search}` : "/device/capabilities";
}
