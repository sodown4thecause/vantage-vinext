import { describe, expect, it, vi } from "vitest";
import nextConfig from "../next.config";
import { AGENT_DRAFT_SCOPE } from "@/lib/agent/config";
import { agentTools, type AgentToolDeps } from "@/lib/agent/mcp/tools";
import { PaidCallDeniedError } from "@/lib/providers/paid-call";

const evidenceId = "11111111-1111-4111-8111-111111111111";
const run = (deps: AgentToolDeps) => agentTools({
  retrieve: async () => ({ refused: false, passages: [{ evidenceId, text: "A thread.", citation: "Note" }] }) as never,
  ...deps,
}).find((tool) => tool.name === "draft_reply")!.run({ evidenceId }, { workspaceId: "ws", userId: "u", scopes: [AGENT_DRAFT_SCOPE] });

describe("draft_reply spend", () => {
  it("does not call the model once the day's limit is reached, and says so", async () => {
    const ai = { run: vi.fn() };
    const gate = async () => { throw new PaidCallDeniedError("daily cap reached", "workers_ai"); };
    expect(await run({ ai: ai as never, gate })).toMatchObject({ unavailable: true, sent: false, message: expect.stringMatching(/today's limit/i) });
    expect(ai.run).not.toHaveBeenCalled();
  });

  it("reserves each draft before the model runs", async () => {
    const calls: unknown[] = [];
    const result = await run({
      ai: { run: async () => ({ response: "Draft" }) } as never,
      gate: async (call, work) => { calls.push([call.provider, call.action, call.context.workspaceId]); return (await work()).value; },
    });
    expect(calls).toEqual([["workers_ai", "draft_reply", "ws"]]);
    expect(result).toMatchObject({ draft: "Draft", sent: false });
  });
});

it("keeps the agent approval page out of other sites' frames", async () => {
  const rules = await nextConfig.headers!();
  expect(rules).toContainEqual({ source: "/device/:path*", headers: [
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  ] });
});
