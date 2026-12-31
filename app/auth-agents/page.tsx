import { notFound, redirect } from "next/navigation";

import { AGENT_DRAFT_SCOPE, AGENT_READ_SCOPE, AGENT_SEARCH_CONSOLE_SCOPE, agentRegistrationEnabled } from "@/lib/agent/config";
import {
  consentUrl,
  readAuthorizeRequest,
  validateAuthorizeRequest,
} from "@/lib/agent/oauth/flow";
import { drizzleAgentStore } from "@/lib/agent/oauth/store";
import { getSessionUser } from "@/lib/auth/session";
import { requestFromHeaders } from "@/lib/workspace/access";

import { decideAuthorization } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Connect an agent", robots: { index: false } };

const SCOPE_COPY: Record<string, string> = {
  [AGENT_READ_SCOPE]:
    "Read your workspace context, today's ranked conversations and the posts behind them.",
  [AGENT_SEARCH_CONSOLE_SCOPE]:
    "Read your Google Search Console: your properties, and their searches, clicks and positions.",
  [AGENT_DRAFT_SCOPE]: "Draft a reply as text. Nothing is saved, sent or posted.",
};

/**
 * The human consent screen for an agent connection, and the sign-in hop when
 * the visitor is signed out. Signing in returns here with the authorization
 * request intact, so the agent's original link is never lost.
 */
export default async function AuthAgentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!agentRegistrationEnabled()) notFound();

  const params = await searchParams;
  const request = readAuthorizeRequest(params);
  if (!request) {
    return (
      <main className="mx-auto max-w-xl p-8 text-neutral-100">
        <h1 className="text-xl font-semibold text-white">Agent connection</h1>
        <p className="mt-2 text-neutral-400">
          This link is missing required parameters. Ask the agent to start again.
        </p>
      </main>
    );
  }

  const validation = await validateAuthorizeRequest(drizzleAgentStore(), request);
  if (!validation.ok) {
    return (
      <main className="mx-auto max-w-xl p-8 text-neutral-100">
        <h1 className="text-xl font-semibold text-white">Agent connection</h1>
        <p className="mt-2 text-neutral-400">{validation.description}</p>
      </main>
    );
  }

  const sessionRequest = await requestFromHeaders();
  const user = sessionRequest ? await getSessionUser(sessionRequest) : null;
  if (!user) redirect(`/sign-in?next=${encodeURIComponent(consentUrl(params))}`);

  return (
    <main className="mx-auto max-w-xl p-8 text-neutral-100">
      <h1 className="text-xl font-semibold text-white">
        Connect {validation.client.name}?
      </h1>
      <p className="mt-2 text-neutral-400">
        An AI agent is asking for access to your ContextForDev workspace.
      </p>

      <ul className="mt-6 space-y-2 border-t border-white/10 pt-6">
        {validation.scopes.map((scope) => (
          <li key={scope}>
            <strong className="text-white">{scope}</strong> —{" "}
            {SCOPE_COPY[scope] ?? "No description."}
          </li>
        ))}
      </ul>

      <p className="mt-4 text-sm text-neutral-400">
        ContextForDev never posts, replies or messages anyone. This agent can
        read and draft only.
      </p>

      <form action={decideAuthorization} className="mt-6 flex gap-3">
        <input type="hidden" name="response_type" value={request.responseType} />
        <input type="hidden" name="client_id" value={request.clientId} />
        <input type="hidden" name="redirect_uri" value={request.redirectUri} />
        <input type="hidden" name="code_challenge" value={request.codeChallenge} />
        <input type="hidden" name="code_challenge_method" value={request.codeChallengeMethod} />
        <input type="hidden" name="state" value={request.state ?? ""} />
        <input type="hidden" name="scope" value={request.scope ?? ""} />
        <button
          type="submit"
          name="decision"
          value="approve"
          className="rounded-lg bg-orange-400 px-4 py-2 text-sm font-semibold text-neutral-950 transition-colors hover:bg-orange-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]"
        >
          Allow access
        </button>
        <button
          type="submit"
          name="decision"
          value="deny"
          className="rounded-lg border border-white/15 bg-white/5 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]"
        >
          Cancel
        </button>
      </form>
    </main>
  );
}
