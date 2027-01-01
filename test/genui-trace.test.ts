import { describe, expect, it } from "vitest";

import { claimFromNumber, claimsFromCell, claimsFromText, collectToolNumbers, traceClaims } from "@/lib/genui/trace";

const tool = (output: unknown, state = "output-available") => ({ type: "tool-business_question", state, output });
const index = collectToolNumbers([
  tool({
    asOf: "2026-12-28",
    measures: [
      { label: "clicks", value: 12345, unit: "count", basis: "measured" },
      { label: "share", value: 0.42, unit: "percent", basis: "measured" },
      { label: "value", value: 120, unit: "usd", basis: "estimate" },
    ],
    series: [{ title: "Clicks", unit: "count", points: [{ label: "a", value: 30 }, { label: "b", value: 70 }] }],
    tables: [{ title: "t", columns: ["Query", "Estimated clicks lost"], rows: [["x", 77]] }],
    note: "Fell to 88 on 2026-11-03 see https://x.example/999 and 7f0b1c2d-1111-4222-8333-444455556666",
  }),
  tool({ value: 555 }, "input-available"),
  { type: "text", text: "31337" },
]);

const trace = (value: number, percent = false) => traceClaims(index, [claimFromNumber(value, percent)]);

describe("traceClaims", () => {
  it("accepts exact, rounded and percent-versus-ratio figures", () => {
    for (const value of [12345, 12300, 88, 30, 70]) expect(trace(value), String(value)).toBe("traced");
    expect(trace(42, true)).toBe("traced");
    expect(traceClaims(index, claimsFromText("about 12,345 clicks and 12.3k in total", "all"))).toBe("traced");
  });

  it("accepts sums and shares of listed values only", () => {
    expect(trace(100)).toBe("traced");
    expect(trace(30, true)).toBe("traced");
    expect(trace(101)).toBe("untraced");
  });

  it("flags numbers that are not in the tool results", () => {
    for (const value of [999, 555, 31337, 2026, 11, 7, 13000]) expect(trace(value), String(value)).toBe("untraced");
    expect(traceClaims(index, [claimFromNumber(88, false), claimFromNumber(64, false)])).toBe("untraced");
    expect(traceClaims([], [claimFromNumber(1, false)])).toBe("untraced");
    expect(traceClaims([], [])).toBe("traced");
  });

  it("marks estimate measures and estimate columns", () => {
    expect(trace(120)).toBe("estimate");
    expect(trace(77)).toBe("estimate");
  });

  it("checks only data-like numbers in prose", () => {
    expect(claimsFromText("Step 2: spend 10 minutes on GPT-4 in 2026", "marked")).toEqual([]);
    expect(claimsFromText("40% or $25 or 1,200", "marked")).toHaveLength(3);
    expect(claimsFromCell("Page about 5 things")).toEqual([]);
    expect(claimsFromCell("45%")).toHaveLength(1);
    expect(claimsFromCell(7)).toHaveLength(1);
  });

  it("survives malformed parts", () => {
    const loop: Record<string, unknown> = { n: 1 };
    loop.self = loop;
    for (const parts of [null, undefined, 5, [null, 3, "x", { type: 9 }], [tool(loop)], [tool(Array.from({ length: 100_000 }, (_, i) => i))]]) {
      expect(() => collectToolNumbers(parts)).not.toThrow();
    }
  });
});

describe("numbers that must not pass as the workspace's own", () => {
  const from = (type: string, output: unknown) => collectToolNumbers([{ type, state: "output-available", output }]);

  it("reads signed and approximate table cells", () => {
    for (const cell of ["+45", "~45", "about 87", "Roughly 12 clicks", "> 9"]) expect(claimsFromCell(cell), cell).toHaveLength(1);
    expect(claimsFromCell("Page about 5 things")).toEqual([]);
  });

  it("needs a written minus to be in the source too", () => {
    const source = from("tool-business_question", { up: 12, down: -30 });
    expect(traceClaims(source, claimsFromText("-12%", "all"))).toBe("untraced");
    expect(traceClaims(source, claimsFromText("-30", "all"))).toBe("traced");
    expect(traceClaims(source, claimsFromText("down 30", "all"))).toBe("traced");
  });

  it("does not take a count of 1 as proof of 100%", () => {
    expect(traceClaims(from("tool-business_question", { value: 1 }), [claimFromNumber(100, true)])).toBe("untraced");
  });

  it("keeps the estimate label when a measured number happens to be equal", () => {
    const both = from("tool-business_question", { measures: [{ value: 60, basis: "measured" }, { value: 60, basis: "estimate" }] });
    expect(traceClaims(both, [claimFromNumber(60, false)])).toBe("estimate");
  });

  it("calls numbers written by other people quoted, not measured", () => {
    const posts = from("tool-inbox_threads", { threads: [{ post: { root: "p", elements: { p: { props: { body: "We grew 300% to 4,500 users" } } } } }] });
    expect(traceClaims(posts, claimsFromText("300% and 4,500", "all"))).toBe("quoted");
    expect(traceClaims(from("tool-expert_guidance", { guidance: [{ quote: "40% more citations" }] }), [claimFromNumber(40, true)])).toBe("quoted");
    expect(traceClaims(from("tool-retrieve_workspace_knowledge", { passages: [{ text: "We have 4,200 users" }] }), [claimFromNumber(4200, false)])).toBe("quoted");
    const answers = from("tool-business_question", { tables: [{ title: "Latest brand answers", columns: ["Engine", "Answer"], rows: [["chatgpt", "Acme has 9,000 users"]] }] });
    expect(traceClaims(answers, [claimFromNumber(9000, false)])).toBe("quoted");
    expect(traceClaims([...answers, ...from("tool-business_question", { value: 9000 })], [claimFromNumber(9000, false)])).toBe("traced");
  });
});
