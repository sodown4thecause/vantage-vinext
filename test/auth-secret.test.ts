import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveAuthSecret } from "@/lib/auth/server";

const DEV_SECRET = "dev-better-auth-secret-change-me";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("auth signing secret resolution", () => {
  it("uses BETTER_AUTH_SECRET, falling back to AUTH_SECRET", () => {
    expect(
      resolveAuthSecret({
        BETTER_AUTH_SECRET: "better",
        AUTH_SECRET: "auth",
        NODE_ENV: "production",
      }),
    ).toBe("better");
    expect(
      resolveAuthSecret({ AUTH_SECRET: "auth", NODE_ENV: "production" }),
    ).toBe("auth");
  });

  it("keeps the deterministic dev fallback for tests and local development", () => {
    expect(resolveAuthSecret({ NODE_ENV: "test" })).toBe(DEV_SECRET);
    expect(resolveAuthSecret({ NODE_ENV: "development" })).toBe(DEV_SECRET);
  });

  it("throws outside test/local development when no secret is configured", () => {
    expect(() => resolveAuthSecret({ NODE_ENV: "production" })).toThrow(
      /BETTER_AUTH_SECRET or AUTH_SECRET/,
    );
    expect(() => resolveAuthSecret({})).toThrow(
      /BETTER_AUTH_SECRET or AUTH_SECRET/,
    );
  });

  it("getAuth fails closed in production when no secret is configured", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("BETTER_AUTH_SECRET", "");
    vi.stubEnv("AUTH_SECRET", "");
    vi.resetModules();

    const { getAuth } = await import("@/lib/auth/server");
    expect(() => getAuth()).toThrow(/BETTER_AUTH_SECRET or AUTH_SECRET/);
  });
});
