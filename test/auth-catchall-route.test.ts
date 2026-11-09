import { afterEach, describe, expect, it, vi } from "vitest";

const originalDatabaseUrl = process.env.DATABASE_URL;
const originalPostgresUrl = process.env.POSTGRES_URL;

afterEach(() => {
  if (originalDatabaseUrl === undefined) {
    delete process.env.DATABASE_URL;
  } else {
    process.env.DATABASE_URL = originalDatabaseUrl;
  }
  if (originalPostgresUrl === undefined) {
    delete process.env.POSTGRES_URL;
  } else {
    process.env.POSTGRES_URL = originalPostgresUrl;
  }
  vi.resetModules();
});

describe("/api/auth/[...all] availability", () => {
  it("returns 503 JSON when DATABASE_URL and POSTGRES_URL are unset", async () => {
    delete process.env.DATABASE_URL;
    delete process.env.POSTGRES_URL;

    const { GET } = await import("@/app/api/auth/[...all]/route");
    const response = await GET(new Request("http://localhost/api/auth/session"));

    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ error: "auth_unavailable" });
  });

  it("returns 503 JSON for POST when database config is missing", async () => {
    delete process.env.DATABASE_URL;
    delete process.env.POSTGRES_URL;

    const { POST } = await import("@/app/api/auth/[...all]/route");
    const response = await POST(
      new Request("http://localhost/api/auth/sign-in/email-otp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ error: "auth_unavailable" });
  });
});
