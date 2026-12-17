import { describe, expect, it } from "vitest";

import {
  LANGFUSE_CAPTURE_POLICY,
  REVIEWER_OUTCOME_KEYS,
  TRACE_STAGES,
  TraceValidationError,
  aggregateTraceEvents,
  compareVersionAggregates,
  createMemoryTraceSink,
  createOperationId,
  createTraceRecorder,
  parseTraceEvent,
  sanitizeTraceEvent,
  toLangfuseBatch,
  type TraceEvent,
} from "@/lib/eval/traces";

/**
 * Issue #149: privacy-safe evaluation traces.
 *
 * The trace surface is an allowlist, not a redaction filter: only opaque
 * operation IDs, stages, surface tags, versions, decision codes, numeric
 * counts/latency/cost and aggregate reviewer outcomes can cross the boundary.
 * Everything else (threads, URLs, identities, workspace secrets, evidence,
 * free-form feedback, prompts, nested error text/metadata, retry payloads) is
 * stripped. The only sink in this module is local memory and the Langfuse
 * mapping is an offline fixture/function: no exporter is enabled by default
 * and no telemetry dependency is added to the Worker.
 */

const SENTINELS = {
  threadText: "THREAD-TEXT-SENTINEL-4a71",
  url: "https://example.invalid/thread/secret-9c2e?token=sentinel",
  identity: "alice@example.invalid",
  workspaceSecret: "sk_live_WORKSPACE-SECRET-SENTINEL-7d3f",
  evidence: "EVIDENCE-QUOTE-SENTINEL-2b6a",
  feedback: "FREE-FORM-FEEDBACK-SENTINEL-8e4c",
  prompt: "SYSTEM-PROMPT-SENTINEL-6f90",
  errorMessage: "ERROR-MESSAGE-SENTINEL-1c55",
  errorCause: "ERROR-CAUSE-SENTINEL-9d22",
  errorMetadata: "ERROR-METADATA-SENTINEL-3e88",
  retryPayload: "RETRY-PAYLOAD-SENTINEL-5a17",
} as const;

const ALL_SENTINELS: string[] = Object.values(SENTINELS);

const BASE = {
  operationId: "op_7f3a9c2e14b6d801",
  stage: "retrieval",
  surface: "worker",
  modelVersion: "model-2026-12",
  promptVersion: "prompt-v3",
  decisionCode: "retrieve_ok",
  counts: { candidates: 12, retrieved: 4 },
  latencyMs: 123.5,
  costUsd: 0.0021,
  reviewerOutcomes: { total: 8, scored: 6, supported: 4, contradicted: 1 },
} as const;

function collectKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, keys);
  } else if (value && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      keys.add(key);
      collectKeys(nested, keys);
    }
  }
  return keys;
}

function expectNoSentinels(value: unknown) {
  const serialized = JSON.stringify(value);
  for (const sentinel of ALL_SENTINELS) {
    expect(serialized).not.toContain(sentinel);
  }
}

