import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { GenUiContext, type GenUiState } from "@/components/genui/context";
import { Prose } from "@/components/genui/prose";
import { VisualBlock } from "@/components/genui/visual";
import { analyzeVisual } from "@/lib/genui/analyze";
import { visualRegistry } from "@/lib/genui/library";
import { splitMessage } from "@/lib/genui/segments";
import { visualCatalog, visualSystemPrompt } from "@/lib/genui/spec";
import { collectToolNumbers } from "@/lib/genui/trace";

const WS = "11111111-1111-4111-8111-111111111111";
const state = (over: Partial<GenUiState> = {}): GenUiState => ({ index: [], streaming: false, workspaceId: WS, ...over });
const draw = (code: string, over: Partial<GenUiState> = {}) =>
  renderToStaticMarkup(
    createElement(GenUiContext.Provider, { value: state(over) }, createElement(VisualBlock, { code, streaming: over.streaming ?? false })),
  );

type El = Record<string, unknown>;
const el = (type: string, props: unknown = {}, children?: unknown): El => ({ type, props, ...(children ? { children } : {}) });
/** The patch lines a model writes: the root key, then one line per element. */
const program = (elements: Record<string, El>, root = Object.keys(elements)[0]) =>
  [{ op: "add", path: "/root", value: root }, ...Object.entries(elements).map(([key, value]) => ({ op: "add", path: `/elements/${key}`, value }))]
    .map((patch) => JSON.stringify(patch)).join("\n");
const page = (...items: El[]) =>
  program({ root: el("Stack", {}, items.map((_, i) => `e${i}`)), ...Object.fromEntries(items.map((item, i) => [`e${i}`, item])) });
const one = (type: string, props: unknown) => draw(page(el(type, props)));
const FAILED = "This chart couldn&#x27;t be drawn";
const PARTIAL = "Part of this chart couldn&#x27;t be drawn";

describe("catalog and registry", () => {
  const names = Object.keys(visualCatalog.data.components);

  it("draw the same components", () => {
    expect(Object.keys(visualRegistry).sort()).toEqual([...names].sort());
  });

  it("writes a prompt with every component and no state, actions, approvals or sample data", () => {
    const prompt = visualSystemPrompt();
    for (const name of names) expect(prompt).toContain(`- ${name}: {`);
    expect(prompt).toContain("```spec");
    expect(prompt).not.toMatch(/\$state|setState|repeat|ApprovalCard|sample data|openui/i);
    expect(prompt).not.toMatch(/"value":\d/);
    expect(names).not.toContain("ApprovalCard");
    expect(prompt.length).toBeLessThan(6000);
  });

  it("shows the model an example that draws in full", () => {
    const example = /```spec\n([\s\S]*?)\n```/.exec(visualSystemPrompt())![1];
    expect(analyzeVisual(example).verdict).toBe("ok");
  });
});

