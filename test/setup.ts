import fs from "node:fs";
import path from "node:path";
import { configureLocalNeonFetch } from "./helpers/neon-local";

/**
 * Vitest runs outside the Worker runtime, so `.env.local` / `.env.test.local`
 * are read by hand. Existing values win, so a shell export overrides the file.
 */
for (const file of [".env.local", ".env.test.local"]) {
  const full = path.join(process.cwd(), file);
  if (!fs.existsSync(full)) continue;
  for (const line of fs.readFileSync(full, "utf8").split("\n")) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!match) continue;
    const [, key, raw] = match;
    if (process.env[key] !== undefined) continue;
    process.env[key] = raw.replace(/^['"]|['"]$/g, "");
  }
}

configureLocalNeonFetch();

/**
 * OTP delivery is explicit (never inferred from NODE_ENV), and tests have no
 * Resend key: log the code instead. Existing values win, so a test file can
 * override per case with vi.stubEnv.
 */
process.env.VANTAGE_OTP_DELIVERY ??= "log";

