import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { OnboardingChat } from "@/components/onboarding/onboarding-chat";
import { applyAnswer, initialState } from "@/lib/onboarding/flow";
import type { OnboardingState } from "@/lib/onboarding/types";

const WS = "11111111-1111-4111-8111-111111111111";

const render = (state: OnboardingState, extra: { connected?: boolean; gscError?: string } = {}) =>
  renderToStaticMarkup(createElement(OnboardingChat, {
    workspaceId: WS,
    initialState: state,
    gsc: { connected: extra.connected ?? false, selectedSiteUrl: null },
    gscError: extra.gscError ?? null,
  }));
const site = applyAnswer(initialState(), { step: "website", website: "acme.dev" });
const draft = {
  product: "Acme finds threads", category: "GTM", audience: "Founders", positioning: "Evidence first",
  competitors: [{ name: "Rival", url: "https://rival.com/", difference: "Manual" }], topics: ["launch"], communities: ["r/SaaS"],
  sources: [{ url: "https://acme.dev/", title: "Acme" }],
};

const { sources: _, ...confirmed } = draft;

describe("onboarding chat", () => {
  it("opens with one question, quiet progress and a live log", () => {
    const html = render(initialState());
    expect(html).toContain("What is your website?");
    expect(html).toContain("1 of 7");
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('tabindex="-1"');
    expect(html).not.toContain("Is this right?");
  });

  it("shows honest progress and carries on with the next question while research runs", () => {
    const html = render({ ...site, researchStatus: "running" });
    expect(html).toContain("Reading your site");
    expect(html).toContain("What do you want most right now?");
    expect(html).toContain("https://acme.dev/");
    expect(html).not.toMatch(/\d\s?%</);
  });

  it("offers an editable draft to confirm, or an empty card when research failed", () => {
    const ready = render({ ...site, researchStatus: "ready", research: draft });
    for (const text of ["Is this right?", "Acme finds threads", 'value="Rival"', 'value="launch"', 'value="r/SaaS"', "Add competitor", "Looks right"]) {
      expect(ready).toContain(text);
    }
    const failed = render({ ...site, researchStatus: "failed" });
    expect(failed).toContain("fill this in yourself");
    expect(failed).toContain("Looks right");
    expect(render({ ...site, researchStatus: "idle" })).toContain("Look up my site");
  });

  it("renders earlier turns again after a reload, each editable", () => {
    let state = applyAnswer({ ...site, researchStatus: "ready" }, { step: "confirm", ...confirmed });
    state = applyAnswer(state, { step: "goal", goal: "ai_citations" });
    state = applyAnswer(state, { step: "places", places: ["reddit", "hackernews"] });
    const html = render(JSON.parse(JSON.stringify(state)));
    for (const text of ["Acme finds threads", "AI citations", "Reddit, Hacker News", "What can you prove first-hand", "5 of 7"]) {
      expect(html).toContain(text);
    }
    expect(html.match(/aria-label="Edit: /g)).toHaveLength(4);
  });

  it("connects Search Console back to onboarding, or skips", () => {
    const state: OnboardingState = { ...site, step: "search_console" };
    const html = render(state, { gscError: "access_denied" });
    expect(html).toContain(`/api/integrations/google-search-console/connect?workspaceId=${WS}&amp;returnTo=onboarding`);
    expect(html).toContain("Skip");
    expect(html).toContain("did not connect");
    expect(html).not.toContain("access_denied");
    expect(render(state, { connected: true })).toContain("Use this property");
  });

  it("uses no em dashes in anything it says", () => {
    for (const file of ["lib/onboarding/copy.ts", "components/onboarding/onboarding-chat.tsx"]) {
      expect(readFileSync(file, "utf8")).not.toContain("\u2014");
    }
  });
});

describe("ways out", () => {
  it("offers no website and later", () => {
    const html = render(initialState());
    expect(html).toContain("I do not have one yet");
    expect(html).toContain("Do this later");
  });

  it("lets a finished profile be edited, except the Search Console link", () => {
    const done = [{ step: "confirm", ...confirmed }, { step: "goal", goal: "first_users" }, { step: "places", places: ["reddit"] }, { step: "proof" }, { step: "search_console", searchConsole: "skipped" }, { step: "capacity" }]
      .reduce((state, answer) => applyAnswer(state, answer), site);
    const html = render(done);
    expect(html).toContain("Edit: What can you prove");
    expect(html).not.toContain("Edit: Connect Google Search Console?");
    expect(html).not.toContain("Do this later");
  });
});
