import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

/**
 * Scaffold smoke tests (Slice #1). They exist to prove the CI baseline runs —
 * the port slices replace these with real tests over real modules.
 */

describe("scaffold baseline", () => {
  it("runs a trivial assertion", () => {
    expect(1 + 1).toBe(2);
  });

  it("keeps the worker name pinned and nodejs_compat on in cloudflare.config.ts", async () => {
    const src = await readFile(
      new URL("../cloudflare.config.ts", import.meta.url),
      "utf8",
    );
    expect(src).toContain('"vantage-vinext"');
    expect(src).toContain("nodejs_compat");
  });

  it("keeps the Agents SDK out until Slice 7 (pinning lands there)", async () => {
    const pkg = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    );
    expect(Object.keys(pkg.dependencies)).not.toContain("agents");
  });
});
