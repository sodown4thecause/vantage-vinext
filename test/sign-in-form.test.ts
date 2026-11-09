import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { SignInFormView, type SignInFormViewProps } from "@/app/sign-in/sign-in-form";

const base: SignInFormViewProps = {
  step: "email",
  email: "",
  code: "",
  error: null,
  busy: false,
  onEmailChange: () => {},
  onCodeChange: () => {},
  onSendCode: () => {},
  onVerifyCode: () => {},
};

function render(overrides: Partial<SignInFormViewProps> = {}): string {
  return renderToStaticMarkup(createElement(SignInFormView, { ...base, ...overrides }));
}

describe("SignInFormView", () => {
  it("asks for the email with a labelled, autocompletable field", () => {
    const html = render();
    expect(html).toContain('for="email"');
    expect(html).toContain('id="email"');
    expect(html).toContain('type="email"');
    // React serialises these as camelCase in static markup; HTML attributes are case-insensitive.
    expect(html).toMatch(/autocomplete="email"/i);
    expect(html).toContain("Email me a code");
  });

  it("asks for a six-digit code tied to the email that received it", () => {
    const html = render({ step: "code", email: "ada@example.com" });
    expect(html).toContain('id="code"');
    expect(html).toMatch(/inputmode="numeric"/i);
    expect(html).toMatch(/autocomplete="one-time-code"/i);
    expect(html).toMatch(/maxlength="6"/i);
    expect(html).toContain("ada@example.com");
    expect(html).toContain("Sign in");
  });

  it("announces an error and points the field at it", () => {
    const html = render({ error: "That code did not work." });
    expect(html).toContain('role="alert"');
    expect(html).toContain("That code did not work.");
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="sign-in-error"');
    expect(html).toContain('id="sign-in-error"');
  });

  it("does not claim an error when there is none", () => {
    const html = render();
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain('aria-invalid="true"');
  });

  it("marks the submit button busy and disabled while a request is in flight", () => {
    const html = render({ busy: true });
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('disabled=""');
    expect(html).toContain("Sending…");
  });

  it("marks the code submit busy as well", () => {
    const html = render({ step: "code", email: "ada@example.com", busy: true });
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("Checking…");
  });
});
