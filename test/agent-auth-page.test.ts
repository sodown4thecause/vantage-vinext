import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { safeNext } from "@/lib/auth/safe-next";

import { emptyDb, newAgentClient, ORIGIN, signIn, type Handler } from "./helpers/agent-auth";

const state = vi.hoisted(() => ({
  db: {} as Record<string, Array<Record<string, any>>>,
  headers: new Headers(),
}));

vi.mock("@/lib/db/client", async () => {
  const schema = await vi.importActual<object>("@/lib/db/schema");
  return { hasDatabaseUrl: () => true, getDb: () => ({}), schema };
});
vi.mock("better-auth/adapters/drizzle", async () => {
  const { memoryAdapter } = await import("better-auth/adapters/memory");
  return { drizzleAdapter: () => memoryAdapter(state.db) };
});
vi.mock("@/lib/agent/oauth/store", () => ({ drizzleAgentStore: () => ({ audit: async () => {} }) }));
vi.mock("next/headers", () => ({ headers: async () => state.headers }));

let handler: Handler;
let otpSpy: ReturnType<typeof vi.spyOn>;
let Page: typeof import("@/app/device/capabilities/page").default;
let actions: typeof import("@/app/device/capabilities/actions");

beforeAll(async () => {
  vi.stubEnv("AGENT_AUTH_ENABLED", "on");
  vi.stubEnv("BETTER_AUTH_URL", ORIGIN);
  vi.stubEnv("INVITE_REQUIRED", "false");
  otpSpy = vi.spyOn(console, "info").mockImplementation(() => {});
  Object.assign(state.db, emptyDb());
  const { getAuth } = await import("@/lib/auth/server");
  handler = (req) => getAuth().handler(req);
  Page = (await import("@/app/device/capabilities/page")).default;
  actions = await import("@/app/device/capabilities/actions");
}, 60_000);
afterAll(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const render = async (params: Record<string, string> = {}) =>
  renderToStaticMarkup(createElement(Fragment, null, await Page({ searchParams: Promise.resolve(params) })));

const as = (cookie: string) => {
  state.headers = new Headers({ cookie, origin: ORIGIN });
};

const form = (fields: Record<string, string | string[]>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    for (const item of [value].flat()) data.append(key, item);
  }
  return data;
};

/** The path a redirect() call threw. */
const redirectOf = async (run: Promise<unknown>) =>
  run.then(
    () => "no redirect",
    (error: Error) => error.message.replace("NEXT_REDIRECT:", ""),
  );

async function pendingAgent(name = "Research agent") {
  const client = await newAgentClient(handler);
  const registered = await client.register(["search_evidence", "draft_reply"], {}, { name });
  const code: string = registered.body.approval.user_code;
  const link = new URL(registered.body.approval.verification_uri_complete);
  return { client, code, params: Object.fromEntries(link.searchParams) };
}

describe("approval page", () => {
  it("sends a signed-out visitor to sign in and back with the request intact", async () => {
    as("");
    const { params } = await pendingAgent();
    const target = await redirectOf(render(params));
    const next = new URL(target, ORIGIN).searchParams.get("next")!;
    expect(target.startsWith("/sign-in?next=")).toBe(true);
    expect(safeNext(next)).toBe(next);
    expect(Object.fromEntries(new URL(next, ORIGIN).searchParams)).toEqual(params);
  });

  it("shows untrusted names as text and each capability in plain words, without filling in the code", async () => {
    const user = await signIn(handler, otpSpy);
    as(user.cookie);
    const { code, params } = await pendingAgent('Claude "admin" & co');
    const html = await render(params);
    expect(html).toContain("Claude &quot;admin&quot; &amp; co");
    expect(html).toContain("Test laptop");
    expect(html).toContain("Search the evidence saved in your workspace.");
    expect(html).toContain("Write a reply as text");
    expect(html).toContain('name="user_code"');
    expect(html).not.toContain(`name="user_code" value="${code}"`);
    expect(html).toContain("Approve");
    expect(html).toContain("Cancel");
  });

  it("shows nothing about an agent without a live code", async () => {
    const user = await signIn(handler, otpSpy);
    as(user.cookie);
    const { params } = await pendingAgent("Hidden agent");
    const html = await render({ ...params, code: "AAAA-AAAA" });
    expect(html).not.toContain("Hidden agent");
    expect(html).toContain("not valid or has expired");
  });

  it("asks for a new sign-in when the session is old", async () => {
    const user = await signIn(handler, otpSpy);
    as(user.cookie);
    for (const row of state.db.session!.filter((s) => s.userId === user.userId)) row.createdAt = new Date(Date.now() - 3_600_000);
    const html = await render((await pendingAgent()).params);
    expect(html).toContain("sign in again");
    expect(html).not.toContain('value="approve"');
  });

  it("approves only with the typed code, lists the agent, then removes it", async () => {
    const owner = await signIn(handler, otpSpy);
    const other = await signIn(handler, otpSpy);
    as(owner.cookie);
    const { client, code, params } = await pendingAgent("Listed agent");
    const fields = { agent_id: client.agentId, link_code: code, decision: "approve", capability: ["search_evidence"] };

    const wrong = await redirectOf(actions.decideAgent(form({ ...fields, user_code: "AAAA-AAAA" })));
    expect(wrong).toContain("result=invalid_user_code");
    expect(await render({ ...params, result: "invalid_user_code" })).toContain("That code does not match");
    for (const result of ["constructor", "made_up"]) expect(await render({ ...params, result }), result).not.toContain('role="status"');
    expect(await render({ ...params, result: "failed" })).toContain("That did not work");

    expect(await redirectOf(actions.decideAgent(form({ ...fields, user_code: code })))).toBe("/device/capabilities?result=approved");
    const listed = await render();
    expect(listed).toContain("Listed agent");
    expect(listed).toContain("Search the evidence saved in your workspace.");
    expect(listed).not.toContain("Write a reply as text");

    as(other.cookie);
    expect(await render()).not.toContain("Listed agent");
    expect(await redirectOf(actions.revokeAgent(form({ agent_id: client.agentId })))).not.toContain("result=revoked");

    as(owner.cookie);
    expect(await redirectOf(actions.revokeAgent(form({ agent_id: client.agentId })))).toBe("/device/capabilities?result=revoked");
    expect(await render()).not.toContain("Listed agent");
  });

  it("cancels a request", async () => {
    const user = await signIn(handler, otpSpy);
    as(user.cookie);
    const { client, code } = await pendingAgent();
    const target = await redirectOf(actions.decideAgent(form({ agent_id: client.agentId, link_code: code, decision: "deny" })));
    expect(target).toBe("/device/capabilities?result=denied");
    expect(state.db.agent!.find((a) => a.id === client.agentId)!.status).toBe("rejected");
  });
});
