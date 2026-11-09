import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { emailOTP } from "better-auth/plugins";
import { getDb, schema } from "@/lib/db/client";
import { sendSignInCode } from "./email";

let instance: ReturnType<typeof createAuth> | undefined;

function createAuth() {
  const db = getDb();
  return betterAuth({
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
      },
    }),
    secret:
      process.env.BETTER_AUTH_SECRET?.trim() ||
      process.env.AUTH_SECRET?.trim() ||
      "dev-better-auth-secret-change-me",
    baseURL:
      process.env.BETTER_AUTH_URL?.trim() ||
      process.env.NEXT_PUBLIC_APP_URL?.trim() ||
      "http://localhost:3000",
    emailAndPassword: {
      enabled: false,
    },
    plugins: [
      emailOTP({
        async sendVerificationOTP({ email, otp, type }) {
          if (type === "sign-in") {
            await sendSignInCode(email, otp);
            return;
          }
          // For now only sign-in is supported in this slice
          await sendSignInCode(email, otp);
        },
        otpLength: 6,
        expiresIn: 300, // 5 minutes
      }),
    ],
    session: {
      expiresIn: 60 * 60 * 24 * 30, // 30 days
      updateAge: 60 * 60 * 24, // update every day
    },
    advanced: {
      database: {
        generateId: () => crypto.randomUUID(),
      },
    },
    logger: {
      disabled: process.env.NODE_ENV === "production",
    },
  });
}

/**
 * Better Auth instance built lazily. Construction touches the DB adapter
 * configuration; deferring avoids import-time failures in scripts/tests.
 */
export function getAuth(): ReturnType<typeof createAuth> {
  if (!instance) {
    instance = createAuth();
  }
  return instance;
}

export type AuthSession = Awaited<
  ReturnType<ReturnType<typeof createAuth>["api"]["getSession"]>
>;
export type AuthUser = NonNullable<AuthSession>["user"];
