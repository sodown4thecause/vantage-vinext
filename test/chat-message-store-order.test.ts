import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/client", async () => {
  const { drizzle } = await import("drizzle-orm/neon-http");
  const client = drizzle(query as never);
  return { getDb: () => client, hasDatabaseUrl: () => true };
});

import { getMessageStore } from "@/lib/chat/message-store";

const WS = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  query.mockReset().mockResolvedValue({ rows: [] });
  vi.stubEnv("VANTAGE_BACKEND", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Neon message store ordering", () => {
  it("orders equal createdAt timestamps by id as a deterministic tie-breaker", async () => {
    await getMessageStore().list(WS);

    expect(query).toHaveBeenCalledTimes(1);
    const [sql] = query.mock.calls[0]!;
    expect(sql).toMatch(
      /order by "workspace_messages"\."created_at" asc, "workspace_messages"\."id" asc/i,
    );
  });
});
