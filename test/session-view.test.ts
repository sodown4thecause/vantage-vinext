import { describe, expect, it } from "vitest";
import { applySessionOps, reduceSessionMessage } from "@/lib/agents/session-view";

/**
 * The WebSocket transport sends the full ConversationView once, then chord
 * delta ops. These tests emulate that wire with chord's tuple op shapes
 * (["r", value] replace, ["s", path, value] set, ["d", path] delete).
 */
describe("session-view streaming (chord deltas)", () => {
  it("applies a value message as the base view", () => {
    const view = reduceSessionMessage(undefined, {
      type: "value",
      value: { entries: [], docs: {} },
    });
    expect(view).toEqual({ entries: [], docs: {} });
  });

  it("applies ops immutably: previous views are untouched", () => {
    const base = { entries: [] as string[], docs: { "pi.live": { run: undefined as unknown } } };
    const next = applySessionOps(base, [["s", ["entries", 0], "pi.user:hello"]]);
    expect(next.entries).toEqual(["pi.user:hello"]);
    expect(base.entries).toEqual([]); // immutable
  });

  it("streams live-state patches onto the view", () => {
    let view: Record<string, unknown> | undefined = { entries: [], docs: {} };
    view = reduceSessionMessage(view, {
      type: "ops",
      ops: [["s", ["docs", "pi.live"], { run: { id: "run-1" } }]],
    }) as Record<string, unknown>;
    expect(view.docs).toEqual({ "pi.live": { run: { id: "run-1" } } });

    view = reduceSessionMessage(view, {
      type: "ops",
      ops: [["d", ["docs", "pi.live"]]],
    }) as Record<string, unknown>;
    expect(view.docs).toEqual({});
  });

  it("a reconnect re-bases with a fresh value message", () => {
    const stale = { entries: ["old"], docs: {} };
    const rebased = reduceSessionMessage(stale, { type: "value", value: { entries: [], docs: {} } });
    expect(rebased).toEqual({ entries: [], docs: {} });
  });
});
