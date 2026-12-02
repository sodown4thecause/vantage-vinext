/**
 * Test-only Worker entry for the Durable-Object lane (#17).
 *
 * The production entry (`./worker/index.ts`) does not export the Slice-7 agent
 * classes yet — their bindings are a rule-2 checkpoint — so this lane binds
 * them here. The `cloudflare:test` helpers `runInDurableObject`,
 * `evictDurableObject` and `runDurableObjectAlarm` only work against Durable
 * Objects exported by the `main` Worker.
 */
import { DurableObject } from "cloudflare:workers";

export { FiveSignalScorerAgent } from "@/lib/agents/five-signal-scorer";
export { GtmCollectorAgent } from "@/lib/agents/gtm-collector";
export { MorningDigestAgent } from "@/lib/agents/morning-digest";
export { WorkspaceOrchestratorAgent } from "@/lib/agents/orchestrator";

/**
 * No agent owns a DO alarm today: scans are driven by the Worker cron trigger
 * and queue, and the digest schedule is config-only. This probe exercises
 * `runDurableObjectAlarm()` until an agent adopts alarm-driven work.
 */
export class AlarmProbeAgent extends DurableObject {
  async arm(delayMs = 0): Promise<number> {
    const at = Date.now() + delayMs;
    await this.ctx.storage.setAlarm(at);
    return at;
  }

  async armCount(): Promise<number> {
    return (await this.ctx.storage.get<number>("vantage:arm-count")) ?? 0;
  }

  async alarm(): Promise<void> {
    const count = await this.armCount();
    await this.ctx.storage.put("vantage:arm-count", count + 1);
  }
}

export default {
  fetch(): Response {
    return new Response("workers-test-entry");
  },
};