describe("trace allowlist schema", () => {
  it("accepts the allowlisted fields for every stage and nothing else", () => {
    for (const stage of TRACE_STAGES) {
      const event = parseTraceEvent({ ...BASE, stage });
      expect(event).toEqual({ ...BASE, stage });
      expect(Object.keys(event).sort()).toEqual(
        [
          "costUsd",
          "counts",
          "decisionCode",
          "latencyMs",
          "modelVersion",
          "operationId",
          "promptVersion",
          "reviewerOutcomes",
          "stage",
          "surface",
        ].sort(),
      );
    }
    expect([...TRACE_STAGES]).toEqual([
      "discovery",
      "gate",
      "retrieval",
      "verification",
      "brief",
    ]);
  });

  it("strips unknown fields and every forbidden sentinel", () => {
    const draft = {
      ...BASE,
      threadText: SENTINELS.threadText,
      url: SENTINELS.url,
      identity: SENTINELS.identity,
      workspaceSecret: SENTINELS.workspaceSecret,
      evidence: SENTINELS.evidence,
      feedback: SENTINELS.feedback,
      prompt: SENTINELS.prompt,
      nested: { threadText: SENTINELS.threadText, error: { message: SENTINELS.errorMessage } },
    };

    const event = sanitizeTraceEvent(draft);
    expect(event).toEqual(BASE);
    expectNoSentinels(event);
    expect(Object.keys(event!).sort()).toEqual(Object.keys(BASE).sort());

    expect(() => parseTraceEvent(draft)).toThrow(TraceValidationError);
    expect(() => parseTraceEvent(draft)).toThrow(/unknown field/i);
  });

  it("rejects non-opaque operation IDs, URLs and identities", () => {
    for (const operationId of [
      "",
      "short",
      "thread:12345",
      "https://example.invalid/thread/1",
      "alice@example.invalid",
      "thread text with spaces",
      "a".repeat(129),
    ]) {
      expect(sanitizeTraceEvent({ ...BASE, operationId })).toBeNull();
      expect(() => parseTraceEvent({ ...BASE, operationId })).toThrow(TraceValidationError);
    }

    expect(createOperationId()).toMatch(/^op_[0-9a-f]{16,}$/);
    expect(createOperationId()).not.toBe(createOperationId());
  });

  it("rejects invalid stages, surfaces, versions and decision codes", () => {
    for (const event of [
      { ...BASE, stage: "ranking" },
      { ...BASE, stage: SENTINELS.feedback },
      { ...BASE, surface: "https://example.invalid/surface" },
      { ...BASE, surface: "alice@example.invalid" },
      { ...BASE, modelVersion: SENTINELS.prompt },
      { ...BASE, promptVersion: SENTINELS.prompt },
      { ...BASE, decisionCode: "contains free form text" },
      { ...BASE, decisionCode: SENTINELS.feedback },
      { ...BASE, latencyMs: -1 },
      { ...BASE, latencyMs: Number.NaN },
      { ...BASE, costUsd: -0.01 },
      { ...BASE, costUsd: Number.POSITIVE_INFINITY },
      { ...BASE, retryCount: -1 },
      { ...BASE, retryCount: 1.5 },
      { ...BASE, counts: { candidates: -1 } },
      { ...BASE, counts: { candidates: 1.2 } },
      { ...BASE, counts: { [SENTINELS.identity]: 1 } },
      { ...BASE, reviewerOutcomes: { [SENTINELS.feedback]: 1 } },
    ]) {
      expect(() => parseTraceEvent(event)).toThrow(TraceValidationError);
    }

    expect(sanitizeTraceEvent({ ...BASE, stage: "ranking" })).toBeNull();
    expect(sanitizeTraceEvent({ ...BASE, surface: "https://example.invalid" })).toBeNull();
    // Optional invalid values are dropped rather than failing the whole event.
    const stripped = sanitizeTraceEvent({
      ...BASE,
      modelVersion: SENTINELS.prompt,
      promptVersion: SENTINELS.url,
      decisionCode: "not a code",
      counts: { candidates: 3, [SENTINELS.identity]: 9, bad: -2 },
      reviewerOutcomes: { total: 4, [SENTINELS.feedback]: 2, supported: 1.5 },
    });
    expect(stripped).toEqual({
      operationId: BASE.operationId,
      stage: BASE.stage,
      surface: BASE.surface,
      latencyMs: BASE.latencyMs,
      costUsd: BASE.costUsd,
      counts: { candidates: 3 },
      reviewerOutcomes: { total: 4 },
    });
    expectNoSentinels(stripped);
  });

  it("keeps reviewer outcome keys aggregate and allowlisted", () => {
    expect([...REVIEWER_OUTCOME_KEYS]).toEqual(
      expect.arrayContaining([
        "total",
        "scored",
        "supported",
        "narrowed",
        "contradicted",
        "unverified",
        "preferred",
        "critical",
      ]),
    );
    const stripped = sanitizeTraceEvent({ ...BASE, reviewerOutcomes: "free form" });
    expect(stripped).not.toBeNull();
    expect("reviewerOutcomes" in stripped!).toBe(false);
    expect(stripped).toEqual({
      operationId: BASE.operationId,
      stage: BASE.stage,
      surface: BASE.surface,
      modelVersion: BASE.modelVersion,
      promptVersion: BASE.promptVersion,
      decisionCode: BASE.decisionCode,
      counts: BASE.counts,
      latencyMs: BASE.latencyMs,
      costUsd: BASE.costUsd,
    });
  });
});

