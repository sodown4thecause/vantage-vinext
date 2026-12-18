"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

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

export type SignInStep = "email" | "code";

export type SignInFormViewProps = {
  step: SignInStep;
  email: string;
  code: string;
  error: string | null;
  busy: boolean;
  onEmailChange: (value: string) => void;
  onCodeChange: (value: string) => void;
  onSendCode: (event: FormEvent<HTMLFormElement>) => void;
  onVerifyCode: (event: FormEvent<HTMLFormElement>) => void;
};

const FIELD =
  "w-full rounded-lg border border-white/10 bg-[#0c0d10] px-3 py-2.5 text-neutral-100 placeholder:text-neutral-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]";
const SUBMIT =
  "rounded-lg bg-orange-400 px-4 py-2.5 text-sm font-semibold text-neutral-950 transition-colors hover:bg-orange-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b] disabled:opacity-60";

const ERROR_ID = "sign-in-error";

/** Presentational half, so every step and failure state is testable. */
export function SignInFormView({
  step,
  email,
  code,
  error,
  busy,
  onEmailChange,
  onCodeChange,
  onSendCode,
  onVerifyCode,
}: SignInFormViewProps) {
  const invalid = error
    ? { "aria-invalid": true as const, "aria-describedby": ERROR_ID }
    : {};

  return (
    <div className="mt-6 space-y-4">
      {step === "email" ? (
        <form onSubmit={onSendCode} className="space-y-3">
          <label className="block text-sm font-medium text-neutral-200" htmlFor="email">
            Email
          </label>
          <input
            id="email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(event) => onEmailChange(event.target.value)}
            className={FIELD}
            {...invalid}
          />
          <button type="submit" disabled={busy} aria-busy={busy} className={SUBMIT}>
            {busy ? "Sending…" : "Email me a code"}
          </button>
        </form>
      ) : (
        <form onSubmit={onVerifyCode} className="space-y-3">
          <p className="text-sm text-neutral-400">
            We sent a six-digit code to <strong className="text-neutral-100">{email}</strong>.
          </p>
          <label className="block text-sm font-medium text-neutral-200" htmlFor="code">
            Code
          </label>
          <input
            id="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            value={code}
            onChange={(event) => onCodeChange(event.target.value)}
            className={`${FIELD} tracking-widest`}
            {...invalid}
          />
          <button type="submit" disabled={busy} aria-busy={busy} className={SUBMIT}>
            {busy ? "Checking…" : "Sign in"}
          </button>
        </form>
      )}
      {error ? (
        <p id={ERROR_ID} role="alert" className="text-sm text-red-400">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function SignInForm({ next }: { next: string }) {
  const router = useRouter();
  const [step, setStep] = useState<SignInStep>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function sendCode(event: FormEvent<HTMLFormElement>) {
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

  async function verifyCode(event: FormEvent<HTMLFormElement>) {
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
    <SignInFormView
      step={step}
      email={email}
      code={code}
      error={error}
      busy={busy}
      onEmailChange={setEmail}
      onCodeChange={setCode}
      onSendCode={sendCode}
      onVerifyCode={verifyCode}
    />
  );
}
