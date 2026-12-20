import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  streamText,
  tokenUsage,
  type LanguageModelUsage,
  type ModelMessage,
  type UIMessage,
} from "ai";
import { MockLanguageModelV4 } from "ai/test";

import { compactModelMessages } from "@/lib/chat/compaction";
import { defaultChatStream } from "@/lib/chat/service";
import {
  memoryMessageStore,
  resetMemoryMessageStore,
} from "@/lib/chat/message-store";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

const providerUsage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};

function providerTextStream(text = "Okay.") {
  return new ReadableStream({
    start(controller) {
      const parts = [
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: text },
        { type: "text-end", id: "t1" },
        {
          type: "finish",
          finishReason: { unified: "stop", raw: "stop" },
          usage: providerUsage,
        },
      ];
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  });
}

function toolResultMessage(
  toolName: string,
  toolCallId: string,
  output: Record<string, unknown>,
): ModelMessage {
  return {
    role: "tool",
    content: [
      {
        type: "tool-result",
        toolName,
        toolCallId,
        output,
      },
    ],
  } as ModelMessage;
}

function conversation(count: number): ModelMessage[] {
  const messages: ModelMessage[] = [];
  for (let index = 0; index < count; index += 1) {
    messages.push({ role: "user", content: `user-${index}` });
    messages.push({ role: "assistant", content: `assistant-${index}` });
  }
  return messages;
}

function userMessage(id: string, text: string): UIMessage {
  return { id, role: "user", parts: [{ type: "text", text }] };
}

describe("compactModelMessages tool-result trimming", () => {
  it("trims a large Firecrawl json tool result to the bound with valid json shape and preserved identity", () => {
    const payload = {
      status: "ok",
      data: {
        results: Array.from({ length: 20 }, (_, index) => ({
          url: `https://example.com/${index}`,
          markdown: "x".repeat(5000),
        })),
      },
    };
    const message = toolResultMessage("firecrawl_search", "call-firecrawl-1", {
      type: "json",
      value: payload,
    });

    const [compacted] = compactModelMessages([message], {
      maxRecentTokens: 100_000,
    });
    const part = (compacted as { content: Array<Record<string, unknown>> })
      .content[0];

    expect(part.toolCallId).toBe("call-firecrawl-1");
    expect(part.toolName).toBe("firecrawl_search");
    const output = part.output as { type: string; value: unknown };
    expect(output.type).toBe("json");
    const serialized = JSON.stringify(output.value);
    expect(serialized.length).toBeLessThanOrEqual(4000);
    expect(JSON.parse(serialized)).toMatchObject({
      truncated: true,
      originalChars: expect.any(Number),
      preview: expect.any(String),
    });
  });

  it("trims a large Scavio text tool result to the bound while keeping text shape and identity", () => {
    const message = toolResultMessage("scavio_search", "call-scavio-1", {
      type: "text",
      value: "y".repeat(12_000),
    });

    const [compacted] = compactModelMessages([message], {
      maxRecentTokens: 100_000,
    });
    const part = (compacted as { content: Array<Record<string, unknown>> })
      .content[0];
    const output = part.output as { type: string; value: string };

    expect(part.toolCallId).toBe("call-scavio-1");
    expect(part.toolName).toBe("scavio_search");
    expect(output.type).toBe("text");
    expect(output.value.length).toBeLessThanOrEqual(4000);
    expect(output.value).toContain("truncated");
    const marker = /\n\.\.\.\[truncated (\d+) chars\]$/.exec(output.value);
    expect(marker).not.toBeNull();
    const prefixLength = output.value.length - marker![0].length;
    expect(Number(marker![1])).toBe(12_000 - prefixLength);
  });

  it("leaves small tool results and their messages untouched", () => {
    const smallJson = toolResultMessage("firecrawl_search", "call-small-1", {
      type: "json",
      value: { results: [{ url: "https://example.com", title: "Small" }] },
    });
    const smallText = toolResultMessage("scavio_search", "call-small-2", {
      type: "text",
      value: "small result",
    });

    const compacted = compactModelMessages([smallJson, smallText], {
      maxRecentTokens: 100_000,
    });

    expect(compacted[0]).toBe(smallJson);
    expect(compacted[1]).toBe(smallText);
  });
});

