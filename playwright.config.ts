import { defineConfig, devices } from "@playwright/test";

/**
 * Browser E2E runs against the **built** Worker (`vite preview`, i.e. workerd),
 * never the dev server: the bugs worth catching here only exist in a production
 * build — asset routing, the missing favicon, hydration console errors.
 *
 * `pnpm test:e2e` builds first. Point `PLAYWRIGHT_BASE_URL` at a deployed
 * environment to run the same journeys there; the local preview is then skipped.
 */
const PORT = Number(process.env.PLAYWRIGHT_PORT ?? 4174);
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    {
      // Issue #96: the launch homepage must also pass on a phone-width
      // viewport. Only the landing journey runs here; authenticated workspace
      // journeys stay desktop-only until a slice owns their mobile behavior.
      name: "mobile-chrome",
      use: { ...devices["Pixel 7"] },
      grep: /landing page/,
    },
  ],
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        // `pnpm exec`, not `pnpm start -- …`: pnpm forwards the literal `--`
        // into vite's argv and vite then ignores --port/--strictPort.
        command: `pnpm exec vite preview --host 127.0.0.1 --port ${PORT} --strictPort`,
        // Readiness must be a route that is 200 by design: probing /favicon.ico
        // would hang for the full timeout in the very case the suite exists to
        // catch (a missing favicon).
        url: `${baseURL}/`,
        timeout: 180_000,
        // Never reuse: a leftover preview would silently test an old build.
        reuseExistingServer: false,
        stdout: "pipe",
        stderr: "pipe",
      },
});