describe("components", () => {
  it("draws every component", () => {
    const html = draw(program({
      root: el("Stack", {}, ["s", "st", "row", "bar", "line", "share", "table", "src", "cmp", "steps", "call", "gap"]),
      s: el("Section", { title: "Overview" }, ["t"]),
      t: el("Text", { text: "Hello there" }),
      st: el("Stat", { label: "Clicks", value: 1234, unit: "count", change: -5 }),
      row: el("StatRow", {}, ["a", "b"]),
      a: el("Stat", { label: "Share", value: 42, unit: "percent" }),
      b: el("Stat", { label: "Value", value: 12, unit: "usd" }),
      bar: el("BarChart", { title: "By engine", labels: ["chatgpt", "perplexity"], values: [50, 20], unit: "percent" }),
      line: el("LineChart", { title: "Clicks over time", labels: ["Nov", "Dec"], values: [104, 60], unit: "count" }),
      share: el("ShareBar", { title: "Replies", labels: ["used", "edited"], values: [1, 2], unit: "count" }),
      table: el("Table", { title: "Queries", columns: ["Query", "Clicks"], rows: [["best tool", 100]] }),
      src: el("SourceList", { sources: [{ domain: "reddit.com", count: 3, control: "influence" }] }),
      cmp: el("CompareCards", { title: "Options", cards: [{ title: "Reply", value: "Public", points: ["Visible"] }] }),
      steps: el("Steps", { title: "Plan", steps: ["Connect data", "Publish proof"] }),
      call: el("Callout", { tone: "warning", title: "Careful", text: "Small sample" }),
      gap: el("DataGap", { missing: "Search data", fix: "Connect it", action: "connect_search_console" }),
    }));
    for (const text of ["Overview", "Hello there", "1,234", "-5", "42%", "$12", "By engine", "Clicks over time", "edited", "best tool", "reddit.com", "You can take part", "Public", "Publish proof", "Small sample"]) {
      expect(html, text).toContain(text);
    }
    expect(html).toContain('role="img"');
    expect(html).toContain(`href="/workspace/seo/google-search-console?workspaceId=${WS}"`);
    expect(html).not.toContain("be drawn");
  });

  it("offers a fixed prompt button for gaps without an in-app page", () => {
    expect(one("DataGap", { missing: "AI", fix: "Run it", action: "run_ai_check" })).toContain("<button");
    expect(one("DataGap", { missing: "Nothing", fix: "Wait", action: "none" })).not.toContain("<button");
  });

  it("handles empty, one point, zero, negative, huge and long values", () => {
    const cases: [string[], number[]][] = [[[], []], [["a"], [5]], [["a", "b"], [0, 0]], [["a", "b"], [-5, 10]], [["a", "b"], [1e308, -1e308]], [["long ".repeat(60)], [1]]];
    for (const kind of ["BarChart", "LineChart", "ShareBar"]) {
      for (const [labels, values] of cases) {
        const html = one(kind, { title: "Title", labels, values, unit: "count" });
        expect(html, `${kind} ${values}`).toContain("Title");
        expect(html, `${kind} ${values}`).not.toMatch(/NaN|Infinity%|undefined/);
      }
    }
  });

  it("caps long lists", () => {
    const many = Array.from({ length: 500 }, (_, i) => `item${i}`);
    expect(one("BarChart", { title: "T", labels: many, values: many.map((_, i) => i), unit: "count" })).not.toContain("item12<");
    expect(one("Steps", { title: "T", steps: many })).not.toContain("item10<");
    expect(one("Table", { title: "T", columns: ["a"], rows: many.map((name) => [name]) })).not.toContain("item20<");
    expect(one("Steps", { title: "T", steps: ["x".repeat(40_000)] })).toContain(FAILED);
    const stats = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`s${i}`, el("Stat", { label: `label${i}.`, value: i, unit: "count" })]));
    const row = draw(program({ row: el("StatRow", {}, Object.keys(stats)), ...stats }));
    expect(row).toContain("label5.");
    expect(row).not.toContain("label6.");
    expect(row).toContain(PARTIAL);
  });
});