describe("compactModelMessages split and summary", () => {
  it("keeps recent exchanges and the current turn intact and inserts a deterministic summary marker for older content", () => {
    const messages: ModelMessage[] = [
      { role: "system", content: "system prompt" },
      ...conversation(6),
    ];
    const countTokens = (slice: readonly ModelMessage[]) => slice.length * 100;

    const compacted = compactModelMessages(messages, {
      maxRecentTokens: 300,
      keepRecentExchanges: 8,
      countTokens,
    });

    expect(compacted[0]).toEqual({ role: "system", content: "system prompt" });
    const summaryIndex = compacted.findIndex(
      (message) => (message as { summary?: boolean }).summary === true,
    );
    expect(summaryIndex).toBe(1);
    const summary = compacted[summaryIndex] as {
      role: string;
      content: unknown;
      summary: boolean;
    };
    expect(summary.role).toBe("user");
    expect(JSON.stringify(summary.content)).toContain("Earlier conversation compacted");
    expect(JSON.stringify(summary.content)).toContain("9 older");

    // The current in-progress turn (user-5 + assistant-5) stays verbatim.
    const rendered = compacted.map((message) => JSON.stringify(message));
    expect(rendered.some((entry) => entry.includes("user-5"))).toBe(true);
    expect(rendered.some((entry) => entry.includes("assistant-5"))).toBe(true);
    // Dropped older turns are not present as separate messages anymore.
    expect(rendered.some((entry) => entry.includes("user-0"))).toBe(false);
    expect(compacted.at(-2)).toEqual({ role: "user", content: "user-5" });
    expect(compacted.at(-1)).toEqual({
      role: "assistant",
      content: "assistant-5",
    });
  });

  it("keeps an over-budget current turn by default and can drop it when keepCurrentTurn is false", () => {
    const messages: ModelMessage[] = [
      { role: "system", content: "system prompt" },
      { role: "user", content: "older question" },
      { role: "assistant", content: "older answer" },
      { role: "user", content: "current question" },
      { role: "assistant", content: "current answer" },
    ];
    const countTokens = (slice: readonly ModelMessage[]) => slice.length * 100;

    const kept = compactModelMessages(messages, {
      maxRecentTokens: 0,
      countTokens,
    });
    expect(JSON.stringify(kept)).toContain("current question");
    expect(JSON.stringify(kept)).toContain("current answer");
    expect(
      kept.some((message) => (message as { summary?: boolean }).summary),
    ).toBe(true);

    const dropped = compactModelMessages(messages, {
      maxRecentTokens: 0,
      keepCurrentTurn: false,
      countTokens,
    });
    expect(JSON.stringify(dropped)).not.toContain("current question");
    expect(JSON.stringify(dropped)).not.toContain("current answer");
    expect(
      dropped.filter((message) => message.role !== "system"),
    ).toHaveLength(1);
  });
});

describe("token usage aggregation", () => {
  it("aggregates synthetic step usage with tokenUsage", () => {
    const usage = tokenUsage();
    const step = (
      inputTokens: number,
      outputTokens: number,
    ): LanguageModelUsage => ({
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      inputTokenDetails: {
        noCacheTokens: inputTokens,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      outputTokenDetails: { textTokens: outputTokens, reasoningTokens: 0 },
      raw: undefined,
    });

    usage.onStepEnd({ stepNumber: 0, usage: step(100, 25) });
    usage.onStepEnd({ stepNumber: 1, usage: step(150, 50) });

    expect(usage.totals).toMatchObject({
      inputTokens: 250,
      outputTokens: 75,
      totalTokens: 325,
    });
    expect(usage.records).toHaveLength(2);
    expect(usage.last).toMatchObject({
      inputTokens: 150,
      outputTokens: 50,
      stepNumber: 1,
    });
  });
});

describe("default chat stream reliability", () => {
  beforeEach(() => {
    process.env.VANTAGE_BACKEND = "memory";
    resetMemoryMessageStore();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("configures streamRetries, timeout and safe onStepError, compacts messages, and logs token totals", async () => {
    const model = new MockLanguageModelV4({
      doStream: vi.fn(async () => ({ stream: providerTextStream() })),
    });
    const captured: Array<Record<string, unknown>> = [];
    const onTokenUsage = vi.fn();
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fakeStreamText = ((options: Record<string, unknown>) => {
      captured.push(options);
      return streamText(options as never);
    }) as unknown as typeof streamText;

    const stream = defaultChatStream(memoryMessageStore, {
      model: () => model as never,
      streamText: fakeStreamText,
      onTokenUsage,
    });

    const longHistory: UIMessage[] = [];
    for (let index = 0; index < 12; index += 1) {
      longHistory.push(userMessage(`user-${index}`, `Question ${index} `));
      longHistory.push({
        id: `assistant-${index}`,
        role: "assistant",
        parts: [{ type: "text", text: `Answer ${index} ${"z".repeat(3000)}` }],
      } as UIMessage);
    }

    const response = await stream({
      workspaceId: DEV_WORKSPACE_ID,
      lane: "gtm",
      system: "system prompt",
      messages: longHistory,
      tools: {},
      toolsContext: {},
    });
    const body = await response.text();
    expect(body).toContain("Okay.");

    expect(captured).toHaveLength(1);
    const options = captured[0];
    expect(options.streamRetries).toBe(2);
    expect(options.timeout).toEqual({ firstChunkMs: 15000 });
    expect(typeof options.onStepError).toBe("function");
    expect(typeof options.onStepEnd).toBe("function");
    expect(options.experimental_toolApprovalSecret).toEqual(expect.any(String));
    expect(
      (options.messages as Array<{ summary?: boolean }>).some(
        (message) => message.summary === true,
      ),
    ).toBe(true);

    const onStepError = options.onStepError as (event: unknown) => void;
    onStepError({
      provider: "neon",
      modelId: "deepseek-v4-1-flash-1017",
      stepNumber: 2,
      error: Object.assign(new Error("SECRET_MESSAGE_BODY"), {
        statusCode: 503,
      }),
    });
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const errorLog = JSON.stringify(errorSpy.mock.calls[0]);
    expect(errorLog).toContain("workspace-chat");
    expect(errorLog).toContain("neon");
    expect(errorLog).toContain("deepseek-v4-1-flash-1017");
    expect(errorLog).toContain("503");
    expect(errorLog).toContain("Error");
    expect(errorLog).not.toContain("SECRET_MESSAGE_BODY");

    expect(onTokenUsage).toHaveBeenCalledTimes(1);
    expect(onTokenUsage.mock.calls[0][0]).toMatchObject({
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
    });
    expect(infoSpy).toHaveBeenCalled();
    const infoLog = JSON.stringify(infoSpy.mock.calls);
    expect(infoLog).toContain("10");
    expect(infoLog).toContain("5");
    expect(infoLog).not.toContain("Question 0");
    expect(infoLog).not.toContain("Okay.");
  });
});
