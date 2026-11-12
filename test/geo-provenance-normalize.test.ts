import { describe, expect, it } from "vitest";
import { capRawAnswer, normalizeObservation, promptKey } from "@/lib/geo/provenance";

describe("geo provenance normalize", () => {
  it("builds a stable prompt key and caps oversized answers", () => {
    expect(promptKey("  Best devtool  ")).toBe(promptKey("best devtool"));
    const capped = capRawAnswer("x".repeat(10), 4);
    expect(capped.text.length).toBe(4);
    expect(capped.truncated).toBe(true);
  });

  it("tolerates missing answer/citations", () => {
    const out = normalizeObservation({ engine: "perplexity" });
    expect(out.observation.engine).toBe("perplexity");
    expect(out.observation.accessMode).toBe("unknown");
    expect(out.citations).toEqual([]);
  });

  it("maps citation fields defensively and never invents unknown engines", () => {
    const out = normalizeObservation({
      accessMode: "scraped_ui",
      status: "not-a-status",
      citations: [
        { url: "https://example.test/a", title: "A", position: 2 },
        { nonsense: true },
      ],
    });
    expect(out.observation.engine).toBe("unknown");
    expect(out.observation.status).toBe("ok");
    expect(out.citations).toHaveLength(2);
    expect(out.citations[0]).toMatchObject({
      url: "https://example.test/a",
      domain: "example.test",
      title: "A",
      position: 2,
    });
    expect(out.citations[1]).toMatchObject({ url: null, domain: null });
  });
});
