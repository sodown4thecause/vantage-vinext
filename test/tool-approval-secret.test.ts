import { describe, expect, it } from "vitest";

import {
  MIN_TOOL_APPROVAL_SECRET_LENGTH,
  resolveToolApprovalSecret,
} from "@/lib/chat/tool-approval-secret";

const STRONG_SECRET = "s".repeat(MIN_TOOL_APPROVAL_SECRET_LENGTH);
const OTHER_STRONG_SECRET = "b".repeat(MIN_TOOL_APPROVAL_SECRET_LENGTH);

describe("resolveToolApprovalSecret", () => {
  it("prefers TOOL_APPROVAL_SECRET when it is strong", () => {
    const secret = resolveToolApprovalSecret({
      TOOL_APPROVAL_SECRET: STRONG_SECRET,
      BETTER_AUTH_SECRET: OTHER_STRONG_SECRET,
      AUTH_SECRET: "a".repeat(64),
    });
    expect(secret).toBe(STRONG_SECRET);
  });

  it("falls back to BETTER_AUTH_SECRET then AUTH_SECRET", () => {
    expect(
      resolveToolApprovalSecret({
        BETTER_AUTH_SECRET: OTHER_STRONG_SECRET,
        AUTH_SECRET: "a".repeat(64),
      }),
    ).toBe(OTHER_STRONG_SECRET);
    expect(
      resolveToolApprovalSecret({
        AUTH_SECRET: "a".repeat(64),
      }),
    ).toBe("a".repeat(64));
  });

  it("ignores weak secrets and keeps looking for a strong one", () => {
    expect(
      resolveToolApprovalSecret({
        TOOL_APPROVAL_SECRET: "short-secret",
        BETTER_AUTH_SECRET: STRONG_SECRET,
      }),
    ).toBe(STRONG_SECRET);
  });

  it("fails closed in production without a strong secret and never reveals a weak value", () => {
    const weak = "weak-secret-value";
    let message = "";
    try {
      resolveToolApprovalSecret({
        NODE_ENV: "production",
        TOOL_APPROVAL_SECRET: weak,
        VANTAGE_BACKEND: "memory",
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toMatch(/not configured/i);
    expect(message).not.toContain(weak);
  });

  it("allows the deterministic local fallback only for local memory/tests", () => {
    const memoryDev = resolveToolApprovalSecret({
      NODE_ENV: "development",
      VANTAGE_BACKEND: "memory",
    });
    const testEnv = resolveToolApprovalSecret({ NODE_ENV: "test" });
    expect(memoryDev).toBe(testEnv);
    expect(memoryDev.length).toBeGreaterThanOrEqual(
      MIN_TOOL_APPROVAL_SECRET_LENGTH,
    );

    expect(() =>
      resolveToolApprovalSecret({ NODE_ENV: "development" }),
    ).toThrow(/not configured/i);
    expect(() =>
      resolveToolApprovalSecret({ NODE_ENV: "test", VITEST: "true" }),
    ).not.toThrow();
  });
});
