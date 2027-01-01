import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { WorkspaceChat } from "@/components/workspace-chat";

const WS = "11111111-1111-4111-8111-111111111111";
const prompts = [{ id: "a", label: "Chip one", prompt: "Prompt one", why: "Because" }];
const render = (props: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(WorkspaceChat, { workspaceId: WS, lane: "gtm", ...props } as never));
const assistant = (text: string, output?: unknown) => ({
  id: "a1",
  role: "assistant",
  parts: [
    ...(output ? [{ type: "tool-business_question", toolCallId: "c", state: "output-available", input: {}, output }] : []),
    { type: "text", text },
  ],
});
const stat = (value: number, type = "Stat") =>
  ["```spec", '{"op":"add","path":"/root","value":"a"}', JSON.stringify({ op: "add", path: "/elements/a", value: { type, props: { label: "Threads", value, unit: "count" } } }), "```"].join("\n");
const chipsBeforeComposer = (html: string, label: string) => {
  expect(html).toContain('aria-label="Suggested prompts"');
  expect(html.indexOf(label)).toBeGreaterThan(-1);
  expect(html.indexOf(label)).toBeLessThan(html.indexOf("<textarea"));
};

describe("WorkspaceChat", () => {
  it("shows chips above the composer when empty and mid conversation", () => {
    chipsBeforeComposer(render({ initialPrompts: prompts }), "Chip one");
    chipsBeforeComposer(render({ initialPrompts: prompts, initialMessages: [assistant("Hello")] }), "Chip one");
    chipsBeforeComposer(render(), "<button");
    expect(render().match(/data-prompt-id=/g)!.length).toBeGreaterThanOrEqual(3);
  });

  it("draws prose around a visual, never the raw code, and offers copy", () => {
    const html = render({ initialMessages: [assistant(`You have **7** threads.\n\n${stat(7)}\n\nNext, reply.`, { count: 7 })] });
    for (const part of ["<strong", "Threads", "Next, reply.", "Copy", "Reading your data: done"]) expect(html).toContain(part);
    expect(html).not.toContain("/elements/");
    expect(html).not.toContain("Estimate");
  });

  it("flags numbers the tools did not return and explains a broken chart", () => {
    const html = render({ initialMessages: [assistant(stat(9), { count: 7 })] });
    expect(html).toContain("Estimate, not from your data");
    const broken = render({ initialMessages: [assistant(`Here.\n\n${stat(1, "Chart")}`)] });
    expect(broken).toContain("This chart couldn&#x27;t be drawn");
    expect(broken).toContain("Here.");
    expect(broken).not.toContain("/elements/");
  });

  it("shows user text as typed, without running it", () => {
    const html = render({ initialMessages: [{ id: "u", role: "user", parts: [{ type: "text", text: stat(3) }] }] });
    expect(html).toContain("/elements/a");
  });
});
