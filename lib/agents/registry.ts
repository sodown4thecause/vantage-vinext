import { FiveSignalScorerAgent } from "@/lib/agents/five-signal-scorer";
import { GtmCollectorAgent } from "@/lib/agents/gtm-collector";
import { MorningDigestAgent } from "@/lib/agents/morning-digest";
import { WorkspaceOrchestratorAgent } from "@/lib/agents/orchestrator";
import { AGENT_ROSTER, implementedRoster, plannedRoster, type RosterEntry } from "@/lib/agents/roster";
import type { AgentTab } from "@/lib/agents/types";

/**
 * Class-valued agent registry (ADR Section 8 pattern, Slice 7). Workers-only:
 * imports the Durable Object classes, so node tests use the pure roster in
 * lib/agents/roster.ts instead. Keys are stable DO class names; entries carry
 * the binding and owning tab. Planned classes are named in AGENT_ROSTER and
 * register here as their slices land.
 *
 * Nothing in this file is applied to Cloudflare: `durableObjectBindings` and
 * `sqliteClassNames` are the rule-2 checkpoint list for the PR body, to be
 * merged into cloudflare.config.ts (with `AI` and cron/queue additions) only
 * after Liam approves. Migration tags append; never rewrite old ones.
 */

export type AgentClass = new (
  ctx: DurableObjectState,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  env: any,
) => DurableObject;

type Registration = { agentClass: AgentClass; binding: string; tab: AgentTab };

export const registry = {
  WorkspaceOrchestratorAgent: {
    agentClass: WorkspaceOrchestratorAgent, binding: "WORKSPACE_ORCHESTRATOR", tab: "Shared",
  },
  GtmCollectorAgent: {
    agentClass: GtmCollectorAgent, binding: "GTM_COLLECTOR", tab: "GTM",
  },
  FiveSignalScorerAgent: {
    agentClass: FiveSignalScorerAgent, binding: "FIVE_SIGNAL_SCORER", tab: "GTM",
  },
  MorningDigestAgent: {
    agentClass: MorningDigestAgent, binding: "MORNING_DIGEST", tab: "GTM",
  },
} as const satisfies Record<string, Registration>;

export type AgentClassName = keyof typeof registry;

export const durableObjectBindings = Object.entries(registry).map(
  ([class_name, entry]) => ({ name: entry.binding, class_name }),
);

export const sqliteClassNames = Object.keys(registry) as AgentClassName[];

/** Every roster entry not yet implemented — the follow-up slice queue. */
export const plannedAgents: readonly RosterEntry[] = plannedRoster();

export { AGENT_ROSTER, implementedRoster };
