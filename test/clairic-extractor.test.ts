import { describe, expect, it, vi } from "vitest";
import {
  compareClairicToDeterministic,
  extractDeterministicFields,
  extractWithClairic,
  normalizeQuantity,
  normalizeUnit,
  recomputeArithmetic,
  type ClairicAdapter,
  type ClairicExtractionRequest,
} from "@/lib/verification/clairic-extractor";
import type { EvidencePassage } from "@/lib/verification/claim-receipts";

/**
 * Issue #147 Clairic extraction slice. Offline by contract: the model adapter
 * is typed and injected; no provider/network call happens here. The extractor
 * must fail closed on malformed output, never invent missing fields, verify a
 * source span verbatim, normalize units and recompute arithmetic in code.
 */

const WS = "ws-a";
const passage: EvidencePassage = {
  passageId: "p1",
  workspaceId: WS,
  text: "Acme CLI v1.4 installs in 30 seconds on 2026-11-15.",
  canonicalUrl: "https://docs.acme.dev/cli/install",
  effectiveDate: "2026-11-15",
};

function adapterReturning(response: unknown): ClairicAdapter & {
  extract: ReturnType<typeof vi.fn>;
} {
  return { extract: vi.fn(async (_request: ClairicExtractionRequest) => response) };
}

describe("Clairic typed extraction adapter", () => {
  it("extracts entity, version, date, value, unit and a verbatim source span", async () => {
    const spanText = "30 seconds";
    const start = passage.text.indexOf(spanText);
    const adapter = adapterReturning({
      items: [
        {
          entity: "Acme CLI",
          version: "v1.4",
          date: "2026-11-15",
          value: 30,
          unit: "secs",
          sourceSpan: { passageId: "p1", start, end: start + spanText.length, text: spanText },
        },
      ],
    });

    const result = await extractWithClairic({ text: passage.text, passages: [passage], adapter });

    expect(result.status).toBe("ok");
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toEqual({
      entity: "Acme CLI",
      version: "1.4",
      date: "2026-11-15",
      value: 30,
      unit: "s",
      sourceSpan: {
        passageId: "p1",
        start,
        end: start + spanText.length,
        text: spanText,
      },
    });
    expect(adapter.extract).toHaveBeenCalledTimes(1);
    const request = adapter.extract.mock.calls[0][0] as ClairicExtractionRequest;
    expect(request.text).toBe(passage.text);
    expect(request.passages).toEqual([{ passageId: "p1", text: passage.text }]);
    expect(request.policy.trust).toBe("data-only");
  });

  it("keeps missing or malformed optional fields unknown instead of inventing them", async () => {
    const adapter = adapterReturning({
      items: [
        {
          entity: "Acme CLI",
          version: null,
          date: "not-a-date",
          value: "not-a-number",
          unit: "furlongs",
        },
      ],
    });
    const result = await extractWithClairic({ text: passage.text, passages: [passage], adapter });
    expect(result.status).toBe("ok");
    expect(result.items[0]).toEqual({ entity: "Acme CLI" });
    expect(result.items[0].version).toBeUndefined();
    expect(result.items[0].date).toBeUndefined();
    expect(result.items[0].value).toBeUndefined();
    expect(result.items[0].unit).toBeUndefined();
    expect(result.items[0].sourceSpan).toBeUndefined();
  });

  it("rejects invalid, out-of-range, mismatched and unauthorised source spans", async () => {
    const spanText = "30 seconds";
    const start = passage.text.indexOf(spanText);
    const cases = [
      { passageId: "p1", start: -1, end: 2 },
      { passageId: "p1", start: 0, end: 9999 },
      { passageId: "p1", start: 1.5, end: 4 },
      { passageId: "p1", start, end: start + spanText.length, text: "30 minutes" },
      { passageId: "p9", start: 0, end: 3, text: "Acme" },
      { passageId: "p1", start: start + spanText.length, end: start },
    ];
    for (const sourceSpan of cases) {
      const adapter = adapterReturning({ items: [{ entity: "Acme CLI", sourceSpan }] });
      const result = await extractWithClairic({ text: passage.text, passages: [passage], adapter });
      expect(result.status, JSON.stringify(sourceSpan)).toBe("abstained");
      expect(result.reason).toBe("invalid-source-span");
      expect(result.items).toEqual([]);
    }
  });

  it("normalizes unit aliases and converts compatible units in code", () => {
    expect(normalizeUnit("secs")).toBe("s");
    expect(normalizeUnit("MINUTES")).toBe("min");
    expect(normalizeUnit("GB")).toBe("GB");
    expect(normalizeUnit("furlongs")).toBeUndefined();
    expect(normalizeUnit(undefined)).toBeUndefined();
    expect(normalizeQuantity(0.5, "minutes")).toEqual({ value: 30, unit: "s" });
    expect(normalizeQuantity(2, "KB")).toEqual({ value: 2048, unit: "B" });
    expect(normalizeQuantity(99.9, "%")).toEqual({ value: 99.9, unit: "%" });
  });

  it("recomputes arithmetic in code instead of trusting the model's value", async () => {
    expect(recomputeArithmetic("2 * 500 MB")).toEqual({ value: 1000, unit: "MB" });
    expect(recomputeArithmetic("30 seconds * 2")).toEqual({ value: 60, unit: "s" });
    expect(recomputeArithmetic("1 min + 30 s")).toEqual({ value: 90, unit: "s" });
    expect(recomputeArithmetic("Acme CLI")).toBeUndefined();

    const spanText = "30 seconds × 2 = 60 seconds";
    const text = `Acme CLI installs in ${spanText}.`;
    const source: EvidencePassage = { ...passage, text };
    const start = text.indexOf("30 seconds × 2");
    const adapter = adapterReturning({
      items: [
        {
          entity: "Acme CLI",
          value: 999,
          unit: "seconds",
          sourceSpan: { passageId: "p1", start, end: start + "30 seconds × 2".length },
        },
      ],
    });
    const result = await extractWithClairic({ text, passages: [source], adapter });
    expect(result.status).toBe("ok");
    expect(result.items[0].value).toBe(60);
    expect(result.items[0].unit).toBe("s");
  });

  it("recomputes an arithmetic expression returned as the raw value", async () => {
    const adapter = adapterReturning({
      items: [{ entity: "Acme CLI", value: "2 * 15", unit: "seconds" }],
    });
    const result = await extractWithClairic({ text: passage.text, passages: [passage], adapter });
    expect(result.status).toBe("ok");
    expect(result.items[0]).toMatchObject({ value: 30, unit: "s" });
  });

  it("compares against deterministic extraction with normalized quantities", async () => {
    const deterministic = extractDeterministicFields(
      "Acme CLI v1.4 installs in 30 seconds on 2026-11-15.",
    );
    expect(deterministic).toMatchObject({
      entity: "Acme CLI",
      version: "1.4",
      date: "2026-11-15",
      value: 30,
      unit: "s",
    });

    const adapter = adapterReturning({
      items: [{ entity: "Acme CLI", version: "1.4", date: "2026-11-15", value: 0.5, unit: "minutes" }],
    });
    const extracted = await extractWithClairic({ text: passage.text, passages: [passage], adapter });
    const comparison = compareClairicToDeterministic(extracted.items[0], deterministic);
    expect(comparison).toEqual({ matches: true, missing: [], mismatches: [], coverage: 1 });

    const partial = compareClairicToDeterministic({ entity: "Acme CLI", value: 45 }, deterministic);
    expect(partial.matches).toBe(false);
    expect(partial.missing).toEqual(["version", "date", "unit"]);
    expect(partial.mismatches).toEqual([
      { field: "value", clairic: 45, deterministic: 30 },
    ]);
    expect(partial.coverage).toBeCloseTo(2 / 5);
  });

  it("abstains when the adapter is missing, throws, times out or is malformed", async () => {
    const unavailable = await extractWithClairic({ text: passage.text, passages: [passage] });
    expect(unavailable).toMatchObject({ status: "abstained", reason: "clairic-unavailable", items: [] });

    const throwing: ClairicAdapter = {
      extract: vi.fn(async () => {
        throw new Error("offline");
      }),
    };
    const errored = await extractWithClairic({ text: passage.text, passages: [passage], adapter: throwing });
    expect(errored).toMatchObject({ status: "abstained", reason: "clairic-error", items: [] });

    const pending: ClairicAdapter = { extract: vi.fn(() => new Promise(() => {})) };
    const timedOut = await extractWithClairic({
      text: passage.text,
      passages: [passage],
      adapter: pending,
      timeoutMs: 5,
    });
    expect(timedOut).toMatchObject({ status: "abstained", reason: "clairic-timeout", items: [] });

    for (const malformed of [null, {}, { items: "nope" }, { items: [null] }, { items: [{ sourceSpan: "p1" }] }]) {
      const malformedAdapter = adapterReturning(malformed);
      const result = await extractWithClairic({
        text: passage.text,
        passages: [passage],
        adapter: malformedAdapter,
      });
      expect(result, JSON.stringify(malformed)).toMatchObject({
        status: "abstained",
        reason: "clairic-malformed",
        items: [],
      });
    }
  });
});