describe("nested error and retry redaction", () => {
  it("reduces nested errors to a safe code and strips message, cause and metadata", () => {
    const error = {
      name: "ProviderTimeoutError",
      code: "provider_timeout",
      message: SENTINELS.errorMessage,
      stack: `Error: ${SENTINELS.errorMessage}\n    at trace.ts:1:1`,
      metadata: { threadText: SENTINELS.threadText, url: SENTINELS.url },
      cause: {
        name: "FetchError",
        code: SENTINELS.errorCause,
        message: SENTINELS.errorCause,
        cause: { metadata: { evidence: SENTINELS.errorMetadata } },
      },
      request: { prompt: SENTINELS.prompt, headers: { authorization: SENTINELS.workspaceSecret } },
    };

    const event = sanitizeTraceEvent({
      ...BASE,
      decisionCode: "timeout",
      error,
      retries: [{ attempt: 1, error: { message: SENTINELS.retryPayload, cause: error } }],
    });

    expect(event).toEqual({
      operationId: BASE.operationId,
      stage: BASE.stage,
      surface: BASE.surface,
      modelVersion: BASE.modelVersion,
      promptVersion: BASE.promptVersion,
      decisionCode: "timeout",
      errorCode: "provider_timeout",
      counts: BASE.counts,
      latencyMs: BASE.latencyMs,
      costUsd: BASE.costUsd,
      reviewerOutcomes: BASE.reviewerOutcomes,
    });
    expectNoSentinels(event);
  });

  it("falls back to a safe error code and never copies free-form error strings", () => {
    const unsafe = sanitizeTraceEvent({
      ...BASE,
      error: { name: "Error", message: SENTINELS.errorMessage, code: SENTINELS.errorCause },
    });
    expect(unsafe?.errorCode).toBe("error");
    expectNoSentinels(unsafe);

    const plainString = sanitizeTraceEvent({
      ...BASE,
      error: `${SENTINELS.feedback} https://example.invalid`,
    });
    expect(plainString?.errorCode).toBe("error");
    expectNoSentinels(plainString);

    const safeName = sanitizeTraceEvent({
      ...BASE,
      error: new TypeError(`boom ${SENTINELS.threadText}`),
    });
    expect(safeName?.errorCode).toBe("typeerror");
    expectNoSentinels(safeName);
  });

  it("keeps retry counts numeric and strips nested retry payloads", () => {
    const event = sanitizeTraceEvent({
      ...BASE,
      retryCount: 2,
      retries: [
        { error: { message: SENTINELS.retryPayload, metadata: { identity: SENTINELS.identity } } },
        { body: SENTINELS.evidence },
      ],
    });
    expect(event).toEqual({ ...BASE, retryCount: 2 });
    expectNoSentinels(event);
  });
});

