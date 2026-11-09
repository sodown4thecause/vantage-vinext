import { vi } from "vitest";

import { getAuth } from "@/lib/auth/server";
import { getSessionUser } from "@/lib/auth/session";

export type TestSession = {
  email: string;
  cookie: string;
  userId: string;
  workspaceId: string;
};

function codeFrom(spy: ReturnType<typeof vi.spyOn>, email: string): string {
  const line = spy.mock.calls
    .map((call: unknown[]) => String(call[0] ?? ""))
    .find((text: string) => text.includes(email));
  const match = line ? /:\s*(\d{6})\s*$/.exec(line) : null;
  if (!match) throw new Error(`no sign-in code was sent to ${email}`);
  return match[1]!;
}

/**
 * Signs a fresh user in through the real auth handler and returns their cookie
 * and workspace. Integration tests use this instead of forging sessions, so a
 * change to Better Auth's cookie format cannot silently pass.
 */
export async function signInTestUser(): Promise<TestSession> {
  const email = `user-${crypto.randomUUID()}@example.com`;
  const spy = vi.spyOn(console, "info").mockImplementation(() => {});
  const auth = getAuth();

  try {
    const sent = await auth.handler(
      new Request(
        "http://localhost:3000/api/auth/email-otp/send-verification-otp",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email, type: "sign-in" }),
        },
      ),
    );
    if (sent.status !== 200) {
      throw new Error(`send-verification-otp failed: ${sent.status}`);
    }

    const signedIn = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/email-otp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, otp: codeFrom(spy, email) }),
      }),
    );
    if (signedIn.status !== 200) {
      const body = await signedIn.text().catch(() => "");
      throw new Error(`sign-in failed: ${signedIn.status} ${body}`);
    }

    const cookie = signedIn.headers
      .getSetCookie()
      .map((value) => value.split(";")[0]!)
      .join("; ");

    const user = await getSessionUser(requestWith(cookie));
    if (!user) throw new Error("session cookie did not resolve");
    return { email, cookie, userId: user.userId, workspaceId: user.workspaceId };
  } finally {
    spy.mockRestore();
  }
}

export function requestWith(
  cookie: string,
  url = "http://localhost:3000/",
): Request {
  return new Request(url, { headers: cookie ? { cookie } : {} });
}
