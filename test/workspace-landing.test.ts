import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_WORKSPACE_ID = "00000000-0000-4000-8000-000000000002";

const session: { current: { userId: string; email: string; workspaceId: string } | null } = {
  current: null,
};

vi.mock("@/lib/auth/session", () => ({
  getSessionUser: async () => session.current,
  getCurrentSessionUser: async () => session.current,
}));

/**
 * The post-auth landing contract: safeNext's default target is `/workspace`
 * with no id, so the workspace routes themselves have to resolve the caller's
 * workspace from the session. Without that, signing in lands on the marketing
 * home page and the console is unreachable by its own default URL.
 *
 * An absent parameter is the only thing that counts as a landing. A supplied
 * value, including an empty or whitespace-only one, is a link and has to be a
 * UUID the caller can access.
 */
beforeEach(async () => {
  session.current = {
    userId: "dev-user",
    email: "dev@example.com",
    workspaceId: DEV_WORKSPACE_ID,
  };
  process.env.VANTAGE_BACKEND = "memory";
  vi.resetModules();
  const { resetMemoryScanStore } = await import("@/lib/scan/memory-repository");
  resetMemoryScanStore();
  const { resetMemoryApprovalsStore } = await import("@/lib/approvals/memory-service");
  resetMemoryApprovalsStore();
  const { resetMemoryStores } = await import("@/lib/workspace/memory-backend");
  resetMemoryStores();
});

async function redirectFrom(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    const message = (error as Error).message ?? "";
    return message.startsWith("NEXT_REDIRECT:") ? message.slice("NEXT_REDIRECT:".length) : null;
  }
}

async function liveBackend() {
  delete process.env.VANTAGE_BACKEND;
  vi.resetModules();
  return import("@/lib/workspace/access");
}

describe("workspace landing without an id", () => {
  it("is what the sign-in default target points at", async () => {
    const { safeNext } = await import("@/lib/auth/safe-next");
    expect(safeNext(undefined)).toBe("/workspace");
  });

  it("renders the console for the caller's workspace instead of bouncing home", async () => {
    const { default: WorkspacePage } = await import("@/app/workspace/page");
    const element = await WorkspacePage({ searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(element);

    expect(html).toContain("Workspace chat");
    expect(html).toContain(`?workspaceId=${DEV_WORKSPACE_ID}`);
  });

  it("resolves the same way for a lane route", async () => {
    const { default: SeoWorkspacePage } = await import("@/app/workspace/seo/page");
    const element = await SeoWorkspacePage({ searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(element);

    expect(html).toContain(`?workspaceId=${DEV_WORKSPACE_ID}`);
  });

  it("treats a supplied but empty id as a bad link, not a landing", async () => {
    const { default: WorkspacePage } = await import("@/app/workspace/page");
    for (const value of ["", "   ", ["", DEV_WORKSPACE_ID]]) {
      expect(
        await redirectFrom(WorkspacePage({ searchParams: Promise.resolve({ workspaceId: value }) })),
        JSON.stringify(value),
      ).toBe("/");
    }
  });

  it("still sends a malformed id home rather than resolving it", async () => {
    const { default: WorkspacePage } = await import("@/app/workspace/page");
    const target = await redirectFrom(
      WorkspacePage({ searchParams: Promise.resolve({ workspaceId: "not-a-uuid" }) }),
    );
    expect(target).toBe("/");
  });

  it("still fails closed for someone else's workspace", async () => {
    const { default: WorkspacePage } = await import("@/app/workspace/page");
    const element = await WorkspacePage({
      searchParams: Promise.resolve({ workspaceId: OTHER_WORKSPACE_ID }),
    });
    expect(renderToStaticMarkup(element)).toContain("Unable to load this workspace");
  });
});

describe("landing resolution is not a bypass", () => {
  it("denies an id-less request with no session on the live backend", async () => {
    session.current = null;
    const { authorizeWorkspace } = await liveBackend();

    const result = await authorizeWorkspace(
      undefined,
      new Request("http://localhost:3000/workspace"),
    );
    expect(result).toEqual({ ok: false, status: 401 });
  });

  it("sends a signed-out visitor without an id home, as before", async () => {
    session.current = null;
    await liveBackend();
    const { default: WorkspacePage } = await import("@/app/workspace/page");

    const target = await redirectFrom(WorkspacePage({ searchParams: Promise.resolve({}) }));
    expect(target).toBe("/");
  });

  it("resolves the session workspace and rejects a different one", async () => {
    const { authorizeWorkspace } = await liveBackend();

    expect(await authorizeWorkspace(undefined, new Request("http://localhost/workspace"))).toEqual({
      ok: true,
      userId: "dev-user",
      workspaceId: DEV_WORKSPACE_ID,
    });
    expect(
      await authorizeWorkspace(OTHER_WORKSPACE_ID, new Request("http://localhost/workspace")),
    ).toEqual({ ok: false, status: 403 });
  });

  it("rejects a supplied empty id instead of resolving it", async () => {
    const { authorizeWorkspace } = await liveBackend();

    expect(await authorizeWorkspace("", new Request("http://localhost/workspace"))).toEqual({
      ok: false,
      status: 403,
    });
  });
});