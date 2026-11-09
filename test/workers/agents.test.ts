import {
  env as workersEnv,
  evictDurableObject,
  runDurableObjectAlarm,
} from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { FiveSignalScorerAgent } from "@/lib/agents/five-signal-scorer";
import type { MorningDigestAgent } from "@/lib/agents/morning-digest";
import type { CollectedConversation } from "@/lib/collectors/types";
import type { ProductProfile } from "@/lib/scoring/five-signals";
import type { AlarmProbeAgent } from "./entry";

// The plugin's `env` is typed `Cloudflare.Env`; our bindings are test-only and
// not part of the generated Worker types, so narrow them here.
const env = workersEnv as unknown as {
  FIVE_SIGNAL_SCORER: DurableObjectNamespace<FiveSignalScorerAgent>;
  MORNING_DIGEST: DurableObjectNamespace<MorningDigestAgent>;
  ALARM_PROBE: DurableObjectNamespace<AlarmProbeAgent>;
};

const profile: ProductProfile = {
  name: "Vantage",
  keywords: ["dev tools", "go-to-market"],
};

function conversation(
  url: string,
  title: string,
  text: string,
): CollectedConversation {
  return {
    url,
    title,
    text,
    postedAt: new Date(Date.now() - 60_000).toISOString(),
    metrics: { likes: 12, replies: 4 },
    provenance: { provider: "fixture", sourceType: "web_search", mocked: true },
  };
}

describe("FiveSignalScorerAgent durable state", () => {
  it("keeps ranked rows across eviction and stays idempotent per (url, version)", async () => {
    const stub = env.FIVE_SIGNAL_SCORER.get(
      env.FIVE_SIGNAL_SCORER.idFromName("ws-evict"),
    );
    const batch = [
      conversation(
        "https://example.com/a",
        "Looking for a dev tools alternative",
        "We need recommendations for go-to-market tooling.",
      ),
    ];

    const first = await stub.scoreBatch(batch, profile, "op-1");
    expect(first.scored).toBe(1);
    expect(first.skipped).toBe(0);

    await evictDurableObject(stub);

    // A freshly constructed instance reads the same SQLite rows back.
    const rankedAfterEvict = await stub.listRanked(10);
    expect(rankedAfterEvict.map(r => r.conversation.url)).toEqual([
      batch[0].url,
    ]);

    // The idempotency key lives in storage, not memory.
    const replay = await stub.scoreBatch(batch, profile, "op-1-replay");
    expect(replay.scored).toBe(0);
    expect(replay.skipped).toBe(1);
  });
});

describe("MorningDigestAgent durable state", () => {
  it("persists the schedule and the last digest across eviction", async () => {
    const stub = env.MORNING_DIGEST.get(
      env.MORNING_DIGEST.idFromName("ws-digest"),
    );

    await stub.setSchedule("0 8 * * *");
    const digest = await stub.buildDigest({
      windowStart: "2026-11-09T00:00:00.000Z",
      windowEnd: "2026-11-09T23:59:59.999Z",
    });
    expect(digest.spec).toBeTruthy();

    await evictDurableObject(stub);

    expect(await stub.getSchedule()).toBe("0 8 * * *");
    const last = (await stub.lastDigest()) as
      | { digest?: unknown }
      | undefined;
    expect(last?.digest).toBeTruthy();
  });
});

describe("alarm lane", () => {
  it("runs a DO alarm and records the wake in durable storage", async () => {
    const stub = env.ALARM_PROBE.get(env.ALARM_PROBE.idFromName("probe"));

    expect(await stub.armCount()).toBe(0);
    // Schedule far enough ahead that workerd cannot fire the alarm on its own
    // before the manual trigger — a zero delay races on fast CI runners and
    // makes runDurableObjectAlarm() report "nothing pending".
    const at = await stub.arm(60_000);
    expect(at).toBeGreaterThan(Date.now());

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await stub.armCount()).toBe(1);

    // The alarm was consumed: a second run has nothing to fire.
    expect(await runDurableObjectAlarm(stub)).toBe(false);
  });
});
