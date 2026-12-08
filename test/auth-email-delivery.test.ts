import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resolveOtpDelivery,
  sendSignInCode,
} from "@/lib/auth/email";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("resolveOtpDelivery", () => {
  it("defaults unset or empty to resend", () => {
    expect(resolveOtpDelivery(undefined)).toBe("resend");
    expect(resolveOtpDelivery("")).toBe("resend");
    expect(resolveOtpDelivery("   ")).toBe("resend");
  });

  it("selects log and resend explicitly, case-insensitively", () => {
    expect(resolveOtpDelivery("log")).toBe("log");
    expect(resolveOtpDelivery(" LOG ")).toBe("log");
    expect(resolveOtpDelivery("Resend")).toBe("resend");
  });

  it("throws on an unknown value instead of falling back", () => {
    expect(() => resolveOtpDelivery("mailgun")).toThrow(
      /VANTAGE_OTP_DELIVERY/,
    );
  });
});

describe("sendSignInCode delivery paths", () => {
  it("log delivery writes the code to logs and sends nothing", async () => {
    vi.stubEnv("VANTAGE_OTP_DELIVERY", "log");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await sendSignInCode("user@example.com", "123456");

    expect(info).toHaveBeenCalledWith(
      "[auth] sign-in code for user@example.com: 123456",
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("log delivery works even with NODE_ENV=production (NODE_ENV never consulted)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VANTAGE_OTP_DELIVERY", "log");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    await expect(
      sendSignInCode("user@example.com", "654321"),
    ).resolves.toBeUndefined();
    expect(info).toHaveBeenCalled();
  });

  it("resend delivery without RESEND_API_KEY throws, fail-closed", async () => {
    vi.stubEnv("VANTAGE_OTP_DELIVERY", "resend");
    vi.stubEnv("RESEND_API_KEY", "");
    await expect(
      sendSignInCode("user@example.com", "123456"),
    ).rejects.toThrow(/RESEND_API_KEY/);
  });

  it("unset delivery without a key throws too — even in a non-production NODE_ENV", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VANTAGE_OTP_DELIVERY", "");
    vi.stubEnv("RESEND_API_KEY", "");
    await expect(
      sendSignInCode("user@example.com", "123456"),
    ).rejects.toThrow(/RESEND_API_KEY/);
  });

  it("resend delivery posts to the Resend API with the from-address and code", async () => {
    vi.stubEnv("VANTAGE_OTP_DELIVERY", "resend");
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    vi.stubEnv("AUTH_EMAIL_FROM", "Vantage <test@vantage.app>");
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response("{}", { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    await sendSignInCode("user@example.com", "246800");

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [
      string,
      RequestInit & { headers: Record<string, string> },
    ];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.headers.Authorization).toBe("Bearer re_test_key");
    expect(String(init.body)).toContain("246800");
    expect(String(init.body)).toContain("test@vantage.app");
  });

  it("resend delivery surfaces a non-ok API response as a thrown error", async () => {
    vi.stubEnv("VANTAGE_OTP_DELIVERY", "resend");
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("nope", { status: 422 })),
    );

    await expect(
      sendSignInCode("user@example.com", "123456"),
    ).rejects.toThrow(/422/);
  });

  it("source never consults NODE_ENV for delivery selection", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("lib/auth/email.ts", "utf8");
    // The delivery choice must not read process.env.NODE_ENV anywhere —
    // comments naming the rule are fine, code paths are not.
    expect(source).not.toMatch(/process\.env\.NODE_ENV/);
  });
});