describe("local memory sink and recorder", () => {
  it("records all five stages for an operation and dedupes duplicate operation IDs", () => {
    const sink = createMemoryTraceSink();
    const recorder = createTraceRecorder({ sink });

    for (const stage of TRACE_STAGES) {
      expect(recorder.record({ ...BASE, stage, costUsd: 0.01 })).toBe(true);
    }
    // Retry of the same operation+stage must not create a second event or cost.
    expect(recorder.record({ ...BASE, stage: "discovery", costUsd: 0.5 })).toBe(false);
    expect(recorder.record({ ...BASE, stage: "discovery", retryCount: 1 })).toBe(false);

    expect(sink.events()).toHaveLength(5);
    expect(sink.events().map((event) => event.stage)).toEqual([...TRACE_STAGES]);
    expect(recorder.stats()).toEqual({
      accepted: 5,
      dropped: 0,
      duplicates: 2,
      sinkErrors: 0,
    });

    const aggregate = aggregateTraceEvents(sink.events());
    expect(aggregate.events).toBe(5);
    expect(aggregate.operations).toBe(1);
    expect(aggregate.totalCostUsd).toBeCloseTo(0.05, 12);
  });

  it("records timeout and failure outcomes without blocking and without double counting", () => {
    const sink = createMemoryTraceSink();
    const recorder = createTraceRecorder({ sink });

    const timeout = {
      ...BASE,
      operationId: "op_timeout_00000001",
      stage: "verification",
      decisionCode: "timeout",
      latencyMs: 30_000,
      costUsd: 0.0125,
      error: {
        name: "TimeoutError",
        message: SENTINELS.errorMessage,
        cause: { message: SENTINELS.errorCause, metadata: { url: SENTINELS.url } },
      },
    };
    const failure = {
      ...BASE,
      operationId: "op_failure_00000002",
      stage: "brief",
      decisionCode: "provider_error",
      latencyMs: 420,
      costUsd: 0.003,
      error: { code: "provider_500", message: SENTINELS.errorMessage },
    };

    expect(recorder.record(timeout)).toBe(true);
    // Retry/timeout replay with the same operation ID is ignored as duplicate.
    expect(recorder.record({ ...timeout, costUsd: 0.0125 })).toBe(false);
    expect(recorder.record(failure)).toBe(true);
    expect(recorder.record({ ...failure, costUsd: 0.003 })).toBe(false);

    expect(sink.events()).toHaveLength(2);
    expect(sink.events()[0]).toMatchObject({
      decisionCode: "timeout",
      errorCode: "timeouterror",
      latencyMs: 30_000,
    });
    expectNoSentinels(sink.events());

    const aggregate = aggregateTraceEvents(sink.events());
    expect(aggregate.totalCostUsd).toBeCloseTo(0.0155, 12);
    expect(aggregate.totalLatencyMs).toBe(30_420);
    expect(aggregate.versions["model-2026-12/prompt-v3"]?.timeoutEvents).toBe(1);
    expect(aggregate.versions["model-2026-12/prompt-v3"]?.errorEvents).toBe(2);
  });

  it("never blocks or throws when a sink fails synchronously or asynchronously", async () => {
    let asyncAttempted = false;
    const throwingSink = {
      record() {
        throw new Error(`sink failed ${SENTINELS.errorMessage}`);
      },
    };
    const throwingRecorder = createTraceRecorder({ sink: throwingSink });
    expect(() => throwingRecorder.record(BASE)).not.toThrow();
    expect(throwingRecorder.record(BASE)).toBe(false); // duplicate after accepted attempt
    expect(throwingRecorder.stats().sinkErrors).toBe(1);

    const rejectingSink = {
      record() {
        asyncAttempted = true;
        return Promise.reject(new Error(`async sink failed ${SENTINELS.errorMessage}`));
      },
    };
    const rejectingRecorder = createTraceRecorder({ sink: rejectingSink });
    expect(rejectingRecorder.record(BASE)).toBe(true);
    expect(asyncAttempted).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(rejectingRecorder.stats().sinkErrors).toBe(1);

    const pendingSink = { record: () => new Promise<void>(() => {}) };
    const pendingRecorder = createTraceRecorder({ sink: pendingSink });
    const started = performance.now();
    expect(pendingRecorder.record(BASE)).toBe(true);
    expect(performance.now() - started).toBeLessThan(50);
  });

  it("does not mutate the caller's draft or nested input", () => {
    const error = Object.freeze({
      code: "provider_error",
      message: SENTINELS.errorMessage,
      nested: Object.freeze({ prompt: SENTINELS.prompt }),
    });
    const draft = Object.freeze({
      ...BASE,
      error,
      threadText: SENTINELS.threadText,
    });
    const sink = createMemoryTraceSink();
    const recorder = createTraceRecorder({ sink });

    expect(recorder.record(draft)).toBe(true);
    expect(JSON.stringify(draft)).toContain(SENTINELS.threadText);
    expect(JSON.stringify(draft)).toContain(SENTINELS.errorMessage);
    expectNoSentinels(sink.events());
  });

  it("is disabled by default with no sink and never exports", () => {
    const recorder = createTraceRecorder();
    expect(recorder.record(BASE)).toBe(false);
    expect(recorder.stats()).toEqual({ accepted: 0, dropped: 1, duplicates: 0, sinkErrors: 0 });
  });

  it("bounds the local in-memory ring and reports overflow", () => {
    const sink = createMemoryTraceSink({ maxEvents: 2 });
    sink.record(parseTraceEvent({ ...BASE, operationId: "op_0000000000000001" }));
    sink.record(parseTraceEvent({ ...BASE, operationId: "op_0000000000000002" }));
    sink.record(parseTraceEvent({ ...BASE, operationId: "op_0000000000000003" }));
    expect(sink.events().map((event) => event.operationId)).toEqual([
      "op_0000000000000001",
      "op_0000000000000002",
    ]);
    expect(sink.dropped()).toBe(1);
    sink.clear();
    expect(sink.events()).toEqual([]);
    expect(sink.dropped()).toBe(0);
  });
});

