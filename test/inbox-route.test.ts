import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DEV = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";

const listInbox = vi.fn();
vi.mock("@/lib/inbox/store", () => ({ listInbox }));

const get = async (query: string) => {
  const { GET } = await import("@/app/api/workspace/inbox/route");
  return GET(new Request(`https://vantage.test/api/workspace/inbox${query}`));
};

beforeEach(() => {
  vi.stubEnv("VANTAGE_BACKEND", "memory");
  listInbox.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/workspace/inbox", () => {
  it("returns an empty page without a database, uncached", async () => {
    const res = await get(`?workspaceId=${DEV}&status=all&platform=github&sort=best&limit=10`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json() as { items: unknown[]; nextCursor: unknown; counts: Record<string, number> };
    expect(body.items).toEqual([]);
    expect(body.nextCursor).toBeNull();
    expect(body.counts.github).toBe(0);
  }, 30_000); // the first import is cold

  it("only exports GET", async () => {
    const route = await import("@/app/api/workspace/inbox/route");
    expect(Object.keys(route).filter(name => /^[A-Z]+$/.test(name))).toEqual(["GET"]);
  });

  it.each([
    "", "?workspaceId=nope", `?workspaceId=${DEV}&platform=myspace`, `?workspaceId=${DEV}&status=done`,
    `?workspaceId=${DEV}&limit=500`, `?workspaceId=${DEV}&extra=1`, `?workspaceId=${DEV}&workspaceId=${DEV}`,
    `?workspaceId=${DEV}&cursor=bad`,
  ])("400s for %s", async (query) => {
    expect((await get(query)).status).toBe(400);
  });

  it("refuses another workspace", async () => {
    expect((await get(`?workspaceId=${OTHER}`)).status).toBe(403);
  });

  it("reads the authorized workspace from the database backend and hides errors", async () => {
    vi.stubEnv("VANTAGE_BACKEND", "neon");
    vi.resetModules();
    vi.doMock("@/lib/auth/session", () => ({ getSessionUser: async () => ({ userId: "u", workspaceId: DEV }) }));
    listInbox.mockResolvedValue({ items: [], nextCursor: null, counts: {} });
    expect((await get(`?workspaceId=${DEV}`)).status).toBe(200);
    expect(listInbox).toHaveBeenCalledWith(DEV, expect.objectContaining({ status: "new", sort: "newest", limit: 30 }));
    expect((await get(`?workspaceId=${OTHER}`)).status).toBe(403);
    expect(listInbox).toHaveBeenCalledTimes(1);

    listInbox.mockRejectedValue(new Error("secret connection string"));
    const failed = await get(`?workspaceId=${DEV}`);
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: "request_failed" });
    vi.doUnmock("@/lib/auth/session");
  });
});
