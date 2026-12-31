import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { describeWithDb } from "./helpers/db";
import { inArray } from "drizzle-orm";

import { AGENT_DRAFT_SCOPE, AGENT_READ_SCOPE, AGENT_SCOPES } from "@/lib/agent/config";
import type { McpContext } from "@/lib/agent/mcp/protocol";
import { agentTools } from "@/lib/agent/mcp/tools";
import { getDb } from "@/lib/db/client";
import { savedArtifacts, workspaces, workspaceContext } from "@/lib/db/schema";
import type { RetrievalResult } from "@/lib/rag/retrieve";

/**
 * Task 9 — the tools. Every tool is scoped by the token's workspace, never
 * by an argument, and no tool sends anything anywhere.
 */

const hasDatabase = Boolean(process.env.TEST_DATABASE_URL);
if (!hasDatabase) {
  console.warn(
    "[mcp-tools] TEST_DATABASE_URL is not set — database assertions are SKIPPED, not passing.",
  );
}
const itDb = hasDatabase ? it : it.skip;

const created: string[] = [];

async function createWorkspace(): Promise<string> {
  const id = crypto.randomUUID();
  created.push(id);
  await getDb()
    .insert(workspaces)
    .values({ id, name: "Test workspace", slug: `test-${id.slice(0, 8)}` });
  return id;
}

const readCtx = (workspaceId: string): McpContext => ({
  workspaceId,
  userId: "user-1",
  scopes: [AGENT_READ_SCOPE],
});

function tool(name: string, deps?: Parameters<typeof agentTools>[0]) {
  const found = agentTools(deps).find((candidate) => candidate.name === name);
  if (!found) throw new Error(`no tool named ${name}`);
  return found;
}

const emptyRetrieval: RetrievalResult = {
  passages: [],
  refused: true,
  reason: "no_evidence",
  rerank: "skipped",
  dense: "skipped",
};

beforeEach(() => {
  process.env.AGENT_TOKEN_PEPPER = "test-pepper";
});

afterAll(async () => {
  if (created.length === 0) return;
  await getDb().delete(workspaces).where(inArray(workspaces.id, created));
});

describe("tool registry", () => {
  it("exposes the workspace and Search Console tools, each with a schema and a scope", () => {
    const tools = agentTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "draft_reply",
      "get_workspace_context",
      "gsc_performance",
      "list_gsc_properties",
      "list_saved_artifacts",
      "search_evidence",
    ]);
    for (const t of tools) {
      expect(t.inputSchema).toMatchObject({ type: "object" });
      expect(AGENT_SCOPES).toContain(t.requiredScope);
    }
  });
});

describeWithDb("get_workspace_context", () => {
  itDb("reports an unconfigured workspace without inventing one", async () => {
    const workspaceId = await createWorkspace();
    const value = await tool("get_workspace_context").run({}, readCtx(workspaceId));
    expect(value).toEqual({ configured: false });
  });

  itDb("returns the row for this workspace only", async () => {
    const workspaceId = await createWorkspace();
    const otherId = await createWorkspace();
    await getDb().insert(workspaceContext).values({
      workspaceId,
      product: "Vantage",
      audience: "dev tool founders",
      competitors: ["SparkToro"],
      topics: ["ai visibility"],
    });

    const mine = (await tool("get_workspace_context").run({}, readCtx(workspaceId))) as Record<
      string,
      unknown
    >;
    expect(mine).toMatchObject({
      configured: true,
      product: "Vantage",
      audience: "dev tool founders",
    });

    const theirs = await tool("get_workspace_context").run({}, readCtx(otherId));
    expect(theirs).toEqual({ configured: false });
  });
});

describeWithDb("list_saved_artifacts", () => {
  itDb("never returns another workspace's artifact", async () => {
    const workspaceId = await createWorkspace();
    const otherId = await createWorkspace();
    await getDb().insert(savedArtifacts).values([
      { workspaceId, lane: "gtm", title: "Mine", blocks: [] },
      { workspaceId: otherId, lane: "gtm", title: "Theirs", blocks: [] },
    ]);

    const value = (await tool("list_saved_artifacts").run(
      {},
      readCtx(workspaceId),
    )) as { artifacts: Array<{ title: string; workspaceId?: string }> };
    expect(value.artifacts.map((a) => a.title)).toEqual(["Mine"]);
  });
});

