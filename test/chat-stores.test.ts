import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getApprovalStore,
  memoryApprovalStore,
  resetMemoryApprovalStore,
  type ChatApprovalCreateInput,
} from "@/lib/chat/approval-store";
import {
  getMessageStore,
  memoryMessageStore,
  resetMemoryMessageStore,
  type ChatMessageInput,
} from "@/lib/chat/message-store";
import type {
  SeoResearchPlan,
  SeoResearchRequest,
} from "@/lib/dataforseo/types";
import { hasDatabaseUrl } from "@/lib/db/client";

const WS_A = "11111111-1111-4111-8111-111111111111";
const WS_B = "22222222-2222-4222-8222-222222222222";

function message(
  id: string,
  createdAt: string,
  overrides: Partial<ChatMessageInput> = {},
): ChatMessageInput {
  return {
    id,
    lane: "seo",
    role: "user",
    parts: [{ type: "text", text: id }],
    createdAt,
    ...overrides,
  };
}

const request: SeoResearchRequest = {
  question: "keyword gap for example.com",
  site: "https://example.com",
  market: "us",
};

const plan: SeoResearchPlan = {
  capabilities: ["keyword_gap"],
  estimateUsd: 0.05,
  tier: 1,
  reason: "template match",
};

function approvalInput(
  overrides: Partial<ChatApprovalCreateInput> = {},
): ChatApprovalCreateInput {
  return {
    messageId: "msg-1",
    toolCallId: "tool-1",
    input: { request, plan },
    estimateUsd: 0.05,
    ...overrides,
  };
}

describe("memory message store", () => {
  beforeEach(() => {
    resetMemoryMessageStore();
  });

  it("returns appended messages through list", async () => {
    await memoryMessageStore.append(WS_A, [
      message("m1", "2026-12-17T00:00:01.000Z"),
      message("m2", "2026-12-17T00:00:02.000Z", {
        role: "assistant",
        parts: [{ type: "text", text: "hi" }],
      }),
    ]);

    const listed = await memoryMessageStore.list(WS_A);

    expect(listed.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(listed[0]).toMatchObject({
      id: "m1",
      workspaceId: WS_A,
      lane: "seo",
      role: "user",
      parts: [{ type: "text", text: "m1" }],
      createdAt: "2026-12-17T00:00:01.000Z",
    });
    expect(listed[1].role).toBe("assistant");
    expect(listed[1].parts).toEqual([{ type: "text", text: "hi" }]);
  });

  it("lists only the requested workspace", async () => {
    await memoryMessageStore.append(WS_A, [
      message("m1", "2026-12-17T00:00:01.000Z"),
    ]);
    await memoryMessageStore.append(WS_B, [
      message("m2", "2026-12-17T00:00:02.000Z"),
    ]);

    expect((await memoryMessageStore.list(WS_A)).map((m) => m.id)).toEqual([
      "m1",
    ]);
    expect((await memoryMessageStore.list(WS_B)).map((m) => m.id)).toEqual([
      "m2",
    ]);
  });

  it("returns the last limit messages in ascending creation order", async () => {
    await memoryMessageStore.append(WS_A, [
      message("m3", "2026-12-17T00:00:03.000Z"),
      message("m1", "2026-12-17T00:00:01.000Z"),
      message("m5", "2026-12-17T00:00:05.000Z"),
      message("m2", "2026-12-17T00:00:02.000Z"),
      message("m4", "2026-12-17T00:00:04.000Z"),
    ]);

    expect(
      (await memoryMessageStore.list(WS_A, 2)).map((m) => m.id),
    ).toEqual(["m4", "m5"]);
  });

  it("preserves batch order when a user and assistant message share the clock millisecond", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-17T12:00:00.000Z"));
      await memoryMessageStore.append(WS_A, [
        { id: "m-user", lane: "seo", role: "user", parts: [] },
        { id: "m-assistant", lane: "seo", role: "assistant", parts: [] },
      ]);

      const listed = await memoryMessageStore.list(WS_A);
      expect(listed.map((m) => m.id)).toEqual(["m-user", "m-assistant"]);
      expect(listed[0]!.createdAt).not.toBe(listed[1]!.createdAt);
    } finally {
      vi.useRealTimers();
    }
  });

  it("breaks explicit createdAt ties by id deterministically", async () => {
    await memoryMessageStore.append(WS_A, [
      message("m2", "2026-12-17T00:00:01.000Z"),
      message("m1", "2026-12-17T00:00:01.000Z"),
    ]);

    expect((await memoryMessageStore.list(WS_A)).map((m) => m.id)).toEqual([
      "m1",
      "m2",
    ]);
  });

  it("defaults to the last 50 messages", async () => {
    const batch: ChatMessageInput[] = Array.from({ length: 55 }, (_, i) =>
      message(
        `m${String(i).padStart(2, "0")}`,
        new Date(Date.UTC(2026, 11, 17, 0, 0, i)).toISOString(),
      ),
    );
    await memoryMessageStore.append(WS_A, batch);

    const listed = await memoryMessageStore.list(WS_A);

    expect(listed).toHaveLength(50);
    expect(listed[0].id).toBe("m05");
    expect(listed[49].id).toBe("m54");
  });

  it("clears state on reset", async () => {
    await memoryMessageStore.append(WS_A, [
      message("m1", "2026-12-17T00:00:01.000Z"),
    ]);
    memoryMessageStore.reset?.();

    expect(await memoryMessageStore.list(WS_A)).toEqual([]);
  });
});

