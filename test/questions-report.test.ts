import { describe, expect, it } from "vitest";

import { TOPICS } from "@/lib/advice/topics";
import { getQuestionReport, type ReportDeps } from "@/lib/questions/report";
import { QUESTION_IDS, type QuestionReport } from "@/lib/questions/types";

const WS = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

type Tables = Record<string, unknown[]>;

/** Fake SQL: picks rows by the table a statement reads, only for the workspace that owns them. */
function fakeDeps(tables: Tables, answers: Record<string, unknown> = {}, owner = WS) {
  const calls: { text: string; values: unknown[] }[] = [];
  const deps: ReportDeps = {
    sql: async (strings, ...values) => {
      const text = strings.join("?");
      calls.push({ text, values });
      if (!values.includes(owner)) return [];
      if (/gsc_query_snapshots/.test(text)) {
        if (/limit 1$/m.test(text.trim())) return tables.gscWindow ?? [];
        if (/group by page/.test(text)) return tables.gscPages ?? [];
        return tables.gsc ?? [];
      }
      if (/ai_answer_checks/.test(text)) return tables.checks ?? [];
      if (/workspace_context/.test(text)) return tables.context ?? [];
      if (/followup_watches/.test(text)) return tables.watches ?? [];
      if (/from evidence/.test(text)) return tables.evidence ?? [];
      if (/scan_picks/.test(text)) return tables.latency ?? [];
      if (/thread_decisions/.test(text)) return tables.decisions ?? [];
      return [];
    },
    getOnboarding: async (workspaceId) =>
      workspaceId === owner ? ({ answers } as never) : null,
  };
  return { deps, calls };
}

const window28 = [{ siteUrl: "sc-domain:acme.dev", start: "2026-12-01", end: "2026-12-28" }];
const measure = (report: QuestionReport, label: RegExp) =>
  report.measures.find((item) => label.test(item.label));

const full: Tables = {
  context: [{ product: "Acme", audience: "Ops", competitors: ["Globex"], website: "https://www.acme.dev" }],
  checks: [
    { engine: "chatgpt", kind: "category", prompt: "best tool", answer: "Acme and others", brandMentioned: true, brandPosition: 2, citedUrls: ["https://acme.dev/a", "https://www.reddit.com/r/x", "javascript:alert(1)"], checkedAt: "2026-12-20T10:00:00Z" },
    { engine: "chatgpt", kind: "category", prompt: "top tool", answer: "Globex", brandMentioned: false, brandPosition: null, citedUrls: ["https://g2.com/x"], checkedAt: "2026-12-21T10:00:00Z" },
    { engine: "perplexity", kind: "brand", prompt: "what is Acme", answer: "A tool", brandMentioned: true, brandPosition: 1, citedUrls: [], checkedAt: "2026-12-22T10:00:00Z" },
  ],
  gscWindow: window28,
  gsc: [
    { query: "best ops tool", page: "https://acme.dev/blog/best", clicks: 100, impressions: 1000, position: 3 },
    { query: "globex alternative", page: "https://acme.dev/vs/globex", clicks: 50, impressions: 400, position: 4 },
    { query: "what is ops", page: "https://acme.dev/blog/what", clicks: 500, impressions: 9000, position: 2 },
  ],
  gscPages: [
    { page: "https://acme.dev/blog/best", start: "2026-12-01", end: "2026-12-28", clicks: 60, impressions: 900 },
    { page: "https://acme.dev/blog/best", start: "2026-11-03", end: "2026-11-30", clicks: 100, impressions: 1000 },
    { page: "https://acme.dev/docs/empty", start: "2026-12-01", end: "2026-12-28", clicks: 0, impressions: 40 },
    { page: "https://acme.dev/old/gone", start: "2026-11-03", end: "2026-11-30", clicks: 4, impressions: 30 },
  ],
  evidence: [{ source: "founder", count: 3, latest: "2026-12-10T00:00:00Z" }],
  latency: [
    { postedAt: "2026-12-19T10:00:00Z", pickedAt: "2026-12-19T11:00:00Z", decidedAt: "2026-12-19T11:30:00Z", action: "skip", skipReason: "off_topic" },
    { postedAt: "2026-12-21T23:00:00Z", pickedAt: "2026-12-22T02:00:00Z", decidedAt: "2026-12-22T03:00:00Z", action: "use", skipReason: null },
    { postedAt: "2026-12-22T12:00:00Z", pickedAt: "2026-12-22T14:00:00Z", decidedAt: null, action: null, skipReason: null },
  ],
  decisions: [
    { action: "use", url: "https://reddit.com/r/a/1", source: "reddit" },
    { action: "edit", url: "https://reddit.com/r/a/2", source: "reddit" },
    { action: "edit", url: "https://reddit.com/r/a/3", source: "reddit" },
    { action: "skip", url: "https://reddit.com/r/a/4", source: "reddit" },
  ],
  watches: [{ threadPermalink: "https://reddit.com/r/a/1", outcomes: { thank_you: { ledgerEntryId: "l", recordedAt: "2026-12-22T00:00:00Z" } } }],
};