describeWithDb("search_evidence", () => {
  itDb("asks the retriever for this workspace, whatever the arguments say", async () => {
    const workspaceId = await createWorkspace();
    const otherId = await createWorkspace();
    const calls: Array<{ workspaceId: string; query: string }> = [];

    const value = await agentTools({
      retrieve: async (input) => {
        calls.push({ workspaceId: input.workspaceId, query: input.query });
        return emptyRetrieval;
      },
    })
      .find((t) => t.name === "search_evidence")!
      .run({ query: "pricing", workspaceId: otherId }, readCtx(workspaceId));

    expect(calls).toEqual([{ workspaceId, query: "pricing" }]);
    expect(value).toMatchObject({ refused: true, reason: "no_evidence" });
  });

  it("requires a query", async () => {
    await expect(tool("search_evidence").run({}, readCtx("ws"))).rejects.toThrow(/query/i);
  });
});

describeWithDb("draft_reply", () => {
  it("keeps Search Console behind its own scope, which older tokens lack", () => {
    for (const name of ["list_gsc_properties", "gsc_performance"]) expect(tool(name).requiredScope).toBe("vantage.search_console");
  });

  it("is the only tool behind vantage.draft", () => {
    expect(tool("draft_reply").requiredScope).toBe(AGENT_DRAFT_SCOPE);
    for (const name of [
      "get_workspace_context",
      "list_saved_artifacts",
      "search_evidence",
      "list_gsc_properties",
      "gsc_performance",
    ]) {
      expect(tool(name).requiredScope).toBe(AGENT_READ_SCOPE);
    }
  });

  itDb("refuses to run for a credential without vantage.draft", async () => {
    await expect(
      tool("draft_reply", { retrieve: async () => emptyRetrieval }).run(
        { evidenceId: "00000000-0000-4000-8000-000000000000" },
        readCtx("00000000-0000-4000-8000-000000000001"),
      ),
    ).rejects.toThrow(AGENT_DRAFT_SCOPE);
  });

  itDb("says the model is unavailable instead of inventing a draft", async () => {
    const workspaceId = await createWorkspace();
    const value = (await tool("draft_reply", {
      retrieve: async () => ({
        ...emptyRetrieval,
        refused: false,
        passages: [
          {
            evidenceId: "11111111-1111-4111-8111-111111111111",
            passageId: "p1:" + "1".repeat(64),
            workspaceId: workspaceId,
            contentHash: "abc123",
            ordinal: 0,
            headingPath: "Intro",
            text: "Vantage finds conversations worth joining.",
            startOffset: 0,
            endOffset: 46,
            url: null,
            score: 0.9,
            citation: "Launch notes › Intro",
          },
        ],
      }),
      ai: null,
    }).run(
      { evidenceId: "11111111-1111-4111-8111-111111111111" },
      { workspaceId, userId: "user-1", scopes: [AGENT_READ_SCOPE, AGENT_DRAFT_SCOPE] },
    )) as Record<string, unknown>;

    expect(value.unavailable).toBe(true);
    expect(value.draft).toBeUndefined();
  });

  itDb("returns the model's text with citations, and sends nothing", async () => {
    const workspaceId = await createWorkspace();
    const value = (await tool("draft_reply", {
      retrieve: async () => ({
        ...emptyRetrieval,
        refused: false,
        passages: [
          {
            evidenceId: "11111111-1111-4111-8111-111111111111",
            passageId: "p1:" + "1".repeat(64),
            workspaceId: workspaceId,
            contentHash: "abc123",
            ordinal: 0,
            headingPath: "Intro",
            text: "Vantage finds conversations worth joining.",
            startOffset: 0,
            endOffset: 46,
            url: null,
            score: 0.9,
            citation: "Launch notes › Intro",
          },
        ],
      }),
      ai: {
        run: async () => ({ response: "Here is a draft." }),
      },
    }).run(
      { evidenceId: "11111111-1111-4111-8111-111111111111" },
      { workspaceId, userId: "user-1", scopes: [AGENT_READ_SCOPE, AGENT_DRAFT_SCOPE] },
    )) as Record<string, unknown>;

    expect(value.draft).toBe("Here is a draft.");
    expect(value.citations).toEqual(["Launch notes › Intro"]);
    expect(value.sent).toBe(false);
  });
});
