import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { emailOTP } from "better-auth/plugins";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { getDb, schema } from "@/lib/db/client";
import { agentAuthEnabled, vantageAgentAuth } from "./agent-auth";
import { sendSignInCode } from "./email";
import { isInvitedEmail, isInviteRequired } from "./invite";

let instance: ReturnType<typeof createAuth> | undefined;

const DEV_AUTH_SECRET = "dev-better-auth-secret-change-me";

/**
 * Production/staging must configure a real signing secret. Tests and local
 * development keep the deterministic dev fallback; every other environment
 * fails closed rather than silently signing sessions with a public literal.
 */
export function resolveAuthSecret(
  env: Record<string, string | undefined> = process.env,
): string {
  const configured =
    env.BETTER_AUTH_SECRET?.trim() || env.AUTH_SECRET?.trim();
  if (configured) return configured;
  if (env.NODE_ENV === "test" || env.NODE_ENV === "development") {
    return DEV_AUTH_SECRET;
  }
  throw new Error(
    "BETTER_AUTH_SECRET or AUTH_SECRET must be configured outside test/local development",
  );
}

/**
 * The two OTP endpoints that can bring an account into existence. Gating the
 * send endpoint rejects before any code is emailed; gating the sign-in
 * endpoint rejects code verification for a code that slipped through.
 */
const OTP_SIGN_IN_PATHS = new Set([
  "/email-otp/send-verification-otp",
  "/sign-in/email-otp",
]);

function createAuth() {
  const secret = resolveAuthSecret();
  const db = getDb();
  // Off by default: the Agent Auth tables come from a pending migration.
  const agentAuthOn = agentAuthEnabled();
  const plugins = [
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
  ];
  if (agentAuthOn) (plugins as BetterAuthPlugin[]).push(vantageAgentAuth());
  return betterAuth({
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
        ...(agentAuthOn && {
          agent: schema.agent,
          agentHost: schema.agentHost,
          agentCapabilityGrant: schema.agentCapabilityGrant,
          approvalRequest: schema.approvalRequest,
          agentAuthReplay: schema.agentAuthReplay,
        }),
      },
    }),
    secret,
    baseURL:
      process.env.BETTER_AUTH_URL?.trim() ||
      process.env.NEXT_PUBLIC_APP_URL?.trim() ||
      "http://localhost:3000",
    emailAndPassword: {
      enabled: false,
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Invite gate (fail-closed): reject OTP sign-in requests for emails
        // that are not on SIGNUP_ALLOWLIST before any code is sent. Env is
        // read per request so the gate can be toggled without rebuilding.
        if (!OTP_SIGN_IN_PATHS.has(ctx.path)) return;
        const required = isInviteRequired(process.env.INVITE_REQUIRED);
        if (!required) return;
        const email =
          typeof ctx.body?.email === "string" ? ctx.body.email : "";
        if (!isInvitedEmail(email, process.env.SIGNUP_ALLOWLIST, required)) {
          throw new APIError("FORBIDDEN", {
            message:
              "Sign-up is invite-only; this email is not on the allowlist",
          });
        }
      }),
    },
    plugins,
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
