import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FORBIDDEN_HOSTS,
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
      content_scripts?: Array<{ matches?: string[] }>;
    })
  : null;

describe.skipIf(!manifest)("built manifest audit", () => {
  it("requests no forbidden browser permission", () => {
    const permissions = manifest!.permissions ?? [];
    expect(permissions).toContain("sidePanel");
    for (const permission of permissions) {
      expect(FORBIDDEN_PERMISSIONS, `forbidden permission: ${permission}`).not.toContain(
        permission,
      );
    }
  });

  it("requests no broad host permission", () => {
    const hosts = manifest!.host_permissions ?? [];
    for (const host of hosts) {
      expect(FORBIDDEN_HOSTS, `forbidden host: ${host}`).not.toContain(host);
    }
    expect(hosts.filter((h) => h.includes("://"))).toEqual([]);
  });

  it("injects no content script into all pages", () => {
    for (const script of manifest!.content_scripts ?? []) {
      for (const match of script.matches ?? []) {
        expect(FORBIDDEN_HOSTS, `forbidden content-script match: ${match}`).not.toContain(
          match,
        );
      }
    }
  });
});
