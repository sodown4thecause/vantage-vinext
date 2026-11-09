import { afterEach, describe, expect, it } from "vitest";

/**
 * Contract for POST /api/public/ping, pinned in
 * test/fixtures/parity/contracts.json from the OpenNext baseline
 * (sodown4thecause/vantage@71c667a). The guard is the whole route: it must fail
 * closed (404) unless ENABLE_PUBLIC_PING is exactly "true", and the flag must
 * never be inferred from NODE_ENV.
 */
const ORIGINAL = process.env.ENABLE_PUBLIC_PING;

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.ENABLE_PUBLIC_PING;
  else process.env.ENABLE_PUBLIC_PING = ORIGINAL;
});

async function loadRoute() {
  return await import("@/app/api/public/ping/route");
}

describe("POST /api/public/ping", () => {
  it("fails closed with 404 unless ENABLE_PUBLIC_PING is exactly 'true'", async () => {
    const { POST } = await loadRoute();

    delete process.env.ENABLE_PUBLIC_PING;
    const disabled = await POST();
    expect(disabled.status).toBe(404);
    expect(await disabled.json()).toEqual({ error: "not_found" });

    // Only the exact string "true" unlocks it: any other value stays 404.
    process.env.ENABLE_PUBLIC_PING = "1";
    expect((await POST()).status).toBe(404);
  });

  it("returns 200 JSON { ok: true } when enabled", async () => {
    process.env.ENABLE_PUBLIC_PING = "true";
    const { POST } = await loadRoute();

    const res = await POST();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual({ ok: true });
  });
});
