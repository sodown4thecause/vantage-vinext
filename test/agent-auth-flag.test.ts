import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { call, emptyDb, newAgentClient, ORIGIN, signIn, type Handler } from "./helpers/agent-auth";

const state = vi.hoisted(() => ({
  db: {} as Record<string, Array<Record<string, any>>>,
  registered: [] as string[],
}));

vi.mock("@/lib/db/client", async () => {
  const schema = await vi.importActual<object>("@/lib/db/schema");
  return { hasDatabaseUrl: () => true, getDb: () => ({}), schema };
});
vi.mock("better-auth/adapters/drizzle", async () => {
  const { memoryAdapter } = await import("better-auth/adapters/memory");
  return {
    drizzleAdapter: (_db: unknown, config: { schema: object }) => {
      state.registered = Object.keys(config.schema);
      return memoryAdapter(state.db);
    },
  };
});

let handler: Handler;
let otpSpy: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_URL", ORIGIN);
  vi.stubEnv("INVITE_REQUIRED", "false");
  otpSpy = vi.spyOn(console, "info").mockImplementation(() => {});
  Object.assign(state.db, emptyDb());
  const { getAuth } = await import("@/lib/auth/server");
  handler = (req) => getAuth().handler(req);
}, 60_000);
afterAll(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each(["", "true", "off"])("Agent Auth with AGENT_AUTH_ENABLED=%j", (value) => {
  beforeAll(() => {
    vi.stubEnv("AGENT_AUTH_ENABLED", value);
  });

  it("404s every new route and endpoint", async () => {
    const { GET } = await import("@/app/.well-known/agent-configuration/route");
    expect((await GET()).status).toBe(404);
    for (const path of ["/agent-configuration", "/capability/list", "/agent/status", "/agent/list"]) {
      expect((await call(handler, "GET", path)).status, path).toBe(404);
    }
    expect((await (await newAgentClient(handler)).register(["search_evidence"])).status).toBe(404);

    const Page = (await import("@/app/device/capabilities/page")).default;
    await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow("NEXT_NOT_FOUND");
    const actions = await import("@/app/device/capabilities/actions");
    await expect(actions.decideAgent(new FormData())).rejects.toThrow("NEXT_REDIRECT:/");
    await expect(actions.revokeAgent(new FormData())).rejects.toThrow("NEXT_REDIRECT:/");
  });

  it("leaves auth as it was: no plugin, no new tables, sign-in works", async () => {
    const { getAuth } = await import("@/lib/auth/server");
    expect(getAuth().options.plugins?.map((p) => p.id)).toEqual(["email-otp"]);
    expect(state.registered).toEqual(["user", "session", "account", "verification"]);
    const user = await signIn(handler, otpSpy);
    expect((await call(handler, "GET", "/get-session", { cookie: user.cookie })).body.user.id).toBe(user.userId);
  });
});