const report = (question: (typeof QUESTION_IDS)[number], tables: Tables = full, answers: Record<string, unknown> = {}, extra: { clickLossPercent?: number } = {}) =>
  getQuestionReport({ workspaceId: WS, question, ...extra }, fakeDeps(tables, answers).deps);

describe("every question", () => {
  it("points at guidance topics the library really researches", async () => {
    const known = new Set(TOPICS.map((topic) => topic.key));
    for (const question of QUESTION_IDS) {
      const { guidanceTopics } = await report(question, {});
      expect(guidanceTopics.filter((topic) => !known.has(topic)), question).toEqual([]);
    }
  });

  it("returns gaps and no invented numbers for an empty workspace", async () => {
    for (const question of QUESTION_IDS) {
      const result = await report(question, {});
      expect(result.question, question).toBe(question);
      expect(result.title.length, question).toBeGreaterThan(0);
      expect(result.guidanceTopics.length, question).toBeGreaterThan(0);
      expect(result.measures.filter((m) => m.value !== 0), question).toEqual([]);
      expect(result.series, question).toEqual([]);
      if (question !== "public_or_dm") expect(result.gaps.length, question).toBeGreaterThan(0);
    }
  });

  it("turns a missing table into a gap and lets other errors through", async () => {
    const missing = Object.assign(new Error("relation does not exist"), { code: "42P01" });
    for (const question of QUESTION_IDS) {
      const result = await getQuestionReport({ workspaceId: WS, question }, { sql: async () => { throw missing; }, getOnboarding: async () => { throw missing; } });
      if (question !== "public_or_dm") expect(result.gaps.length, question).toBeGreaterThan(0);
    }
    await expect(getQuestionReport({ workspaceId: WS, question: "ai_presence" }, { sql: async () => { throw new Error("boom"); }, getOnboarding: async () => null })).rejects.toThrow("boom");
  });

  it("scopes every statement to the workspace and shows nothing from another one", async () => {
    for (const question of QUESTION_IDS) {
      const { deps, calls } = fakeDeps(full, { proof: "secret proof", valuePerVisitUsd: 2 }, OTHER);
      const result = await getQuestionReport({ workspaceId: WS, question }, deps);
      expect(JSON.stringify(result), question).not.toMatch(/acme|secret proof|reddit\.com\/r\/a/i);
      for (const call of calls) {
        const scoped = call.text.match(/workspace_id = \?/g) ?? [];
        expect(scoped.length, call.text).toBeGreaterThan(0);
        expect(call.values.filter((v) => v === WS).length, call.text).toBe(scoped.length);
        const reads = call.text.match(/\b(from|join)\s+(threads|scan_picks|thread_decisions|followup_watches|gsc_query_snapshots|ai_answer_checks|workspace_context|evidence)\b/g) ?? [];
        expect(scoped.length + (call.text.match(/workspace_id = [td]\.workspace_id/g)?.length ?? 0), call.text).toBeGreaterThanOrEqual(reads.length);
      }
    }
  });

  it("is deterministic and stays small enough to post back in a chat message", async () => {
    for (const question of QUESTION_IDS) {
      const first = await report(question);
      expect(await report(question)).toEqual(first);
      expect(JSON.stringify(first).length, question).toBeLessThan(7000);
    }
  });
});

