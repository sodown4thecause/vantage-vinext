import type { Metadata } from "next";

import { BrandLogo } from "@/components/brand-logo";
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
    <main className="flex min-h-screen flex-col items-center justify-center bg-[#08090b] px-5 py-12 text-neutral-100">
      <div className="w-full max-w-md">
        <div className="mb-8 flex justify-center">
          <BrandLogo markClassName="h-8 w-8" />
        </div>
        <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-6 shadow-2xl shadow-black/30 sm:p-8">
          <h1 className="text-xl font-semibold text-white">Sign in to ContextForDev</h1>
          <p className="mt-2 text-sm text-neutral-400">
            We email you a six-digit code. No password.
          </p>
          <SignInForm next={safeNext(next)} />
        </div>
      </div>
    </main>
  );
}
