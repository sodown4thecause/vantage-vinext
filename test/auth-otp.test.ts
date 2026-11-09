import { afterEach, describe, expect, it, vi } from "vitest";
import { describeWithDb } from "./helpers/db";
import { getAuth } from "@/lib/auth/server";

/** The dev email sink logs the code; the test reads it back from there. */
function codeFor(spy: ReturnType<typeof vi.spyOn>, email: string): string {
  const line = spy.mock.calls
    .map((call: unknown[]) => String(call[0] ?? ""))
    .find((text: string) => text.includes(email));
  if (!line) throw new Error(`no sign-in code was sent to ${email}`);
  const match = /:\s*(\d{6})\s*$/.exec(line);
  if (!match) throw new Error(`could not parse a code from: ${line}`);
  return match[1]!;
}

function uniqueEmail(): string {
  return `otp-${crypto.randomUUID()}@example.com`;
}

describeWithDb("email OTP sign-in", () => {
  afterEach(() => vi.restoreAllMocks());

  it("creates a user on first sign-in with the emailed code", async () => {
    const spy = vi.spyOn(console, "info").mockImplementation(() => {});
    const auth = getAuth();
    const email = uniqueEmail();

    await auth.api.sendVerificationOTP({
      body: { email, type: "sign-in" },
    });

    const result = await auth.api.signInEmailOTP({
      body: { email, otp: codeFor(spy, email) },
    });

    expect(result.user?.email).toBe(email);
    expect(result.token).toEqual(expect.any(String));
  });

  it("rejects a code that was not issued", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const auth = getAuth();
    const email = uniqueEmail();

    await auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } });

    await expect(
      auth.api.signInEmailOTP({ body: { email, otp: "000000" } }),
    ).rejects.toThrow();
  });
});