describe("malicious specs", () => {
  it("keeps only type, checked props and children, so nothing in a spec can act", () => {
    const code = page({
      ...el("Text", { text: "safe" }),
      on: { press: { action: "setState", params: { statePath: "/a", value: 1 } } },
      watch: { "/a": { action: "approve" } },
      visible: { $state: "/a" },
      repeat: { statePath: "/a" },
    });
    expect(analyzeVisual(code).spec).toEqual({
      root: "root",
      elements: { root: { type: "Stack", props: {}, children: ["e0"] }, e0: { type: "Text", props: { text: "safe" }, children: [] } },
    });
    expect(draw(code)).toContain("safe");
  });

  it("refuses state, computed and wrongly typed props", () => {
    for (const text of [{ $state: "/secret" }, { $template: "${/secret}" }, { $computed: "x" }, 5, null]) {
      expect(one("Text", { text }), JSON.stringify(text)).toContain(FAILED);
    }
    const withState = `${JSON.stringify({ op: "add", path: "/state/secret", value: "leak" })}\n${page(el("Text", { text: "safe" }))}`;
    expect(analyzeVisual(withState).spec).not.toHaveProperty("state");
    expect(draw(withState)).toContain("safe");
  });

  it("drops unknown components, approval cards, stray children and prototype keys", () => {
    const html = draw(program({
      root: el("Stack", {}, ["bad", "ok", "45% raw", 7, "__proto__", "constructor"]),
      bad: el("ApprovalCard", { actionId: "id", summary: "Approve spend", risk: "high" }),
      ok: el("Text", { text: "safe" }),
    }));
    expect(html).toContain("safe");
    expect(html).toContain(PARTIAL);
    expect(html).not.toMatch(/Approve spend|45% raw|<button/);
    for (const type of ["Nope", "constructor", "toString"]) expect(draw(program({ root: el(type) })), type).toContain(FAILED);
    const proto = '{"op":"add","path":"/root","value":"__proto__"}\n{"op":"add","path":"/elements/__proto__","value":{"type":"Text","props":{"text":"x"}}}';
    expect(analyzeVisual(proto).spec).not.toBeNull();
    expect(() => draw(proto)).not.toThrow();
    expect(({} as Record<string, unknown>).type).toBeUndefined();
  });

  it("survives junk, loops, duplicates and deep nesting", () => {
    expect(draw("not a spec at all")).toContain(FAILED);
    expect(draw(program({ root: el("Stack", {}, ["root"]) }))).toContain(FAILED);
    expect(draw(program({ root: el("Stack", {}, ["a", "a"]), a: el("Text", { text: "once" }) })).match(/once/g)).toHaveLength(1);
    const deep = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`d${i}`, el("Stack", {}, [`d${i + 1}`])]));
    expect(() => draw(program(deep))).not.toThrow();
    expect(() => draw(`{"op":"add","path":"/elements/a","value":${"[".repeat(5000)}`)).not.toThrow();
  });

  it("only lets Stat into a StatRow", () => {
    const html = draw(program({
      row: el("StatRow", {}, ["a", "b"]),
      a: el("Stat", { label: "Good", value: 1, unit: "count" }),
      b: el("Text", { text: "stray" }),
    }));
    expect(html).toContain("Good");
    expect(html).not.toContain("stray");
  });

  it("still draws an element where it fits after a StatRow refused it", () => {
    const html = draw(program({ root: el("Stack", {}, ["row", "s"]), row: el("StatRow", {}, ["t"]), s: el("Section", { title: "Notes" }, ["t"]), t: el("Text", { text: "kept" }) }));
    expect(html.match(/kept/g)).toHaveLength(1);
    expect(html).toContain(PARTIAL);
  });

  it("says so when a component that takes no children is given some", () => {
    const html = draw(program({ root: el("Stack", {}, ["t"]), t: el("Text", { text: "kept" }, ["lost"]), lost: el("Text", { text: "gone" }) }));
    expect(html).toContain("kept");
    expect(html).toContain(PARTIAL);
    expect(draw(page(el("Text", { text: "kept" }, "not a list")))).toContain(PARTIAL);
  });

  it("never links a javascript: URL", () => {
    const html = one("Text", { text: "[click](javascript:alert(1))" })
      + renderToStaticMarkup(createElement(Prose, { text: "[a](javascript:alert(1)) [b](data:text/html,x) <img src=x onerror=alert(1)>" }));
    expect(html).not.toMatch(/href="(javascript|data):|<img/i);
  });
});

describe("streaming", () => {
  it("draws what has arrived and stays quiet about the rest", () => {
    const full = page(el("Text", { text: "first" }), el("Text", { text: "second" }));
    const html = draw(full.slice(0, -10), { streaming: true });
    expect(html).toContain("first");
    expect(html).not.toMatch(/second|be drawn/);
    expect(draw('{"op":"add","pa', { streaming: true })).toBe("");
    expect(draw(full.slice(0, -10))).toContain(PARTIAL);
  });
});