describe("local aggregates and experiment version comparison", () => {
  it("groups events by model/prompt version without double counting duplicates", () => {
    const events: TraceEvent[] = [
      parseTraceEvent({
        ...BASE,
        operationId: "op_baseline_00000001",
        stage: "discovery",
        modelVersion: "baseline",
        promptVersion: "prompt-v1",
        latencyMs: 100,
        costUsd: 0.01,
        decisionCode: "surface",
        reviewerOutcomes: { total: 4, scored: 4, preferred: 1 },
      }),
      parseTraceEvent({
        ...BASE,
        operationId: "op_baseline_00000001",
        stage: "brief",
        modelVersion: "baseline",
        promptVersion: "prompt-v1",
        latencyMs: 200,
        costUsd: 0.02,
        decisionCode: "brief_ok",
        reviewerOutcomes: { total: 4, scored: 4, preferred: 1 },
      }),
      // Defensive dedupe even if the same event is passed twice directly.
      parseTraceEvent({
        ...BASE,
        operationId: "op_baseline_00000001",
        stage: "brief",
        modelVersion: "baseline",
        promptVersion: "prompt-v1",
        latencyMs: 200,
        costUsd: 0.02,
        decisionCode: "brief_ok",
        reviewerOutcomes: { total: 4, scored: 4, preferred: 1 },
      }),
      parseTraceEvent({
        ...BASE,
        operationId: "op_candidate_0000002",
        stage: "discovery",
        modelVersion: "candidate",
        promptVersion: "prompt-v2",
        latencyMs: 80,
        costUsd: 0.015,
        decisionCode: "surface",
        reviewerOutcomes: { total: 4, scored: 4, preferred: 3 },
      }),
      parseTraceEvent({
        ...BASE,
        operationId: "op_candidate_0000002",
        stage: "brief",
        modelVersion: "candidate",
        promptVersion: "prompt-v2",
        latencyMs: 150,
        costUsd: 0.025,
        decisionCode: "brief_ok",
        reviewerOutcomes: { total: 4, scored: 4, preferred: 3 },
      }),
    ];

    const aggregate = aggregateTraceEvents(events);
    expect(aggregate.events).toBe(4);
    expect(aggregate.operations).toBe(2);
    expect(aggregate.duplicatesRemoved).toBe(1);
    expect(aggregate.totalCostUsd).toBeCloseTo(0.07, 12);
    expect(aggregate.totalLatencyMs).toBe(530);

    const baseline = aggregate.versions["baseline/prompt-v1"]!;
    const candidate = aggregate.versions["candidate/prompt-v2"]!;
    expect(baseline.events).toBe(2);
    expect(baseline.operations).toBe(1);
    expect(baseline.costUsd).toBeCloseTo(0.03, 12);
    expect(baseline.latencyMs).toBe(300);
    expect(baseline.stages.brief?.costUsd).toBeCloseTo(0.02, 12);
    expect(baseline.reviewerOutcomes).toEqual({ total: 8, scored: 8, preferred: 2 });
    expect(candidate.events).toBe(2);
    expect(candidate.costUsd).toBeCloseTo(0.04, 12);
    expect(candidate.latencyMs).toBe(230);
    expect(candidate.reviewerOutcomes.preferred).toBe(6);

    const comparison = compareVersionAggregates(baseline, candidate);
    expect(comparison).toEqual({
      costUsd: expect.closeTo(0.01, 12),
      latencyMs: -70,
      errorEvents: 0,
      timeoutEvents: 0,
      reviewerOutcomes: expect.objectContaining({ preferred: 4, total: 0, scored: 0 }),
    });
  });

  it("does not change ranking or touch external candidate data", () => {
    const candidates = [
      { id: "a", score: 0.4 },
      { id: "b", score: 0.9 },
      { id: "c", score: 0.7 },
    ];
    const rank = (rows: typeof candidates) => [...rows].sort((x, y) => y.score - x.score);
    const before = rank(candidates).map((row) => row.id);
    const snapshot = JSON.stringify(candidates);

    const sink = createMemoryTraceSink();
    const recorder = createTraceRecorder({ sink });
    recorder.record({
      ...BASE,
      stage: "gate",
      decisionCode: "surface",
      ranking: before,
      candidateRows: candidates,
    });
    const after = rank(candidates).map((row) => row.id);

    expect(after).toEqual(before);
    expect(after).toEqual(["b", "c", "a"]);
    expect(JSON.stringify(candidates)).toBe(snapshot);
    expect(collectKeys(sink.events()).has("ranking")).toBe(false);
    expect(collectKeys(sink.events()).has("candidateRows")).toBe(false);
  });
});

