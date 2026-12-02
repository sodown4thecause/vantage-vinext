import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Scans the built extension for secret-like literals. Skipped until `wxt build`
// produces `.output/chrome-mv3`; run after a build to prove the bundle is clean.
const OUTPUT_DIR = fileURLToPath(new URL("../.output/chrome-mv3", import.meta.url));

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN (RSA|EC|OPENSSH|DSA|PGP) PRIVATE KEY-----/,
  /sk-[A-Za-z0-9]{20,}/,
  /AKIA[0-9A-Z]{16}/,
  /gh[pousr]_[A-Za-z0-9]{30,}/,
  /xox[baprs]-[A-Za-z0-9-]{10,}/,
  /(password|secret|api[_-]?key)\s*[:=]\s*['"][^'"]{8,}['"]/i,
  /postgres(ql)?:\/\/[^/]+\S*@/,
  /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/,
];

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const files = existsSync(OUTPUT_DIR)
  ? walk(OUTPUT_DIR).filter((f) => /\.(js|mjs|json|html|css)$/.test(f))
  : [];

describe.skipIf(files.length === 0)("bundle contains no secrets", () => {
  it("no secret-like literals appear anywhere in the built output", () => {
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      for (const pattern of SECRET_PATTERNS) {
        expect(content, `secret-like pattern ${pattern} matched in ${file}`).not.toMatch(
          pattern,
        );
      }
    }
  });
});
