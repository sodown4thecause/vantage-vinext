import { afterEach, describe, expect, it, vi } from "vitest";
import { describeWithDb } from "./helpers/db";
import { getAuth } from "@/lib/auth/server";
import { ensureWorkspaceForUser } from "@/lib/auth/workspace";

/**
 * Auth-path tests for the server-side invite gate (lib/auth/invite.ts):
 * the Better Auth before-hook must reject OTP sign-in requests for
 * non-allowlisted emails before any code is sent, and workspace
 * self-provisioning must refuse them too. Gate off = current behavior.
 */

const BASE = "http://localhost:3000/api/auth";

function uniqueEmail(prefix: string): string {
  return `invite-${prefix}-${crypto.randomUUID()}@example.com`;
}

function codeFor(
  spy: ReturnType<typeof vi.spyOn>,
  email: string,
): string {
  const line = spy.mock.calls
    .map((call: unknown[]) => String(call[0] ?? "").toLowerCase())
    .find((text: string) => text.includes(email.toLowerCase()));
  const match = line ? /:\s*(\d{6})\s*$/.exec(line) : null;
  if (!match) throw new Error(`no sign-in code was sent to ${email}`);
  return match[1]!;
}

async function sendOtp(email: string): Promise<Response> {
  return getAuth().handler(
    new Request(`${BASE}/email-otp/send-verification-otp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, type: "sign-in" }),
    }),
  );
}

async function signInWithOtp(
  email: string,
  otp: string,
): Promise<Response> {
  return getAuth().handler(
    new Request(`${BASE}/sign-in/email-otp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, otp }),
    }),
  );
}

describeWithDb("server-side invite gate", () => {
  const saved: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
      delete saved[key];
    }
    vi.restoreAllMocks();
  });

  function setEnv(key: string, value: string | undefined): void {
    if (!(key in saved)) saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  it("lets an allowlisted email complete OTP sign-in and provisioning", async () => {
    setEnv("INVITE_REQUIRED", "true");
    // The allowlist is intentionally untrimmed and uppercase: the gate must
    // trim and case-fold it before matching the generated email.
    const email = uniqueEmail("in").toUpperCase();
    setEnv("SIGNUP_ALLOWLIST", `  ${email} `);

    const spy = vi.spyOn(console, "info").mockImplementation(() => {});
    const sent = await sendOtp(email);
    expect(sent.status).toBe(200);

    const signedIn = await signInWithOtp(email, codeFor(spy, email));
    expect(signedIn.status).toBe(200);
  }, 30_000);

  it("rejects an unallowlisted email before any code is sent", async () => {
    setEnv("INVITE_REQUIRED", "true");
    setEnv("SIGNUP_ALLOWLIST", "invited@example.com");
    const spy = vi.spyOn(console, "info").mockImplementation(() => {});
    const email = uniqueEmail("out");

    const sent = await sendOtp(email);
    expect(sent.status).toBe(403);

    // The rejection must happen before any code is sent: no log line
    // carrying a code exists for this email.
    const logged = spy.mock.calls
      .map((call: unknown[]) => String(call[0] ?? ""))
      .find((text: string) => text.includes(email));
    expect(logged).toBeUndefined();
  }, 30_000);

  it("rejects code verification on the sign-in endpoint when gated", async () => {
    setEnv("INVITE_REQUIRED", "true");
    setEnv("SIGNUP_ALLOWLIST", "invited@example.com");
    vi.spyOn(console, "info").mockImplementation(() => {});
    const email = uniqueEmail("out");

    const signedIn = await signInWithOtp(email, "000000");
    expect(signedIn.status).toBe(403);
  }, 30_000);

  it("fails closed: gate on with an empty allowlist rejects everyone", async () => {
    setEnv("INVITE_REQUIRED", "true");
    setEnv("SIGNUP_ALLOWLIST", undefined);
    vi.spyOn(console, "info").mockImplementation(() => {});
    const email = uniqueEmail("any");

    const sent = await sendOtp(email);
    expect(sent.status).toBe(403);
  }, 30_000);

  it("keeps current behavior when the gate is off", async () => {
    setEnv("INVITE_REQUIRED", undefined);
    setEnv("SIGNUP_ALLOWLIST", undefined);
    const spy = vi.spyOn(console, "info").mockImplementation(() => {});
    const email = uniqueEmail("off");

    const sent = await sendOtp(email);
    expect(sent.status).toBe(200);

    const signedIn = await signInWithOtp(email, codeFor(spy, email));
    expect(signedIn.status).toBe(200);
  }, 30_000);

  it("refuses workspace self-provisioning for an unallowlisted email", async () => {
    setEnv("INVITE_REQUIRED", "true");
    setEnv("SIGNUP_ALLOWLIST", "invited@example.com");
    const email = uniqueEmail("out");

    await expect(
      ensureWorkspaceForUser(`user-${crypto.randomUUID()}`, email),
    ).rejects.toThrow(/allowlist/);
  });

  it("still provisions for an allowlisted email", async () => {
    setEnv("INVITE_REQUIRED", "true");
    setEnv("SIGNUP_ALLOWLIST", "invited@example.com");

    const workspaceId = await ensureWorkspaceForUser(
      `user-${crypto.randomUUID()}`,
      "INVITED@EXAMPLE.COM",
    );
    expect(workspaceId).toMatch(/^[0-9a-f-]{36}$/);
  });
});
