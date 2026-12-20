import { beforeAll, describe, expect, it } from "vitest";

import { getApprovalStore } from "@/lib/chat/approval-store";
import { getMessageStore } from "@/lib/chat/message-store";
import type {
  SeoResearchPlan,
  SeoResearchRequest,
} from "@/lib/dataforseo/types";
import { getExemplarStore } from "@/lib/exemplars/store";
import {
  appendLedgerEntryAsync,
  readActiveLedgerAsync,
  readLedgerEntryAsync,
} from "@/lib/ledger/store";
import { describeWithDb } from "./helpers/db";
import { signInTestUser, type TestSession } from "./helpers/session";

/**
 * Migrations 0004–0008 were approved on 18 Dec 2026. The Neon stores that
 * target them are otherwise only exercised against a mocked query function,
 * which cannot see a NOT NULL column the store forgets to fill. This suite
 * runs each store against the real tables in the database lane: one write, one
 * read-back, and one cross-workspace check per table group.
 */
describeWithDb("approved migrations back their Neon stores", () => {
  let owner: TestSession;
  let outsider: TestSession;

  beforeAll(async () => {
    owner = await signInTestUser();
    outsider = await signInTestUser();
  }, 60_000);

  it("0004 exemplars: saves, reads back and keeps workspaces apart", async () => {
    const store = getExemplarStore();
    const ws = owner.workspaceId;

    const preferred = await store.save(ws, {
      source: {
        community: "hacker-news",
        threadId: "item-41234567",
        permalink: "https://news.ycombinator.com/item?id=41234567",
        postedAt: "2026-12-01T09:30:00.000Z",
      },
      excerpt: "A grounded excerpt.",
      judgment: "preferred",
      why: "The reply cites a primary source.",
      tags: ["latency"],
      consent: { consentToStore: true, useForLearning: true },
      policyVersion: "reply-policy@3",
    });
    expect(await store.get(ws, preferred.id)).toMatchObject({
      id: preferred.id,
      judgment: "preferred",
      status: "saved",
      policyVersion: "reply-policy@3",
    });

    // Slice-2 columns: the drift class the schema-alignment test pins.
    const skipped = await store.save(ws, {
      source: {
        community: "reddit",
        threadId: "abc123",
        permalink: "https://www.reddit.com/r/nextjs/comments/abc123/webhook/",
        postedAt: "2026-12-02T09:30:00.000Z",
      },
      excerpt: "",
      judgment: "no_reply",
      why: "Already answered.",
      tags: [],
      consent: { consentToStore: true, useForLearning: true },
      policyVersion: "reply-policy@3",
      skipReason: "already-answered",
      targetStage: "gate",
    });
    expect(await store.get(ws, skipped.id)).toMatchObject({
      skipReason: "already-answered",
      targetStage: "gate",
    });

    expect((await store.list(ws)).map((view) => view.id).sort()).toEqual(
      [preferred.id, skipped.id].sort(),
    );
    expect(await store.list(outsider.workspaceId)).toEqual([]);
    expect(await store.get(outsider.workspaceId, preferred.id)).toBeNull();
  }, 60_000);

  it("0006 workspace ledger: appends, supersedes in-workspace and hides other workspaces", async () => {
    const ws = owner.workspaceId;
    const base = {
      topic: "Pricing",
      summary: "Keep the free pilot invite-only.",
      sourceUrl: "https://example.com/thread/pricing",
      writtenBy: "founder" as const,
    };

    const first = await appendLedgerEntryAsync(ws, { kind: "decision", ...base });
    expect(await readLedgerEntryAsync(ws, first.id)).toMatchObject({
      id: first.id,
      workspaceId: ws,
      // The schema lowercases the topic on the way in.
      topic: "pricing",
      kind: "decision",
    });
    expect(await readLedgerEntryAsync(outsider.workspaceId, first.id)).toBeUndefined();

    const second = await appendLedgerEntryAsync(ws, {
      kind: "correction",
      ...base,
      summary: "Open the pilot to the waitlist first.",
      supersedesId: first.id,
    });
    expect(
      (await readActiveLedgerAsync(ws)).map((entry) => entry.id),
    ).toEqual([second.id]);
    expect(await readActiveLedgerAsync(outsider.workspaceId)).toEqual([]);
  }, 60_000);

  it("0008 chat messages: appends, lists in order and keeps workspaces apart", async () => {
    const store = getMessageStore();
    const ws = owner.workspaceId;

    await store.append(ws, [
      {
        id: crypto.randomUUID(),
        lane: "gtm",
        role: "user",
        parts: [{ type: "text", text: "What recurring problems exist?" }],
        createdAt: "2026-12-18T00:00:01.000Z",
      },
      {
        id: crypto.randomUUID(),
        lane: "gtm",
        role: "assistant",
        parts: [{ type: "text", text: "Here are the groups." }],
        createdAt: "2026-12-18T00:00:02.000Z",
      },
    ]);

    const listed = await store.list(ws);
    expect(listed.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(listed[0]?.lane).toBe("gtm");
    expect(await store.list(outsider.workspaceId)).toEqual([]);
  }, 60_000);

  it("0008 chat approvals: creates pending, decides once and keeps workspaces apart", async () => {
    const store = getApprovalStore();
    const ws = owner.workspaceId;
    const request: SeoResearchRequest = {
      question: "keyword gap for example.com",
      site: "https://example.com",
      market: "us",
    };
    const plan: SeoResearchPlan = {
      capabilities: ["keyword_gap"],
      estimateUsd: 0.05,
      tier: 1,
      reason: "template match",
    };

    const created = await store.create(ws, {
      messageId: crypto.randomUUID(),
      toolCallId: crypto.randomUUID(),
      input: { request, plan },
      estimateUsd: 0.05,
    });
    expect(await store.findPending(ws)).toMatchObject({
      id: created.id,
      status: "pending",
      estimateUsd: 0.05,
    });
    expect(await store.findPending(outsider.workspaceId)).toBeNull();

    expect(await store.decide(ws, created.id, "approve")).toMatchObject({
      id: created.id,
      status: "approved",
    });
    expect(await store.findPending(ws)).toBeNull();
  }, 60_000);
});
