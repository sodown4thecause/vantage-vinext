# Privacy-safe evaluation traces

Design for issue #149. Workers Observability remains the primary diagnostics
surface and Neon remains the canonical store. This module is additive,
local-only and disabled by default: it adds no hosted service, no exporter, no
network call and no telemetry dependency to the Worker.

## Allowlist contract

`lib/eval/traces.ts` rebuilds every trace event from allowlisted fields only.
`parseTraceEvent` rejects unknown fields; the recorder's `sanitizeTraceEvent`
strips them so tracing cannot fail a request. The only permitted fields are:

| Field | Contract |
| --- | --- |
| `operationId` | Opaque operation token matching `^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$`. Never a thread id, workspace id, email or URL. Use `createOperationId()` or an irreversible per-operation token. |
| `stage` | One of `discovery`, `gate`, `retrieval`, `verification`, `brief`. |
| `surface` | Lower-case surface tag such as `worker`, `mcp`, `console`, `queue`, `cron`. |
| `modelVersion`, `promptVersion` | Short version tokens only. |
| `decisionCode`, `errorCode` | Short safe code tokens. Nested errors are reduced to a code/name token; messages, causes and metadata are never read into the event. |
| `retryCount` | Non-negative integer (bounded). Retry payloads are stripped. |
| `counts` | At most 32 safe-keyed non-negative integer counters (for example `candidates`, `retrieved`, `verified`). |
| `latencyMs`, `costUsd` | Finite non-negative numbers. |
| `reviewerOutcomes` | Aggregate non-negative integer counts restricted to the fixed outcome vocabulary (`total`, `scored`, `supported`, `narrowed`, `contradicted`, `unverified`, `abstained`, `preferred`, `critical`, `disagreements`, `falseSupported`). |

Never logged: thread text, URLs, identities, workspace secrets, evidence
excerpts, free-form feedback, prompts, error messages/stacks/causes/metadata
and retry request payloads. Nested error objects are accepted only to derive a
short safe `errorCode`; everything else on the error is ignored.

## Local sink and recorder

```ts
import {
  createMemoryTraceSink,
  createTraceRecorder,
  aggregateTraceEvents,
} from "@/lib/eval/traces";

const sink = createMemoryTraceSink({ maxEvents: 1000 });
const recorder = createTraceRecorder({ sink });

recorder.record({
  operationId: createOperationId(), // or an opaque per-operation token
  stage: "retrieval",
  surface: "worker",
  modelVersion: "model-2026-12",
  promptVersion: "prompt-v3",
  decisionCode: "retrieve_ok",
  counts: { candidates: 12, retrieved: 4 },
  latencyMs: 123,
  costUsd: 0.0021,
});

// Local, per-version aggregates only; no network or hosted service.
const summary = aggregateTraceEvents(sink.events());
```

- `createTraceRecorder()` with no sink is a local no-op. There is no exporter
  by default.
- `record()` is synchronous and never throws. Sink throws and rejected promises
  are swallowed and counted (`stats().sinkErrors`); async sinks are not awaited,
  so tracing cannot block the request.
- Duplicate `operationId` + `stage` records are idempotent: retries or replays
  are ignored rather than double-counting cost. Different stages under the same
  operation id are preserved.
- `createMemoryTraceSink` is bounded and returns defensive copies; `clear()`
  resets it.
- Tracing only reads the allowlisted fields. It does not mutate inputs or feed
  ranking; ranking behaviour is unchanged.

## Timeout, failure and retry behaviour

A timeout or failure is represented with a safe `decisionCode` (for example
`timeout` or `provider_error`) plus an optional safe `errorCode`; latency and
cost are still recorded. A retry that reuses the same `operationId` and `stage`
is a duplicate and does not add a second event or cost. If the caller needs
attempt visibility, record `retryCount` on the accepted event or `counts`.
Nested `cause`, `metadata`, `request`, `retries` and free-form error strings are
discarded; sentinel-PII tests cover this across nested errors and retries.

## Experiment version comparison

`aggregateTraceEvents(events)` dedupes defensively and groups by
`<modelVersion>/<promptVersion>` (unknown values become `unknown`). Each version
aggregate has operation/event counts, latency, cost, error/timeout counts,
decision-code counts, summed counters, summed reviewer outcomes and per-stage
breakdowns. `compareVersionAggregates(baseline, candidate)` computes local
deltas (candidate minus baseline) from those aggregates only. Use this for the
brief experiment and regression diagnosis instead of a hosted backend.

## Langfuse-compatible mapping (offline only)

`toLangfuseBatch(events, { timestamp })` maps allowlisted events to the
Langfuse ingestion batch shape (`trace-create` per operation plus `span-create`
per operation/stage) using deterministic 32-hex ids, metadata and error level.
The committed fixture at `test/fixtures/eval/langfuse-mapping.json` pins the
mapping and uses synthetic sentinel inputs.

- Automatic input/output capture is disabled: `LANGFUSE_CAPTURE_POLICY` is
  `{ automaticInputOutputCapture: false, input: false, output: false }`.
- The mapper never emits `input` or `output` keys, never makes a network call
  and never imports an SDK.
- No exporter is enabled by default or wired into the Worker. Mapping output is
  a fixture/inspection payload only.

## Does Langfuse add value over existing diagnostics?

Not enough to enable it now. For this issue's goal — explaining a quality
regression without exposing conversation text — allowlisted local traces plus
Workers Observability (operation IDs, surface tags, stage latency/cost/error)
and Neon canonical records cover the needed diagnosis. Langfuse (or Phoenix as
an alternative) could add value later for visual multi-stage trace trees,
experiment comparison dashboards and masking workflows if prompt variants and
review volume grow; at current scale that convenience is outweighed by a new
hosted data path, account/service setup, data-use terms, retention policy,
pricing and configuration review. Keep the mapper/fixture offline until a
separate, explicit approval covers all of those items.

## Approval gate before any exporter

Enabling any exporter (Langfuse, Phoenix or another service) requires separate
explicit approval that records:

1. the service and endpoint, plus an account/provisioning decision;
2. data terms and processing locations;
3. retention period and deletion behaviour;
4. pricing/usage caps and spend approval;
5. the exact configuration and allowlist re-review;
6. confirmation that automatic input/output capture stays disabled and no
   conversation, URL, identity, secret, evidence, feedback or prompt leaves
   the Worker.

This document and the offline fixture are not approval to enable a service.
