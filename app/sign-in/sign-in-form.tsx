"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/**
 * Two steps, one page: request a code, then enter it. The server issues the
 * code and sets the session cookie; nothing here decides who is signed in.
 */
async function postJson(
  path: string,
  body: unknown,
): Promise<{ ok: boolean; message?: string }> {
  try {
    const response = await fetch(`/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
    });
    if (response.ok) return { ok: true };
    const data = (await response.json().catch(() => null)) as {
      message?: unknown;
    } | null;
    return {
      ok: false,
      message:
        typeof data?.message === "string" ? data.message : "Something went wrong.",
    };
  } catch {
    return { ok: false, message: "Network error. Try again." };
  }
}

export function SignInForm({ next }: { next: string }) {
  const router = useRouter();
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function sendCode(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const result = await postJson("/email-otp/send-verification-otp", {
      email,
      type: "sign-in",
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.message ?? "Could not send the code.");
      return;
    }
    setStep("code");
  }

  async function verifyCode(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const result = await postJson("/sign-in/email-otp", { email, otp: code });
    setBusy(false);
    if (!result.ok) {
      setError(result.message ?? "That code did not work.");
      return;
    }
    router.push(next);
    router.refresh();
  }

  return (
    <div className="mt-6 space-y-4">
      {step === "email" ? (
        <form onSubmit={sendCode} className="space-y-3">
          <label className="block text-sm font-medium" htmlFor="email">
            Email
          </label>
          <input
            id="email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="w-full rounded border px-3 py-2"
          />
          <button
            type="submit"
            disabled={busy}
            className="rounded bg-black px-4 py-2 text-white disabled:opacity-50"
          >
            {busy ? "Sending…" : "Email me a code"}
          </button>
        </form>
      ) : (
        <form onSubmit={verifyCode} className="space-y-3">
          <p className="text-sm text-gray-600">
            We sent a six-digit code to <strong>{email}</strong>.
          </p>
          <label className="block text-sm font-medium" htmlFor="code">
            Code
          </label>
          <input
            id="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            required
            value={code}
            onChange={(event) => setCode(event.target.value)}
            className="w-full rounded border px-3 py-2 tracking-widest"
          />
          <button
            type="submit"
            disabled={busy}
            className="rounded bg-black px-4 py-2 text-white disabled:opacity-50"
          >
            {busy ? "Checking…" : "Sign in"}
          </button>
        </form>
      )}
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
    </div>
  );
}
