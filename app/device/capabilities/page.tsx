import { notFound, redirect } from "next/navigation";

import {
  AGENT_AUTH_LIMITS,
  agentAuthApi,
  agentAuthEnabled,
  findPendingApproval,
  isAllowedEmail,
} from "@/lib/auth/agent-auth";
import { getAuth } from "@/lib/auth/server";

import { decideAgent, revokeAgent } from "./actions";
import { approvalPath, requestHeaders } from "./shared";

export const dynamic = "force-dynamic";
export const metadata = { title: "Connected agents", robots: { index: false } };

const CAPABILITY_COPY: Record<string, string> = {
  get_workspace_context: "Read your product, audience, competitors and topics.",
  list_saved_artifacts: "See the titles of your saved drafts and analyses.",
  list_gsc_properties: "See which Google Search Console sites you have connected.",
  gsc_performance: "Read your Google Search Console clicks, impressions and positions.",
  search_evidence: "Search the evidence saved in your workspace.",
  draft_reply: "Write a reply as text, using an AI model. Nothing is sent or posted.",
};

const MESSAGES: Record<string, string> = {
  approved: "Agent connected.",
  denied: "Request cancelled. The agent has no access.",
  revoked: "Agent removed. It can no longer use your workspace.",
  invalid_user_code: "That code does not match. Check the code your agent is showing.",
  fresh_session_required: "Sign in again, then approve.",
  approval_expired: "This request expired. Ask your agent to request approval again.",
  agent_limit_reached: "You have too many connected agents. Remove one first.",
  capability_request_owner_mismatch: "This device belongs to another account.",
};

const BUTTON =
  "rounded-lg border border-white/15 bg-white/5 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]";
const PRIMARY =
  "rounded-lg bg-orange-400 px-4 py-2 text-sm font-semibold text-neutral-950 transition-colors hover:bg-orange-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]";
const FIELD =
  "rounded-lg border border-white/10 bg-[#0c0d10] px-3 py-2 uppercase tracking-widest text-neutral-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400";

const plainWords = (capability: string) => CAPABILITY_COPY[capability] ?? capability;

/**
 * Where a human approves or cancels an agent's device-code request, and sees or
 * removes connected agents. Signing in returns here with the link intact.
 */
export default async function DeviceCapabilitiesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!agentAuthEnabled()) notFound();

  const params = await searchParams;
  const one = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : "");
  const agentId = one("agent_id");
  const code = one("code");
  const path = approvalPath(agentId, code);
  const signInPath = `/sign-in?next=${encodeURIComponent(path)}`;

  const headers = await requestHeaders();
  const auth = getAuth();
  const session = await auth.api.getSession({ headers });
  if (!session) redirect(signInPath);

  if (!isAllowedEmail(session.user.email)) {
    return (
      <Shell>
        <p className="mt-2 text-neutral-400">Vantage is invite-only and this account is not invited.</p>
      </Shell>
    );
  }

  const context = await auth.$context;
  const pending = code
    ? await findPendingApproval(context, { code, agentId: agentId || undefined, userId: session.user.id })
    : null;
  const { agents } = await agentAuthApi(auth).listAgents({ headers, query: {} });
  const connected = agents.filter((a) => a.status !== "revoked" && a.status !== "rejected");
  const fresh =
    Date.now() - new Date(session.session.createdAt).getTime() < AGENT_AUTH_LIMITS.freshSessionSeconds * 1000;
  const message = MESSAGES[one("result")] ?? (one("result") ? "That did not work. Try again." : "");

  return (
    <Shell>
      {message ? (
        <p role="status" className="mt-4 rounded-lg border border-white/10 p-3 text-sm">
          {message}
        </p>
      ) : null}

      {pending ? (
        <section className="mt-6 border-t border-white/10 pt-6">
          <h2 className="font-semibold text-white">An agent is asking for access</h2>
          <p className="mt-2 text-neutral-400">
            Agent <strong className="break-all text-white">{pending.agentName}</strong> on device{" "}
            <strong className="break-all text-white">{pending.hostName}</strong>. The agent chose these names, so
            they do not prove who it is.
          </p>
          <ul className="mt-4 list-disc space-y-1 pl-5">
            {pending.capabilities.map((capability) => (
              <li key={capability}>{plainWords(capability)}</li>
            ))}
          </ul>
          <p className="mt-4 text-sm text-neutral-400">
            Vantage never posts or messages anyone. Only approve a request you started. Access lasts at most
            8 hours and ends after 30 minutes without use.
          </p>

          <form action={decideAgent} className="mt-6 space-y-4">
            <input type="hidden" name="agent_id" value={pending.agentId} />
            <input type="hidden" name="link_code" value={code} />
            {pending.capabilities.map((capability) => (
              <input key={capability} type="hidden" name="capability" value={capability} />
            ))}
            {fresh ? (
              <label className="block text-sm">
                Type the code your agent is showing
                <input
                  name="user_code"
                  required
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={9}
                  placeholder="XXXX-XXXX"
                  className={`mt-2 block ${FIELD}`}
                />
              </label>
            ) : (
              <p className="text-sm">
                For your safety,{" "}
                <a className="text-orange-400 underline" href={signInPath}>
                  sign in again
                </a>{" "}
                before approving.
              </p>
            )}
            <div className="flex gap-3">
              {fresh ? (
                <button type="submit" name="decision" value="approve" className={PRIMARY}>
                  Approve
                </button>
              ) : null}
              <button type="submit" name="decision" value="deny" formNoValidate className={BUTTON}>
                Cancel
              </button>
            </div>
          </form>
        </section>
      ) : (
        <section className="mt-6 border-t border-white/10 pt-6">
          {code ? (
            <p className="mb-4 text-neutral-400">
              This request is not valid or has expired. Ask your agent to request approval again.
            </p>
          ) : null}
          <form method="get" action="/device/capabilities" className="space-y-3">
            <label className="block text-sm">
              Have a code from an agent?
              <input name="code" required autoComplete="off" maxLength={9} className={`mt-2 block ${FIELD}`} />
            </label>
            <button type="submit" className={BUTTON}>
              Continue
            </button>
          </form>
        </section>
      )}

      <section className="mt-8 border-t border-white/10 pt-6">
        <h2 className="font-semibold text-white">Connected agents</h2>
        {connected.length === 0 ? <p className="mt-2 text-neutral-400">None.</p> : null}
        <ul className="mt-3 space-y-4">
          {connected.map((agent) => (
            <li key={agent.agent_id} className="flex items-start justify-between gap-4">
              <div>
                <p className="break-all text-white">
                  {agent.name} <span className="text-neutral-400">on {agent.host_name}</span>
                </p>
                <p className="text-sm text-neutral-400">
                  {agent.agent_capability_grants
                    .filter((grant) => grant.status === "active")
                    .map((grant) => plainWords(grant.capability))
                    .join(" ") || "No access right now."}
                </p>
              </div>
              <form action={revokeAgent}>
                <input type="hidden" name="agent_id" value={agent.agent_id} />
                <button type="submit" className={BUTTON}>
                  Remove
                </button>
              </form>
            </li>
          ))}
        </ul>
      </section>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-xl p-8 text-neutral-100">
      <h1 className="text-xl font-semibold text-white">Agent connections</h1>
      {children}
    </main>
  );
}