describe("memory approval store", () => {
  beforeEach(() => {
    resetMemoryApprovalStore();
  });

  it("creates a pending approval scoped to its workspace", async () => {
    const created = await memoryApprovalStore.create(
      WS_A,
      approvalInput(),
    );

    expect(created.id).toBeTruthy();
    expect(created).toMatchObject({
      workspaceId: WS_A,
      messageId: "msg-1",
      toolCallId: "tool-1",
      input: { request, plan },
      estimateUsd: 0.05,
      status: "pending",
    });
    expect(typeof created.createdAt).toBe("string");
    expect(created.decidedAt).toBeUndefined();
    expect(created.result).toBeUndefined();

    expect(await memoryApprovalStore.findPending(WS_A)).toMatchObject({
      id: created.id,
    });
    expect(await memoryApprovalStore.findPending(WS_B)).toBeNull();
  });

  it("finds an approval by tool call id scoped to its workspace", async () => {
    const created = await memoryApprovalStore.create(
      WS_A,
      approvalInput({ toolCallId: "call-lookup" }),
    );

    expect(
      await memoryApprovalStore.findByToolCall(WS_A, "call-lookup"),
    ).toMatchObject({ id: created.id, toolCallId: "call-lookup" });
    expect(
      await memoryApprovalStore.findByToolCall(WS_B, "call-lookup"),
    ).toBeNull();
    expect(
      await memoryApprovalStore.findByToolCall(WS_A, "missing"),
    ).toBeNull();
  });

  it("denies a pending approval and records decidedAt", async () => {
    const created = await memoryApprovalStore.create(
      WS_A,
      approvalInput(),
    );

    const denied = await memoryApprovalStore.decide(
      WS_A,
      created.id,
      "deny",
    );

    expect(denied.status).toBe("denied");
    expect(typeof denied.decidedAt).toBe("string");
    expect(await memoryApprovalStore.findPending(WS_A)).toBeNull();
  });

  it("rejects deciding a non-pending approval", async () => {
    const created = await memoryApprovalStore.create(
      WS_A,
      approvalInput(),
    );
    await memoryApprovalStore.decide(WS_A, created.id, "approve");

    await expect(
      memoryApprovalStore.decide(WS_A, created.id, "approve"),
    ).rejects.toThrow("Approval is not pending");
    await expect(
      memoryApprovalStore.decide(WS_A, created.id, "deny"),
    ).rejects.toThrow("Approval is not pending");
  });

  it("marks an approved approval executed with its result", async () => {
    const created = await memoryApprovalStore.create(
      WS_A,
      approvalInput(),
    );
    const approved = await memoryApprovalStore.decide(
      WS_A,
      created.id,
      "approve",
    );
    expect(approved.status).toBe("approved");
    expect(typeof approved.decidedAt).toBe("string");

    const result = { observations: [{ capability: "keyword_gap" }] };
    const executed = await memoryApprovalStore.markExecuted(
      WS_A,
      created.id,
      result,
    );

    expect(executed.status).toBe("executed");
    expect(executed.result).toEqual(result);
    expect(executed.decidedAt).toBe(approved.decidedAt);
    expect(await memoryApprovalStore.findPending(WS_A)).toBeNull();
  });

  it("marks an approved approval failed", async () => {
    const created = await memoryApprovalStore.create(
      WS_A,
      approvalInput(),
    );
    await memoryApprovalStore.decide(WS_A, created.id, "approve");

    await memoryApprovalStore.markFailed(WS_A, created.id);

    expect(await memoryApprovalStore.findPending(WS_A)).toBeNull();
    await expect(
      memoryApprovalStore.decide(WS_A, created.id, "approve"),
    ).rejects.toThrow("Approval is not pending");
    await expect(
      memoryApprovalStore.markExecuted(WS_A, created.id, {}),
    ).rejects.toThrow("Approval is not approved");
  });

  it("cannot be found or decided from another workspace", async () => {
    const created = await memoryApprovalStore.create(
      WS_A,
      approvalInput(),
    );

    expect(await memoryApprovalStore.findPending(WS_B)).toBeNull();
    await expect(
      memoryApprovalStore.decide(WS_B, created.id, "approve"),
    ).rejects.toThrow();
    await expect(
      memoryApprovalStore.markExecuted(WS_B, created.id, {}),
    ).rejects.toThrow();
    await expect(
      memoryApprovalStore.markFailed(WS_B, created.id),
    ).rejects.toThrow();
    expect((await memoryApprovalStore.findPending(WS_A))?.status).toBe(
      "pending",
    );
  });

  it("clears state on reset", async () => {
    await memoryApprovalStore.create(WS_A, approvalInput());
    resetMemoryApprovalStore();

    expect(await memoryApprovalStore.findPending(WS_A)).toBeNull();
  });

  it("breaks createdAt ties by highest id deterministically", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-17T12:00:00.000Z"));
      const first = await memoryApprovalStore.create(WS_A, approvalInput());
      const second = await memoryApprovalStore.create(WS_A, approvalInput());
      const expected = [first.id, second.id].sort().at(-1);

      expect((await memoryApprovalStore.findPending(WS_A))?.id).toBe(expected);
      expect((await memoryApprovalStore.findPending(WS_A))?.id).toBe(expected);
    } finally {
      vi.useRealTimers();
    }
  });

  it("prefers the newest pending approval over an older one", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-17T12:00:00.000Z"));
      const older = await memoryApprovalStore.create(WS_A, approvalInput());
      vi.setSystemTime(new Date("2026-12-17T12:00:01.000Z"));
      const newer = await memoryApprovalStore.create(WS_A, approvalInput());

      expect((await memoryApprovalStore.findPending(WS_A))?.id).toBe(newer.id);
      expect(newer.id).not.toBe(older.id);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("store selection", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses memory stores when VANTAGE_BACKEND=memory", () => {
    vi.stubEnv("VANTAGE_BACKEND", "memory");

    expect(getMessageStore()).toBe(memoryMessageStore);
    expect(getApprovalStore()).toBe(memoryApprovalStore);
  });

  it("throws a clear not configured error without DB env outside memory", () => {
    vi.stubEnv("VANTAGE_BACKEND", "");
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("TEST_DATABASE_URL", "");
    vi.stubEnv("POSTGRES_URL", "");

    expect(() => getMessageStore()).toThrow(/not configured/i);
    expect(() => getApprovalStore()).toThrow(/not configured/i);
  });

  it("selects the Neon stores when a database URL is configured", () => {
    vi.stubEnv("VANTAGE_BACKEND", "");
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("POSTGRES_URL", "");
    vi.stubEnv("TEST_DATABASE_URL", "postgres://localhost:5432/test");

    expect(getMessageStore()).not.toBe(memoryMessageStore);
    expect(getApprovalStore()).not.toBe(memoryApprovalStore);
  });

  it("resolves database configuration the same way as getDb", () => {
    expect(hasDatabaseUrl({ DATABASE_URL: "postgres://x" })).toBe(true);
    expect(hasDatabaseUrl({ POSTGRES_URL: "postgres://x" })).toBe(true);
    expect(hasDatabaseUrl({ TEST_DATABASE_URL: "postgres://x" })).toBe(true);
    expect(hasDatabaseUrl({ VITEST: "true", DATABASE_URL: "postgres://x" })).toBe(
      false,
    );
    expect(
      hasDatabaseUrl({ VITEST: "true", TEST_DATABASE_URL: "postgres://x" }),
    ).toBe(true);
    expect(hasDatabaseUrl({ DATABASE_URL: "  " })).toBe(false);
    expect(hasDatabaseUrl({})).toBe(false);
  });
});
