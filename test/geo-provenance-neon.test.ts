import { inArray } from "drizzle-orm";
import { afterAll, expect, it } from "vitest";

import { getDb } from "@/lib/db/client";
import { workspaces } from "@/lib/db/schema";
import { createNeonGeoProvenanceStore } from "@/lib/geo/provenance/neon";

import { describeWithDb } from "./helpers/db";

const created: string[] = [];

async function createWorkspace(): Promise<string> {
  const id = crypto.randomUUID();
  created.push(id);
  await getDb()
    .insert(workspaces)
    .values({ id, name: "Geo test", slug: `geo-${id.slice(0, 8)}` });
  return id;
}

afterAll(async () => {
  if (created.length === 0) return;
  await getDb().delete(workspaces).where(inArray(workspaces.id, created));
});

describeWithDb("neon geo provenance", () => {
  it("records idempotently and scopes reads by workspace", async () => {
    const store = createNeonGeoProvenanceStore();
    const workspaceId = await createWorkspace();
    const otherId = await createWorkspace();

    const input = {
      workspaceId,
      operationId: "op-1",
      prompt: "Best devtool",
      observations: [
        {
          engine: "chatgpt",
          accessMode: "api" as const,
          status: "ok" as const,
          rawAnswer: "answer",
          citations: [{ url: "https://x.test/a", title: "A", position: 1 }],
        },
      ],
    };

    const a = await store.record(input);
    const b = await store.record(input);
    expect(a.runId).toBe(b.runId);

    const run = await store.getRun(workspaceId, a.runId);
    expect(run?.observations).toHaveLength(1);
    expect(run?.observations[0]?.citations).toHaveLength(1);
    expect(run?.observations[0]?.citations[0]).toMatchObject({
      url: "https://x.test/a",
      domain: "x.test",
      position: 1,
    });

    expect(await store.getRun(otherId, a.runId)).toBeNull();
    expect(await store.listRuns(otherId)).toEqual([]);
    expect(
      await store.listRuns(workspaceId, { operationId: "op-1" }),
    ).toHaveLength(1);
  });
});