describe("numbers badge", () => {
  const index = collectToolNumbers([{ type: "tool-x", state: "output-available", output: { value: 7, measures: [{ label: "v", value: 9, unit: "usd", basis: "estimate" }] } }]);
  const stat = (value: number, unit: string, over: Partial<GenUiState>) => draw(page(el("Stat", { label: "a", value, unit })), over);

  it("flags untraced and estimated figures, not traced or streaming ones", () => {
    expect(stat(8, "count", { index })).toContain("Estimate, not from your data");
    expect(stat(7, "count", { index })).not.toContain("Estimate");
    expect(stat(9, "usd", { index })).toContain("Estimate from stated assumptions");
    expect(stat(8, "count", { index, streaming: true })).not.toContain("Estimate");
  });
});

describe("prose and segments", () => {
  it("renders paragraphs, bold, lists, links and code safely", () => {
    const html = renderToStaticMarkup(createElement(Prose, { text: "## Head\n\nA **bold** `code` [link](https://example.com/a)\n\n- one\n- two\n\n1. first\n\n```\nraw\n```" }));
    for (const part of ["<strong", "<code", 'href="https://example.com/a"', "<ul", "<ol", "<pre", 'rel="noopener noreferrer nofollow"']) expect(html).toContain(part);
  });

  it("splits prose from visual blocks while streaming", () => {
    const line = '{"op":"add","path":"/root","value":"a"}';
    expect(splitMessage(`Hi\n\`\`\`spec\n${line}\n\`\`\`\nBye`, false)).toEqual([
      { type: "prose", text: "Hi" }, { type: "visual", code: line, open: false }, { type: "prose", text: "Bye" },
    ]);
    expect(splitMessage('Hi\n```spec\n{"op":', true)).toEqual([{ type: "prose", text: "Hi" }, { type: "visual", code: '{"op":', open: true }]);
    expect(splitMessage("Hi\n```spe", true)).toEqual([{ type: "prose", text: "Hi" }]);
    expect(splitMessage("```\nplain\n```", false)).toEqual([{ type: "prose", text: "```\nplain\n```" }]);
    for (const tag of ["", "json", "jsonl"]) {
      expect(splitMessage(`\`\`\`${tag}\n${line}\n\`\`\``, false), tag).toEqual([{ type: "visual", code: line, open: false }]);
    }
    for (const code of ['{"a":1}', '{"op":"add","path":"/port","value":80}', '{"op":"add","path":"/rootDir","value":"src"}']) {
      expect(splitMessage(`\`\`\`json\n${code}\n\`\`\``, false)[0].type, code).toBe("prose");
    }
  });
});

describe("figures outside the charts", () => {
  it("checks section titles, gap text and source names too", () => {
    for (const code of [
      program({ root: el("Section", { title: "Traffic fell 63%" }, ["x"]), x: el("Text", { text: "x" }) }),
      page(el("DataGap", { missing: "63% of clicks", fix: "Connect it", action: "none" })),
      page(el("SourceList", { sources: [{ domain: "63% of answers", count: 3, control: "none" }] })),
    ]) {
      expect(draw(code, { index: [{ value: 3, estimate: false }] }), code).toContain("not from your data");
    }
  });

  it("says when a figure is someone else's", () => {
    const lift = page(el("Stat", { label: "Lift", value: 40, unit: "percent" }));
    expect(draw(lift, { index: [{ value: 40, estimate: false, external: true }] })).toContain("not measured by you");
  });

  it("opens the profile for proof and visit value", () => {
    for (const action of ["add_proof", "edit_profile"]) {
      expect(one("DataGap", { missing: "x", fix: "y", action })).toContain(`href="/workspace?workspaceId=${WS}&amp;profile=1"`);
    }
  });
});
