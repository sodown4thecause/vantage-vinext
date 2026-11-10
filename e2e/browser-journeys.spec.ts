import { expect, test, type ConsoleMessage, type Page, type Response } from "@playwright/test";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

type PageIssue = { kind: "console" | "pageerror" | "response"; detail: string };

async function gotoAndCollectIssues(page: Page, urlPath: string): Promise<PageIssue[]> {
  const issues: PageIssue[] = [];
  const onConsole = (msg: ConsoleMessage) => {
    if (msg.type() === "error") issues.push({ kind: "console", detail: msg.text() });
  };
  const onPageError = (err: Error) => issues.push({ kind: "pageerror", detail: String(err) });
  const onResponse = (res: Response) => {
    if (res.status() >= 400) {
      const u = new URL(res.url());
      // RSC/flight fetches and expected 404 probes can be noisy; only record
      // document/subresource failures that indicate broken app assets.
      if (res.request().resourceType() !== "xhr" && res.request().resourceType() !== "fetch") {
        issues.push({ kind: "response", detail: `HTTP ${res.status()} ${u.pathname}${u.search}` });
      }
    }
  };
  page.on("console", onConsole);
  page.on("pageerror", onPageError);
  page.on("response", onResponse);
  await page.goto(urlPath, { waitUntil: "domcontentloaded" });
  await expect(page.locator("body")).toBeVisible();
  await page.waitForTimeout(400);
  page.off("console", onConsole);
  page.off("pageerror", onPageError);
  page.off("response", onResponse);
  return issues;
}

function expectNoIssues(issues: PageIssue[], label: string) {
  const details = issues.map((i) => `[${i.kind}] ${i.detail}`).join("\n");
  expect(issues, `issues on ${label}:\n${details}`).toEqual([]);
}

test.describe("browser journeys", () => {
  test("landing page shows hero, SiteHeader, lane links with 0 console errors", async ({ page }) => {
    const issues = await gotoAndCollectIssues(page, "/");

    await expect(page.getByRole("link", { name: "Vantage" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      /Find the developers already asking for what you built/i,
    );

    // GTM/SEO/GEO/Content lane links/content on the landing page.
    for (const lane of ["GTM", "SEO", "GEO", "Content"]) {
      await expect(page.getByRole("heading", { name: lane, level: 3 })).toBeVisible();
    }

    expectNoIssues(issues, "/");
  });

  test("blog index and client-zero post render", async ({ page }) => {
    const issues = await gotoAndCollectIssues(page, "/blog");
    expectNoIssues(issues, "/blog");
    await expect(page.getByRole("heading", { level: 1 })).toContainText(/Finding customers in public conversations/i);
    await expect(page.getByRole("link", { name: /How we used the site to find our first users/i })).toBeVisible();

    const postIssues: PageIssue[] = [];
    const onConsole = (msg: ConsoleMessage) => {
      if (msg.type() === "error") postIssues.push({ kind: "console", detail: msg.text() });
    };
    page.on("console", onConsole);
    await page.getByRole("link", { name: /How we used the site to find our first users/i }).click();
    await expect(page).toHaveURL(/\/blog\/client-zero/);
    await expect(page.locator("body")).toBeVisible();
    await page.waitForTimeout(300);
    page.off("console", onConsole);
    expectNoIssues(postIssues, "/blog/client-zero");
  });

  test("sign-in has accessible email form and /auth-agents consent surface responds", async ({ page }) => {
    // Sign-in is served by the app/auth stack; capture console errors and any
    // failed document/subresource responses to prove the page is clean.
    const issues: PageIssue[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") issues.push({ kind: "console", detail: msg.text() });
    });
    page.on("pageerror", (err) => issues.push({ kind: "pageerror", detail: String(err) }));
    page.on("response", (res) => {
      if (res.status() >= 400) {
        const u = new URL(res.url());
        if (res.request().resourceType() !== "xhr" && res.request().resourceType() !== "fetch") {
          issues.push({ kind: "response", detail: `HTTP ${res.status()} ${u.pathname}${u.search}` });
        }
      }
    });
    await page.goto("/sign-in", { waitUntil: "domcontentloaded" });
    await expect(page.locator("body")).toBeVisible();
    await page.waitForTimeout(400);
    expectNoIssues(issues, "/sign-in");

    await expect(page.getByRole("heading", { name: /Sign in to Vantage/i })).toBeVisible();
    await expect(page.getByRole("textbox", { name: /email/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Email me a code/i })).toBeVisible();

    // /auth-agents is the agent consent entry; without required OAuth params it
    // must render an accessible explanation (not a crash). Agent registration
    // may be disabled in preview -> 404 is acceptable.
    const res = await page.goto("/auth-agents", { waitUntil: "domcontentloaded" });
    expect([200, 404]).toContain(res?.status() ?? 0);
    if (res?.status() === 200) {
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByText(/missing required parameters|Connect|Agent connection/i)).toBeVisible();
    }
  });

  test("workspace console routes render in memory-backend preview", async ({ page }) => {
    const routes = [
      "/workspace",
      "/workspace/seo",
      "/workspace/geo",
      "/workspace/content",
    ];
    for (const route of routes) {
      const issues: PageIssue[] = [];
      const onConsole = (msg: ConsoleMessage) => {
        if (msg.type() === "error") issues.push({ kind: "console", detail: msg.text() });
      };
      const onPageError = (err: Error) => issues.push({ kind: "pageerror", detail: String(err) });
      page.on("console", onConsole);
      page.on("pageerror", onPageError);
      const url = `${route}?workspaceId=${DEV_WORKSPACE_ID}`;
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await expect(page.locator("body")).toBeVisible();
      // With VANTAGE_BACKEND=memory, the dev workspace is authorized; console
      // should render the workspace frame or a handled access state.
      const workspaceNav = page.getByRole("navigation", { name: /Workspace lanes/i });
      const accessDenied = page.getByText(/Unable to load this workspace/i);
      await expect(workspaceNav.or(accessDenied)).toBeVisible({ timeout: 15000 });
      await page.waitForTimeout(300);
      page.off("console", onConsole);
      page.off("pageerror", onPageError);
      expectNoIssues(issues, route);
    }
  });

  test("guarded API routes return JSON responses", async ({ request }) => {
    const ping = await request.post("/api/public/ping");
    expect(ping.status()).toBe(404);
    expect(ping.headers()["content-type"] ?? "").toContain("application/json");
    await expect(ping.json()).resolves.toMatchObject({ error: "not_found" });

    const interview = await request.post("/api/workspace/interview", {
      data: {},
      headers: { "content-type": "application/json" },
    });
    expect(interview.status()).toBe(400);
    expect(interview.headers()["content-type"] ?? "").toContain("application/json");
    await expect(interview.json()).resolves.toMatchObject({ error: "invalid_request" });

    const artifacts = await request.get("/api/workspace/artifacts");
    expect(artifacts.status()).toBe(400);
    expect(artifacts.headers()["content-type"] ?? "").toContain("application/json");
    await expect(artifacts.json()).resolves.toMatchObject({ error: "invalid_request" });
  });
});
