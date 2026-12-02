import type { Metadata } from "next";

import { safeNext } from "@/lib/auth/safe-next";

import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = {
  title: "Sign in",
  robots: { index: false },
};

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next } = await searchParams;

  return (
    <main className="min-h-screen bg-slate-50 px-6 py-10 text-slate-950">
      <div className="mx-auto max-w-md rounded-lg border border-slate-200 bg-white p-6">
        <h1 className="text-xl font-semibold text-slate-950">Sign in to ContextForDev</h1>
        <p className="mt-2 text-sm text-slate-600">We email you a six-digit code. No password.</p>
        <SignInForm next={safeNext(next)} />
      </div>
    </main>
  );
}
