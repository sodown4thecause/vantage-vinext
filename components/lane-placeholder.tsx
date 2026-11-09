import { rosterByTab } from "@/lib/agents/roster";
import type { AgentTab } from "@/lib/agents/types";
import { LANE_LABELS, type SavedArtifactLane } from "@/lib/workspace/lanes";

const TAB_FOR_LANE: Record<SavedArtifactLane, AgentTab> = {
  gtm: "GTM",
  seo: "SEO",
  geo: "GEO",
  content: "Content",
};

/**
 * Honest placeholder: names the lane's owning agents and whether each has a real
 * Durable Object today. Replaced by the lane's own console in its owning slice.
 */
export function LanePlaceholder({ lane }: { lane: SavedArtifactLane }) {
  const agents = rosterByTab(TAB_FOR_LANE[lane]);
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="text-lg font-semibold text-slate-950">{LANE_LABELS[lane]} lane</h2>
      <p className="mt-2 text-sm text-slate-600">
        This lane is owned by its agents below. The full console for this lane
        lands in a later slice.
      </p>
      {agents.length === 0 ? (
        <p className="mt-4 text-sm text-slate-600">No agents registered for this lane yet.</p>
      ) : (
        <ul className="mt-4 flex flex-col gap-3">
          {agents.map((agent) => (
            <li key={agent.className} className="rounded-md border border-slate-100 bg-slate-50 p-3">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="font-medium text-slate-900">{agent.owns}</span>
                <span
                  className={[
                    "rounded px-2 py-0.5 text-xs font-medium",
                    agent.status === "implemented"
                      ? "bg-emerald-100 text-emerald-800"
                      : "bg-amber-100 text-amber-800",
                  ].join(" ")}
                >
                  {agent.status}
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-500">Agent: {agent.className}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
