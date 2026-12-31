import { describe, expect, it } from "vitest";

import { transcript } from "@/lib/onboarding/copy";
import { applyAnswer, currentQuestion, initialState, OnboardingError } from "@/lib/onboarding/flow";
import type { OnboardingState } from "@/lib/onboarding/types";

const NOW = new Date("2027-01-02T10:00:00.000Z");
const confirm = {
  step: "confirm", product: "Acme finds threads", category: "GTM tool", audience: "Founders",
  positioning: "Evidence first", competitors: [{ name: "Rival", url: "rival.com", difference: "Manual" }],
  topics: ["launch"], communities: ["r/SaaS"],
};
const run = (answers: unknown[], state: OnboardingState = initialState()) =>
  answers.reduce<OnboardingState>((current, answer) => applyAnswer(current, answer, NOW), state);
const code = (work: () => unknown) => {
  try { work(); } catch (error) { return (error as OnboardingError).code; }
  return null;
};
const toProof = [{ step: "website", website: "acme.dev" }, confirm, { step: "goal", goal: "first_users" }, { step: "places", places: ["reddit", "x"] }];

describe("onboarding flow", () => {
  it("walks website to done and stamps completedAt once", () => {
    const state = run([...toProof,
      { step: "proof", proof: "We ran 40 interviews", offLimits: "No revenue figures" },
      { step: "search_console", searchConsole: "skipped" },
      { step: "capacity", minutesPerDay: 20, valuePerVisitUsd: 2.5 }]);
    expect(state.step).toBe("done");
    expect(state.completedAt).toBe(NOW.toISOString());
    expect(state.answers).toMatchObject({ website: "https://acme.dev/", goal: "first_users", places: ["reddit", "x"], minutesPerDay: 20, valuePerVisitUsd: 2.5, searchConsole: "skipped" });
    expect(state.answers.confirmed?.competitors[0]?.url).toBe("https://rival.com/");
    expect(code(() => applyAnswer(state, { step: "search_console", searchConsole: "connected" }))).toBe("completed");
  });

  it("validates each step and refuses private or local websites", () => {
    for (const website of ["http://localhost:3000", "http://127.0.0.1", "http://10.0.0.8/a", "https://intranet", "ftp://acme.dev", "https://box.internal", "javascript:alert(1)", "http://[::1]/"]) {
      expect(code(() => run([{ step: "website", website }])), website).toBe("invalid");
    }
    const after = run([toProof[0]]);
    expect(code(() => run([{ ...confirm, product: " " }], after))).toBe("invalid");
    expect(code(() => run([{ step: "website", website: "acme.dev", extra: 1 }]))).toBe("invalid");
    expect(code(() => run([...toProof.slice(0, 3), { step: "places", places: [] }]))).toBe("invalid");
    expect(code(() => run([...toProof, { step: "proof" }, { step: "search_console", searchConsole: "skipped" }, { step: "capacity", minutesPerDay: 15 }]))).toBe("invalid");
  });

  it("never skips confirm, but takes goal and places while research runs", () => {
    const running: OnboardingState = { ...run([toProof[0]]), researchStatus: "running" };
    expect(currentQuestion(running)).toBe("goal");
    const goal = applyAnswer(running, toProof[2], NOW);
    expect(currentQuestion(goal)).toBe("places");
    const places = applyAnswer(goal, toProof[3], NOW);
    expect(places.step).toBe("confirm");
    expect(currentQuestion(places)).toBe("waiting");
    expect(code(() => applyAnswer(places, { step: "proof" }))).toBe("out_of_order");
    expect(currentQuestion({ ...places, researchStatus: "ready" })).toBe("confirm");
    expect(currentQuestion({ ...places, researchStatus: "failed" })).toBe("confirm");
    // The question the founder is part way through is not pulled away.
    expect(currentQuestion({ ...running, researchStatus: "ready" }, "goal")).toBe("goal");
    expect(applyAnswer({ ...places, researchStatus: "ready" }, confirm, NOW).step).toBe("proof");
    expect(code(() => run([{ step: "goal", goal: "first_users" }]))).toBe("out_of_order");
    expect(code(() => run([confirm]))).toBe("out_of_order");
  });

  it("allows editing an earlier answer and asks to confirm again when the website changes", () => {
    const state = run(toProof);
    const edited = run([{ step: "goal", goal: "ai_citations" }], state);
    expect([edited.step, edited.answers.goal]).toEqual(["proof", "ai_citations"]);
    expect(run([toProof[0]], state).step).toBe("proof");
    const moved = run([{ step: "website", website: "other.dev" }], { ...state, researchStatus: "ready" });
    expect([moved.step, moved.researchStatus, moved.research, moved.answers.confirmed]).toEqual(["confirm", "idle", null, undefined]);
    expect(run([confirm], moved).step).toBe("proof");
  });

  it("skips proof, search console and capacity", () => {
    const state = run([...toProof, { step: "proof" }, { step: "search_console", searchConsole: "skipped" }, { step: "capacity" }]);
    expect(state.step).toBe("done");
    expect(transcript(state).filter((turn) => turn.answer === "Skipped").map((turn) => turn.step)).toEqual(["proof", "search_console", "capacity"]);
  });

  it("rebuilds earlier turns from saved state", () => {
    const state = JSON.parse(JSON.stringify(run(toProof))) as OnboardingState;
    expect(transcript(state).map((turn) => turn.step)).toEqual(["website", "confirm", "goal", "places"]);
    expect(currentQuestion(state)).toBe("proof");
  });
});

describe("leaving and coming back", () => {
  const finished = () => run([...toProof, { step: "proof" }, { step: "search_console", searchConsole: "skipped" }, { step: "capacity" }]);

  it("works without a website", () => {
    const state = run([{ step: "website" }]);
    expect([state.step, state.answers.website, currentQuestion(state)]).toEqual(["confirm", undefined, "confirm"]);
    expect(run([confirm], state).step).toBe("goal");
    expect(transcript(state)[0]).toMatchObject({ step: "website", answer: "Skipped" });
  });

  it("can be finished later from any step", () => {
    const state = run([toProof[0], { step: "later" }]);
    expect([state.step, state.completedAt]).toEqual(["done", NOW.toISOString()]);
  });

  it("edits answers after the end without starting again", () => {
    const later = new Date("2027-02-01T00:00:00.000Z");
    let state = applyAnswer(finished(), { step: "proof", proof: "40 interviews", offLimits: "Revenue" }, later);
    state = applyAnswer(state, { step: "capacity", valuePerVisitUsd: 3 }, later);
    state = applyAnswer(state, { step: "website", website: "other.dev" }, later);
    expect(state).toMatchObject({ step: "done", completedAt: NOW.toISOString(), answers: { proof: "40 interviews", offLimits: "Revenue", valuePerVisitUsd: 3, website: "https://other.dev/", confirmed: { audience: "Founders" } } });
  });
});
