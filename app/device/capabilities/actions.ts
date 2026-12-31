"use server";

import { redirect } from "next/navigation";

import { agentAuthApi, agentAuthEnabled } from "@/lib/auth/agent-auth";
import { getAuth } from "@/lib/auth/server";

import { approvalPath, requestHeaders } from "./shared";

const field = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
};

/** The plugin's error code, safe to put in a URL; the page maps it to words. */
const errorCode = (error: unknown) =>
  (error as { body?: { error?: string } } | null)?.body?.error ?? "failed";

/**
 * Approve or cancel. Every field is client-controlled, so the endpoint checks the
 * session, the code and the owner again; vinext checks the request origin for
 * server actions, which is the CSRF defence.
 */
export async function decideAgent(formData: FormData) {
  if (!agentAuthEnabled()) redirect("/");

  const agentId = field(formData, "agent_id");
  const linkCode = field(formData, "link_code");
  const approving = field(formData, "decision") === "approve";
  const headers = await requestHeaders();
  const auth = getAuth();
  if (!(await auth.api.getSession({ headers }))) {
    redirect(`/sign-in?next=${encodeURIComponent(approvalPath(agentId, linkCode))}`);
  }

  let result: string;
  try {
    const response = await agentAuthApi(auth).approveCapability({
      headers,
      body: {
        agent_id: agentId,
        // Approving needs the code the human typed; cancelling uses the link's.
        user_code: approving ? field(formData, "user_code") : linkCode,
        action: approving ? "approve" : "deny",
        // Only what was on screen: anything requested since is refused.
        ...(approving && { capabilities: formData.getAll("capability").map(String) }),
      },
    });
    result = response.status === "approved" || response.status === "denied" ? response.status : (response.error ?? "failed");
  } catch (error) {
    result = errorCode(error);
  }

  const done = result === "approved" || result === "denied";
  redirect(done ? approvalPath("", "", result) : approvalPath(agentId, linkCode, result));
}

export async function revokeAgent(formData: FormData) {
  if (!agentAuthEnabled()) redirect("/");

  let result = "revoked";
  try {
    // The endpoint only lets a user revoke their own agents.
    await agentAuthApi(getAuth()).revokeAgent({
      headers: await requestHeaders(),
      body: { agent_id: field(formData, "agent_id") },
    });
  } catch (error) {
    result = errorCode(error);
  }
  redirect(approvalPath("", "", result));
}