describe("Langfuse-compatible offline mapping", () => {
  const timestamp = "2026-12-01T00:00:00.000Z";

  it("maps allowlisted events to an ingestion batch with input/output capture disabled", () => {
    const event = parseTraceEvent({
      ...BASE,
      operationId: "op_langfuse_0000001",
      stage: "verification",
      decisionCode: "contradicted",
      latencyMs: 250,
      costUsd: 0.004,
    });
    const sink = createMemoryTraceSink();
    createTraceRecorder({ sink }).record({
      ...event,
      error: { code: "provider_error", message: SENTINELS.errorMessage },
      prompt: SENTINELS.prompt,
      threadText: SENTINELS.threadText,
    });

    const batch = toLangfuseBatch(sink.events(), { timestamp });
    expect(batch.batch).toHaveLength(2);
    expect(batch.batch.map((item) => item.type)).toEqual(["trace-create", "span-create"]);
    expect(batch.batch[0]?.body).toMatchObject({
      id: expect.stringMatching(/^[0-9a-f]{32}$/),
      name: expect.stringContaining("worker"),
      metadata: expect.objectContaining({ operationId: event.operationId }),
    });
    expect(batch.batch[1]?.body).toMatchObject({
      id: expect.stringMatching(/^[0-9a-f]{32}$/),
      traceId: batch.batch[0]?.body.id,
      name: "verification",
      startTime: timestamp,
      endTime: "2026-12-01T00:00:00.250Z",
      level: "ERROR",
      metadata: expect.objectContaining({
        operationId: event.operationId,
        stage: "verification",
        surface: "worker",
        decisionCode: "contradicted",
        errorCode: "provider_error",
        latencyMs: 250,
        costUsd: 0.004,
      }),
    });

    const keys = collectKeys(batch);
    expect(keys.has("input")).toBe(false);
    expect(keys.has("output")).toBe(false);
    expect(keys.has("prompt")).toBe(false);
    expect(keys.has("threadText")).toBe(false);
    expect(LANGFUSE_CAPTURE_POLICY).toEqual({
      automaticInputOutputCapture: false,
      input: false,
      output: false,
    });
    expectNoSentinels(batch);
  });

  it("sanitizes unvalidated events, dedupes operation IDs and maps timeout as error level", () => {
    const raw = [
      {
        ...BASE,
        operationId: "op_raw_0000000000001",
        stage: "discovery",
        decisionCode: "timeout",
        latencyMs: 5000,
        error: { name: "TimeoutError", message: SENTINELS.errorMessage },
        prompt: SENTINELS.prompt,
      },
      {
        ...BASE,
        operationId: "op_raw_0000000000001",
        stage: "discovery",
        decisionCode: "timeout",
        latencyMs: 5000,
      },
      {
        ...BASE,
        operationId: "op_raw_0000000000002",
        stage: "brief",
        decisionCode: "brief_ok",
        latencyMs: 10,
        costUsd: 0,
      },
    ];

    const batch = toLangfuseBatch(raw, { timestamp });
    // One trace per operation (2) plus one span per unique operation+stage (2).
    expect(batch.batch).toHaveLength(4);
    expect(batch.batch.filter((item) => item.type === "trace-create")).toHaveLength(2);
    const spans = batch.batch.flatMap((item) =>
      item.type === "span-create" ? [item] : [],
    );
    expect(spans).toHaveLength(2);
    const timeoutSpan = spans.find((item) => item.body.name === "discovery");
    expect(timeoutSpan?.body.level).toBe("ERROR");
    expect(timeoutSpan?.body.metadata).toMatchObject({
      decisionCode: "timeout",
      errorCode: "timeouterror",
      latencyMs: 5000,
    });
    expectNoSentinels(batch);
  });

  it("matches the committed Langfuse-compatible mapping fixture", async () => {
    const { default: fixture } = await import("./fixtures/eval/langfuse-mapping.json");
    const batch = toLangfuseBatch(fixture.events, { timestamp: fixture.timestamp });
    expect(batch).toEqual(fixture.expected);
  });
});
