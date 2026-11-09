import { describe, expect, it, vi } from "vitest";
import { describeWithDb } from "./helpers/db";
import { ensureWorkspaceForUser } from "@/lib/auth/workspace";
import { getSessionUser } from "@/lib/auth/session";
import { getAuth } from "@/lib/auth/server";

function codeFrom(spy: ReturnType<typeof vi.spyOn>, email: string): string {
  const line = spy.mock.calls
    .map((call: unknown[]) => String(call[0] ?? ""))
    .find((text: string) => text.includes(email));
  const match = line ? /:\s*(\d{6})\s*$/.exec(line) : null;
  if (!match) throw new Error(`no code for ${email}`);
  return match[1]!;
}

describeWithDb("workspace on sign-in", () => {
  it("creates exactly one workspace per user", async () => {
    const userId = `user-${crypto.randomUUID()}`;
    const first = await ensureWorkspaceForUser(userId, "ada@example.com");
    const second = await ensureWorkspaceForUser(userId, "ada@example.com");
    expect(second).toBe(first);
  });

  it("returns null without a session", async () => {
    const user = await getSessionUser(new Request("http://localhost:3000/"));
    expect(user).toBeNull();
  });

  it("resolves the workspace from a real session cookie", async () => {
    const spy = vi.spyOn(console, "info").mockImplementation(() => {});
    const email = `session-${crypto.randomUUID()}@example.com`;
    const auth = getAuth();

    const sent = await auth.handler(
      new Request("http://localhost:3000/api/auth/email-otp/send-verification-otp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, type: "sign-in" }),
      }),
    );
    expect(sent.status).toBe(200);

    const signedIn = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/email-otp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, otp: codeFrom(spy, email) }),
      }),
    );
    expect(signedIn.status).toBe(200);

    const cookie = signedIn.headers
      .getSetCookie()
      .map((value) => value.split(";")[0]!)
      .join("; ");
    expect(cookie).toContain("better-auth");

    const user = await getSessionUser(
      new Request("http://localhost:3000/", { headers: { cookie } }),
    );
    expect(user?.email).toBe(email);
    expect(user?.workspaceId).toMatch(/^[0-9a-f-]{36}$/);
  }, 30_000);
});
