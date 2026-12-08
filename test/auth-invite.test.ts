import { describe, expect, it } from "vitest";
import {
  isInvitedEmail,
  isInviteRequired,
  parseAllowlist,
} from "@/lib/auth/invite";

describe("isInviteRequired", () => {
  it("turns the gate on only for exactly 'true'", () => {
    expect(isInviteRequired("true")).toBe(true);
    expect(isInviteRequired("TRUE")).toBe(true);
    expect(isInviteRequired(" true ")).toBe(true);
  });

  it("leaves the gate off for anything else", () => {
    expect(isInviteRequired(undefined)).toBe(false);
    expect(isInviteRequired("")).toBe(false);
    expect(isInviteRequired("1")).toBe(false);
    expect(isInviteRequired("false")).toBe(false);
    expect(isInviteRequired("yes")).toBe(false);
  });
});

describe("parseAllowlist", () => {
  it("returns an empty set for absent or empty input", () => {
    expect(parseAllowlist(undefined).size).toBe(0);
    expect(parseAllowlist("").size).toBe(0);
    expect(parseAllowlist("   ").size).toBe(0);
  });

  it("trims whitespace around entries", () => {
    expect(parseAllowlist(" a@x.com , b@y.com ")).toEqual(
      new Set(["a@x.com", "b@y.com"]),
    );
  });

  it("is case-insensitive", () => {
    expect(parseAllowlist("Ada@Example.COM")).toEqual(
      new Set(["ada@example.com"]),
    );
  });

  it("drops empty entries from stray commas", () => {
    expect(parseAllowlist("a@x.com,,b@y.com,")).toEqual(
      new Set(["a@x.com", "b@y.com"]),
    );
  });
});

describe("isInvitedEmail", () => {
  it("passes every email when the gate is off", () => {
    expect(isInvitedEmail("anyone@x.com", undefined, false)).toBe(true);
    expect(isInvitedEmail("anyone@x.com", "a@x.com", false)).toBe(true);
  });

  it("rejects everyone when the gate is on and the allowlist is empty", () => {
    expect(isInvitedEmail("a@x.com", undefined, true)).toBe(false);
    expect(isInvitedEmail("a@x.com", "", true)).toBe(false);
    expect(isInvitedEmail("a@x.com", "  ,  ", true)).toBe(false);
  });

  it("accepts allowlisted emails case-insensitively with trimmed input", () => {
    expect(isInvitedEmail("  A@X.com ", "a@x.com, b@y.com", true)).toBe(true);
    expect(isInvitedEmail("b@Y.COM", "a@x.com, b@y.com", true)).toBe(true);
  });

  it("rejects unallowlisted emails when the gate is on", () => {
    expect(isInvitedEmail("stranger@z.com", "a@x.com", true)).toBe(false);
  });
});