describe("ai_presence", () => {
  it("shares category mentions per engine and classifies cited domains", async () => {
    const result = await report("ai_presence");
    expect(measure(result, /chatgpt/i)).toMatchObject({ value: 50, unit: "percent", basis: "measured" });
    expect(measure(result, /perplexity/i)).toBeUndefined();
    const rows = result.tables[0].rows;
    expect(rows).toContainEqual(["acme.dev", 1, "ours"]);
    expect(rows).toContainEqual(["reddit.com", 1, "influence"]);
    expect(rows).toContainEqual(["g2.com", 1, "none"]);
    expect(JSON.stringify(result)).not.toContain("javascript:");
    expect(result.asOf).toBe("2026-12-21T10:00:00.000Z");
  });
});

describe("overview_exposure", () => {
  it("estimates lost clicks and value from commercial queries only", async () => {
    const result = await report("overview_exposure", full, { valuePerVisitUsd: 2 });
    expect(measure(result, /commercial/i)).toMatchObject({ value: 150, basis: "measured" });
    expect(measure(result, /could be lost/i)).toMatchObject({ value: 60, basis: "estimate" });
    expect(measure(result, /value/i)).toMatchObject({ value: 120, unit: "usd", basis: "estimate" });
    expect(JSON.stringify(result.tables)).not.toContain("what is ops");
  });

  it("clamps the cut to 10-60 and asks for a visit value when none is set", async () => {
    const high = await report("overview_exposure", full, {}, { clickLossPercent: 90 });
    expect(measure(high, /could be lost/i)?.value).toBe(90);
    const low = await report("overview_exposure", full, {}, { clickLossPercent: 1 });
    expect(measure(low, /could be lost/i)?.value).toBe(15);
    expect(measure(low, /value/i)).toBeUndefined();
    expect(low.gaps.map((g) => g.missing).join(" ")).toMatch(/value/i);
  });
});

