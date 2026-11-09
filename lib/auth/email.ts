export interface SendSignInCodeInput {
  to: string;
  code: string;
}

export async function sendSignInCode(
  to: string,
  code: string,
): Promise<void> {
  if (process.env.NODE_ENV !== "production") {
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
