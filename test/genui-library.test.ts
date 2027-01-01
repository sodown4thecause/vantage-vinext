import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { GenUiContext, type GenUiState } from "@/components/genui/context";
import { Prose } from "@/components/genui/prose";
import { VisualBlock } from "@/components/genui/visual";
import { genUiLibrary } from "@/lib/genui/library";
import { splitMessage } from "@/lib/genui/segments";
import { visualSpec, visualSystemPrompt } from "@/lib/genui/spec";
import { collectToolNumbers } from "@/lib/genui/trace";

const WS = "11111111-1111-4111-8111-111111111111";
const state = (over: Partial<GenUiState> = {}): GenUiState => ({ index: [], streaming: false, workspaceId: WS, ...over });
const draw = (code: string, over: Partial<GenUiState> = {}) =>
  renderToStaticMarkup(
    createElement(GenUiContext.Provider, { value: state(over) }, createElement(VisualBlock, { code, streaming: over.streaming ?? false })),
  );
const one = (component: string) => draw(`root = Stack([a])\na = ${component}`);
const FAILED = "This chart couldn&#x27;t be drawn";

describe("spec and library", () => {
  it("are identical in names and props", () => {
    expect(Object.keys(genUiLibrary.components).sort()).toEqual(Object.keys(visualSpec.components).sort());
    expect(genUiLibrary.toJSONSchema()).toEqual(visualSpec.toJSONSchema());
  });

  it("writes a prompt for inline visuals with no tools, actions or approvals", () => {
    const prompt = visualSystemPrompt();
    for (const name of Object.keys(visualSpec.components)) expect(prompt).toContain(`${name}(`);
    expect(prompt).toContain("```openui-lang");
    expect(prompt).not.toMatch(/Query\(|Mutation\(|ApprovalCard|changes the UI|\u2014 \u2014/);
    expect(Object.keys(visualSpec.components)).not.toContain("ApprovalCard");
  });
});

describe("components", () => {
  it("draws every component", () => {
    const html = draw([
      "root = Stack([s, t, st, row, bar, line, share, table, src, cmp, steps, call, gap])",
      's = Section("Overview", [t])',
      't = Text("Hello there")',
      'st = Stat("Clicks", 1234, "count", -5)',
      'row = StatRow([Stat("Share", 42, "percent"), Stat("Value", 12, "usd")])',
      'bar = BarChart("By engine", ["chatgpt", "perplexity"], [50, 20], "percent")',
      'line = LineChart("Clicks over time", ["Nov", "Dec"], [104, 60], "count")',
      'share = ShareBar("Replies", ["used", "edited"], [1, 2], "count")',
      'table = Table("Queries", ["Query", "Clicks"], [["best tool", 100]])',
      'src = SourceList([{domain: "reddit.com", count: 3, control: "influence"}])',
      'cmp = CompareCards("Options", [{title: "Reply", value: "Public", points: ["Visible"]}])',
      'steps = Steps("Plan", ["Connect data", "Publish proof"])',
      'call = Callout("warning", "Careful", "Small sample")',
      'gap = DataGap("Search data", "Connect it", "connect_search_console")',
    ].join("\n"));
    for (const text of ["Overview", "Hello there", "1,234", "-5", "42%", "$12", "By engine", "Clicks over time", "edited", "best tool", "reddit.com", "You can take part", "Public", "Publish proof", "Small sample"]) {
      expect(html, text).toContain(text);
    }
    expect(html).toContain('role="img"');
    expect(html).toContain(`href="/workspace/seo/google-search-console?workspaceId=${WS}"`);
    expect(html).not.toContain(FAILED);
  });

  it("offers a fixed prompt button for gaps without an in-app page", () => {
    expect(one('DataGap("AI", "Run it", "run_ai_check")')).toContain("<button");
    expect(one('DataGap("Nothing", "Wait", "none")')).not.toContain("<button");
  });

  it("handles empty, one point, zero, negative, huge and long values", () => {
    for (const kind of ["BarChart", "LineChart", "ShareBar"]) {
      for (const [labels, values] of [["[]", "[]"], ['["a"]', "[5]"], ['["a","b"]', "[0,0]"], ['["a","b"]', "[-5,10]"], ['["a","b"]', `[${"9".repeat(308)}, -${"9".repeat(308)}]`], [`["${"long ".repeat(60)}"]`, "[1]"]]) {
        const html = one(`${kind}("T", ${labels}, ${values}, "count")`);
        expect(html, `${kind} ${values}`).toContain("T");
        expect(html, `${kind} ${values}`).not.toMatch(/NaN|Infinity%|undefined/);
      }
    }
  });

  it("caps long lists", () => {
    const many = JSON.stringify(Array.from({ length: 500 }, (_, i) => `item${i}`));
    const numbers = JSON.stringify(Array.from({ length: 500 }, (_, i) => i));
    expect(one(`BarChart("T", ${many}, ${numbers}, "count")`)).not.toContain("item12<");
    expect(one(`Steps("T", ${many})`)).not.toContain("item10<");
    expect(one(`Table("T", ["a"], ${JSON.stringify(Array.from({ length: 500 }, (_, i) => [`row${i}`]))})`)).not.toContain("row20<");
    expect(draw(`root = Stack([a])\na = Steps("T", ["${"x".repeat(40_000)}"])`)).toContain(FAILED);
  });
});

describe("malicious OpenUI text", () => {
  it("never runs queries, mutations, actions or script bundles", () => {
    for (const code of [
      'root = Stack([a])\na = Query("seo_research", {}, {})',
      'root = Stack([Text("hi")])\nm = Mutation("save_workspace_profile", {product: "x"})',
      'root = Stack([Text("hi")])\n]]>openui:scripts\nx',
    ]) {
      const html = draw(code);
      expect(html, code).toContain(FAILED);
      expect(html, code).not.toContain("seo_research");
    }
  });

  it("ignores unknown components, approval cards, buttons and raw strings", () => {
    const html = draw('root = Stack([a, b, "45% raw"])\na = ApprovalCard("id", "Approve spend", "high")\nb = Text("safe")');
    expect(html).toContain("safe");
    expect(html).not.toMatch(/Approve spend|45% raw|<button/);
    expect(html).toContain("Part of this chart couldn&#x27;t be drawn");
    expect(draw("root = Nope(1)")).toContain(FAILED);
    expect(draw("not a program at all")).toContain(FAILED);
    expect(() => draw("root = Stack([root])")).not.toThrow();
    expect(() => draw(`root = Stack(${"[".repeat(5000)}`)).not.toThrow();
  });

  it("never links a javascript: URL", () => {
    const html = one('Text("[click](javascript:alert(1))")') + renderToStaticMarkup(createElement(Prose, { text: "[a](javascript:alert(1)) [b](data:text/html,x) <img src=x onerror=alert(1)>" }));
    expect(html).not.toMatch(/href="(javascript|data):|<img/i);
  });
});

describe("numbers badge", () => {
  const index = collectToolNumbers([{ type: "tool-x", state: "output-available", output: { value: 7, measures: [{ label: "v", value: 9, unit: "usd", basis: "estimate" }] } }]);

  it("flags untraced and estimated figures, not traced or streaming ones", () => {
    const badge = "Estimate, not from your data";
    expect(draw('root = Stack([Stat("a", 8, "count")])', { index })).toContain(badge);
    expect(draw('root = Stack([Stat("a", 7, "count")])', { index })).not.toContain("Estimate");
    expect(draw('root = Stack([Stat("a", 9, "usd")])', { index })).toContain("Estimate from stated assumptions");
    expect(draw('root = Stack([Stat("a", 8, "count")])', { index, streaming: true })).not.toContain("Estimate");
  });
});

describe("prose and segments", () => {
  it("renders paragraphs, bold, lists, links and code safely", () => {
    const html = renderToStaticMarkup(createElement(Prose, { text: "## Head\n\nA **bold** `code` [link](https://example.com/a)\n\n- one\n- two\n\n1. first\n\n```\nraw\n```" }));
    for (const part of ["<strong", "<code", 'href="https://example.com/a"', "<ul", "<ol", "<pre", 'rel="noopener noreferrer nofollow"']) expect(html).toContain(part);
  });

  it("splits prose from visual blocks while streaming", () => {
    expect(splitMessage("Hi\n```openui-lang\nroot = Stack([])\n```\nBye", false)).toEqual([
      { type: "prose", text: "Hi" }, { type: "visual", code: "root = Stack([])", open: false }, { type: "prose", text: "Bye" },
    ]);
    expect(splitMessage("Hi\n```openui-lang\nroot = Sta", true)).toEqual([{ type: "prose", text: "Hi" }, { type: "visual", code: "root = Sta", open: true }]);
    expect(splitMessage("Hi\n```openui-la", true)).toEqual([{ type: "prose", text: "Hi" }]);
    expect(splitMessage("```\nplain\n```", false)).toEqual([{ type: "prose", text: "```\nplain\n```" }]);
  });
});

describe("figures outside the charts", () => {
  it("checks section titles, gap text and source names too", () => {
    for (const code of ['Section("Traffic fell 63%", [Text("x")])', 'DataGap("63% of clicks", "Connect it", "none")', 'SourceList([{domain: "63% of answers", count: 3, control: "none"}])']) {
      expect(draw(`root = Stack([a])\na = ${code}`, { index: [{ value: 3, estimate: false }] }), code).toContain("not from your data");
    }
  });

  it("says when a figure is someone else's", () => {
    expect(draw('root = Stack([a])\na = Stat("Lift", 40, "percent")', { index: [{ value: 40, estimate: false, external: true }] })).toContain("not measured by you");
  });

  it("opens the profile for proof and visit value", () => {
    for (const action of ["add_proof", "edit_profile"]) expect(one(`DataGap("x", "y", "${action}")`)).toContain(`href="/workspace?workspaceId=${WS}&amp;profile=1"`);
  });
});
