import { describe, expect, it } from "vitest";

import { safeNext } from "@/lib/auth/safe-next";

describe("safeNext", () => {
  it("defaults to the workspace when no target is supplied", () => {
    expect(safeNext(undefined)).toBe("/workspace");
    expect(safeNext("")).toBe("/workspace");
  });

  it("keeps same-origin paths, including query strings", () => {
    expect(safeNext("/workspace/geo?workspaceId=abc")).toBe("/workspace/geo?workspaceId=abc");
    expect(safeNext("/auth-agents?client_id=x&state=y")).toBe("/auth-agents?client_id=x&state=y");
  });

  it("rejects absolute, protocol-relative and backslash targets", () => {
    for (const value of [
      "http://evil.test",
      "https://evil.test",
      "//evil.test",
      "///evil.test",
      "/\\evil.test",
      "\\\\evil.test",
      "javascript:alert(1)",
      "workspace",
    ]) {
      expect(safeNext(value), value).toBe("/workspace");
    }
  });

  it("rejects targets smuggling a backslash behind an allowed prefix", () => {
    expect(safeNext("/workspace\\@evil.test")).toBe("/workspace");
    expect(safeNext("/%5Cevil.test")).toBe("/%5Cevil.test");
  });
});