describe("other reports", () => {
  it("original_data reports the proof answer and evidence counts", async () => {
    const yes = await report("original_data", full, { proof: "We measured 40 deploys" });
    expect(measure(yes, /proof/i)?.value).toBe(1);
    expect(measure(yes, /evidence/i)?.value).toBe(3);
    const no = await report("original_data");
    expect(no.gaps).toContainEqual(expect.objectContaining({ action: "add_proof" }));
  });

  it("brand_accuracy sets brand answers beside confirmed facts without scoring them", async () => {
    const result = await report("brand_accuracy");
    expect(result.tables.map((t) => t.title).join(" ")).toMatch(/answer/i);
    expect(JSON.stringify(result.tables)).toContain("what is Acme");
    expect(JSON.stringify(result.tables)).toContain("Globex");
    expect(result.measures.some((m) => m.unit === "percent")).toBe(false);
  });

  it("pipeline_threads does not compare below 20 outcomes", async () => {
    const result = await report("pipeline_threads");
    expect(measure(result, /outcomes recorded/i)?.value).toBe(1);
    expect(result.gaps.map((g) => g.missing).join(" ")).toMatch(/20/);
    const many = await report("pipeline_threads", { ...full, watches: Array.from({ length: 20 }, () => full.watches[0]) });
    expect(many.tables.map((t) => t.title).join(" ")).toMatch(/source/i);
  });

  it("listening_latency gives median, p90, skip rate and a UTC split", async () => {
    const result = await report("listening_latency");
    expect(measure(result, /median.*posted to picked/i)?.value).toBe(120);
    expect(measure(result, /90th.*posted to picked/i)?.value).toBe(180);
    expect(measure(result, /median.*picked to decided/i)?.value).toBe(45);
    expect(measure(result, /false positive/i)?.value).toBe(50);
    expect(JSON.stringify(result.tables)).toContain("off_topic");
    expect(result.tables.map((t) => t.title).join(" ")).toContain("UTC");
  });

  it("reply_quality counts choices and makes no conversion claim without outcomes", async () => {
    const result = await report("reply_quality", { ...full, watches: [] });
    expect(measure(result, /edited share/i)?.value).toBe(66.7);
    expect(result.gaps).toContainEqual(expect.objectContaining({ action: "record_outcomes" }));
    expect(JSON.stringify(result.measures)).not.toMatch(/conversion/i);
  });

  it("content_decay compares two periods by page", async () => {
    const result = await report("content_decay");
    expect(measure(result, /this period/i)?.value).toBe(60);
    expect(measure(result, /previous period/i)?.value).toBe(104);
    expect(measure(result, /decay/i)?.value).toBe(42.3);
    expect(result.tables[0].rows[0]).toEqual(["https://acme.dev/blog/best", 100, 60, -40]);
  });

  it("content_decay needs two periods", async () => {
    const result = await report("content_decay", { gscWindow: window28, gscPages: [full.gscPages[0]] });
    expect(result.gaps.length).toBeGreaterThan(0);
    expect(result.measures).toEqual([]);
  });

  it("kill_criteria lists pages without clicks and says six months is not held", async () => {
    const result = await report("kill_criteria");
    const text = JSON.stringify(result.tables);
    expect(text).toContain("/docs/empty");
    expect(text).toContain("/old/gone");
    expect(text).not.toContain("/blog/best");
    expect(result.gaps.map((g) => g.missing).join(" ")).toMatch(/six months/i);
  });
});

describe("Search Console limits", () => {
  // One page alone fills the row limit, so Google cut the rest of the window off.
  it("says when a capped read makes the counts too low", async () => {
    const many = { ...full, decisions: Array.from({ length: 2_000 }, () => full.decisions![0]!), watches: Array.from({ length: 500 }, () => full.watches![0]!) };
    const missing = (await report("reply_quality", many)).gaps.map((g) => g.missing);
    expect(missing).toEqual(expect.arrayContaining(["All thread decisions", "All recorded outcomes"]));
    const picks = { ...full, latency: Array.from({ length: 2_000 }, () => full.latency![0]!) };
    expect((await report("listening_latency", picks)).gaps.map((g) => g.missing)).toContain("All picked threads");
    expect((await report("reply_quality")).gaps.map((g) => g.missing)).not.toContain("All thread decisions");
  });

  const cut = { ...full, gscPages: [{ ...(full.gscPages[0] as object), rows: 5000 }, ...full.gscPages.slice(1)] };

  it("does not call a page dead when the window was cut off", async () => {
    const kill = await report("kill_criteria", cut);
    expect(JSON.stringify(kill)).not.toContain("/old/gone");
    expect(kill.gaps.map((g) => g.missing).join(" ")).toMatch(/all .*rows/i);
    expect(JSON.stringify((await report("kill_criteria")).tables)).toContain("/old/gone");
    const decay = await report("content_decay", cut);
    expect(JSON.stringify(decay.tables)).toContain("/blog/best");
    expect(JSON.stringify(decay.tables)).not.toContain("/old/gone");
    expect(decay.gaps.map((g) => g.missing).join(" ")).toMatch(/all .*rows/i);
  });

  it("reads the property the workspace selected", async () => {
    const { deps, calls } = fakeDeps(full);
    await getQuestionReport({ workspaceId: WS, question: "content_decay" }, deps);
    expect(calls.find((call) => /limit 1$/m.test(call.text.trim()))!.text).toMatch(/selected_site_url/);
  });

  it("sends a missing visit value to the profile", async () => {
    expect((await report("overview_exposure")).gaps).toContainEqual(expect.objectContaining({ action: "edit_profile" }));
  });
});
