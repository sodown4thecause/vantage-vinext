import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  applyHelpGate,
  isGateUncertain,
  parseGateProbabilities,
  summarizeHelpGate,
} from "@/lib/gate/active-learning";
import { ThreadCard } from "@/app/workspace/thread-queue";

const rationale = (p: number, already = 0.1) =>
  `Decision judge chose skip: rationale [alreadyAnswered=${already.toFixed(3)}, liveOpening=${p.toFixed(3)}, founderCanAdd=${p.toFixed(3)}, concreteEvidence=${p.toFixed(3)}]`;

describe("active learning band (#197)", () => {
  it("parses gate probabilities from the stored shadow rationale", () => {
    expect(parseGateProbabilities(rationale(0.8, 0.2))).toEqual({
      alreadyAnswered: 0.2,
      liveOpening: 0.8,
      founderCanAdd: 0.8,
      concreteEvidence: 0.8,
    });
    expect(parseGateProbabilities(null)).toEqual({});
  });

  it("flags any probability within ±0.1 of its active threshold", () => {
    expect(isGateUncertain({ liveOpening: 0.55 }, { liveOpening: 0.5 })).toBe(true);
    expect(isGateUncertain({ liveOpening: 0.6 }, { liveOpening: 0.5 })).toBe(true);
    expect(isGateUncertain({ liveOpening: 0.61 }, { liveOpening: 0.5 })).toBe(false);
    expect(isGateUncertain({ alreadyAnswered: 0.4 }, { alreadyAnswered: 0.5 })).toBe(true);
    expect(isGateUncertain({ liveOpening: 0.8 }, { liveOpening: 0.5 })).toBe(false);
    expect(isGateUncertain({ liveOpening: 0.85 }, { liveOpening: 0.9 })).toBe(true);
  });

  it("sorts flagged picks first and caps them at 2 per day", () => {
    const picks = [
      { rank: 1, threadId: "a", gateRationale: rationale(0.9), action: null },
      { rank: 2, threadId: "b", gateRationale: rationale(0.52), action: null },
      { rank: 3, threadId: "c", gateRationale: rationale(0.48), action: "skip" },
      { rank: 4, threadId: "d", gateRationale: rationale(0.55), action: null },
    ];
    const result = applyHelpGate(picks);
    expect(result.map((pick) => [pick.threadId, pick.helpGate])).toEqual([
      ["b", true],
      ["c", true],
      ["a", false],
      ["d", false],
    ]);
    expect(summarizeHelpGate(result)).toEqual({ flagged: 2, decided: 1 });
    // The day's budget is shared across queues.
    const later = applyHelpGate(picks, { alreadyFlaggedToday: 1 });
    expect(later.filter((pick) => pick.helpGate)).toHaveLength(1);
    expect(applyHelpGate(picks, { alreadyFlaggedToday: 2 }).filter((pick) => pick.helpGate)).toHaveLength(0);
  });

  it("uses per-pick active thresholds", () => {
    const result = applyHelpGate(
      [
        { rank: 1, threadId: "a", gateRationale: rationale(0.82), action: null },
        { rank: 2, threadId: "b", gateRationale: rationale(0.82), action: null },
      ],
      {
        thresholds: (pick) => (pick.threadId === "a" ? { liveOpening: 0.9 } : { liveOpening: 0.5 }),
      },
    );
    expect(result.find((pick) => pick.threadId === "a")?.helpGate).toBe(true);
    expect(result.find((pick) => pick.threadId === "b")?.helpGate).toBe(false);
  });

  it("marks a flagged thread in the UI", () => {
    const html = renderToStaticMarkup(
      createElement(ThreadCard, {
        thread: {
          threadId: "00000000-0000-4000-8000-000000000001",
          runId: "00000000-0000-4000-8000-000000000001",
          rank: 1,
          url: "https://www.reddit.com/comments/abc1/",
          title: "Need help",
          source: "anyapi",
          excerpt: "body",
          postedAt: "2026-12-24T00:00:00.000Z",
          action: null,
          skipReason: null,
          replyText: null,
          helpGate: true,
        },
        onChoose: () => {},
      }),
    );
    expect(html).toContain("Help the gate");
  });
});
