import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FORBIDDEN_PERMISSIONS,
  MANIFEST_PERMISSIONS,
} from "../src/lib/manifest-contract";

describe("manifest permission contract (source)", () => {
  it("declares only the sidePanel permission", () => {
    expect([...MANIFEST_PERMISSIONS].sort()).toEqual(["sidePanel"]);
  });

  it("never includes a forbidden browser permission", () => {
    for (const permission of MANIFEST_PERMISSIONS) {
      expect(FORBIDDEN_PERMISSIONS, `forbidden permission: ${permission}`).not.toContain(
        permission,
      );
    }
  });
});

// Integration audit of the actual built manifest. Skipped until `wxt build`
// has produced `.output/chrome-mv3/manifest.json`; the "no secrets in bundle"
// and "manifest audit" acceptance criteria are proven against this real output.
const BUILT_MANIFEST = fileURLToPath(
  new URL("../.output/chrome-mv3/manifest.json", import.meta.url),
);

const manifest = existsSync(BUILT_MANIFEST)
  ? (JSON.parse(readFileSync(BUILT_MANIFEST, "utf8")) as {
      permissions?: string[];
      host_permissions?: string[];
      optional_permissions?: string[];
      optional_host_permissions?: string[];
      content_scripts?: Array<{ matches?: string[] }>;
    })
  : null;

describe("built manifest presence in CI", () => {
  it("requires built manifest artifact when REQUIRE_BUILT_MANIFEST=1", () => {
    if (process.env.REQUIRE_BUILT_MANIFEST === "1") {
      expect(manifest, `Expected built manifest at ${BUILT_MANIFEST}`).not.toBeNull();
    }
  });
});

describe.skipIf(!manifest)("built manifest audit", () => {
  // Exact allowlist: any additional permission, host, optional permission or
  // content script fails the audit. Broad-host *and* merely-unnecessary grants
  // are both review findings, so "contains no forbidden value" is not enough.
  it("declares exactly the sidePanel permission", () => {
    expect(manifest!.permissions ?? []).toEqual(["sidePanel"]);
  });

  it("requests no host permissions", () => {
    expect(manifest!.host_permissions ?? []).toEqual([]);
  });

  it("requests no optional permissions", () => {
    expect(manifest!.optional_permissions ?? []).toEqual([]);
  });

  it("requests no optional host permissions", () => {
    expect(manifest!.optional_host_permissions ?? []).toEqual([]);
  });

  it("declares no content scripts", () => {
    expect(manifest!.content_scripts ?? []).toEqual([]);
  });
});
