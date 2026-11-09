import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A preview/CI Worker without DATABASE_URL must read as "signed out": the
// session helper is the single place a request becomes a person, so throwing
// here turns every workspace page into a 500 instead of its fail-closed state.
vi.mock("@/lib/auth/server", () => ({
  getAuth: () => {
    throw new Error("DATABASE_URL is not configured");
  },
}));

import { getSessionUser } from "@/lib/auth/session";

describe("getSessionUser with an unconfigured auth backend", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns null instead of throwing", async () => {
    await expect(getSessionUser(new Request("http://localhost:3000/"))).resolves.toBeNull();
  });

  it("still reports the failure to the logs", async () => {
    await getSessionUser(new Request("http://localhost:3000/"));
    expect(console.error).toHaveBeenCalledWith(
      "session lookup failed",
      expect.objectContaining({ message: "DATABASE_URL is not configured" }),
    );
  });
});
