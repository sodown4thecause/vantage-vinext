export interface SendSignInCodeInput {
  to: string;
  code: string;
}

export type OtpDelivery = "resend" | "log";

/**
 * Explicit OTP delivery selector: VANTAGE_OTP_DELIVERY = "resend" | "log",
 * defaulting to "resend". Never inferred from NODE_ENV — staging is a
 * production build too (same rule as app/api/public/ping/route.ts). An
 * unknown value throws rather than falling back, so a typo never silently
 * switches delivery.
 */
export function resolveOtpDelivery(raw: string | undefined): OtpDelivery {
  const value = raw?.trim().toLowerCase();
  if (value === undefined || value === "" || value === "resend") {
    return "resend";
  }
  if (value === "log") return "log";
  throw new Error(
    `Invalid VANTAGE_OTP_DELIVERY "${raw}" — expected "resend" or "log"`,
  );
}

export async function sendSignInCode(
  to: string,
  code: string,
): Promise<void> {
  const delivery = resolveOtpDelivery(process.env.VANTAGE_OTP_DELIVERY);

  if (delivery === "log") {
    // Deliberate choice for staging smoke runs and local dev: the code goes
    // to Worker logs and no email is sent. Never selected from NODE_ENV.
    console.info(`[auth] sign-in code for ${to}: ${code}`);
    return;
  }

  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("RESEND_API_KEY is not configured for production email delivery");
  }

  const from = process.env.AUTH_EMAIL_FROM?.trim() || "Vantage <no-reply@vantage.app>";

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [to],
      subject: "Your Vantage sign-in code",
      text: `Your sign-in code is ${code}\n\nThis code expires in a few minutes.`,
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Failed to send sign-in code: ${res.status} ${body}`);
  }
}
