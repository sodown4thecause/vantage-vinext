import { expect, test, type Page, type Response } from "@playwright/test";

/**
 * Full browser journeys against the built Worker.
 *
 * Every navigation asserts the same rule: no console error, no uncaught page
 * error, no failed HTTP response. A test that deliberately provokes an error
 * response feeds the URL to `expectResponse`/`allow` so the audit stays exact
 * instead of being switched off wholesale.
 */

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";

const WORKSPACE_LANES = ["/workspace", "/workspace/seo", "/workspace/geo", "/workspace/content"];

/**
 * Absolute origin the built head must publish for canonical/og:url: the same
 * SITE_URL/NEXT_PUBLIC_SITE_URL the root layout reads at build time. Pinning
 * production here would fail any staging deployment built with its own
 * SITE_URL; an unset, invalid or non-http(s) value builds with the hosted
 * origin, so that is the fallback here too.
 */
function expectedOrigin(): string {
  for (const candidate of [process.env.SITE_URL, process.env.NEXT_PUBLIC_SITE_URL]) {
    const value = candidate?.trim();
    if (!value) continue;
    try {
      const url = new URL(value);
      if (url.protocol === "http:" || url.protocol === "https:") {
        return url.origin;
      }
    } catch {
      // Unparseable: the layout falls back to the hosted origin as well.
    }
  }
  return "https://contextfor.dev";
}

/** Records everything a user would notice as broken on the current page. */
class PageAudit {
  private readonly issues: string[] = [];
  private readonly allowed: RegExp[] = [];
  private readonly allowedConsole: RegExp[] = [];

  constructor(page: Page) {
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      // Chromium logs a failed fetch as a console error with no URL in the text,
      // so a test that deliberately provokes an error response must name it.
      if (this.allowedConsole.some((pattern) => pattern.test(message.text()))) return;
      this.issues.push(`console: ${message.text()}`);
    });
    page.on("pageerror", (error) => {
      this.issues.push(`pageerror: ${error.message}`);
    });
    page.on("response", (response) => {
      if (response.status() < 400) return;
      if (this.allowed.some((pattern) => pattern.test(response.url()))) return;
      this.issues.push(`http ${response.status()}: ${response.url()}`);
    });
  }

  /** Declare a URL whose error response (or abort) the test asks for. */
  allow(urlPattern: RegExp) {
    this.allowed.push(urlPattern);
  }

  /** Declare a console error the test asks for, e.g. Chromium's failed-fetch line. */
  allowConsole(textPattern: RegExp) {
    this.allowedConsole.push(textPattern);
  }

  expectClean(where: string) {
    expect(this.issues, `page issues on ${where}:\n${this.issues.join("\n")}`).toEqual([]);
  }
}

test.describe.configure({ mode: "serial" });

test.describe("public pages", () => {
  test("landing page offers a keyboard-accessible evidence example with 0 console errors", async ({ page }) => {
    const audit = new PageAudit(page);

    const response = await page.goto("/", { waitUntil: "load" });
    expect(response?.status()).toBe(200);

    // #96 review P1: the built document must publish ABSOLUTE canonical and
    // og:url. The root layout's metadataBase resolves the page's relative "/"
    // values; vinext renders the root path in origin form (no trailing slash).
    // The expected origin follows the build-time SITE_URL so a staging
    // deployment built with its own origin passes without editing this spec.
    const origin = expectedOrigin();
    const canonicalHref = await page.$eval(
      'link[rel="canonical"]',
      (el) => el.getAttribute("href"),
    );
    expect(canonicalHref).toBe(origin);
    const ogUrlContent = await page.$eval(
      'meta[property="og:url"]',
      (el) => el.getAttribute("content"),
    );
    expect(ogUrlContent).toBe(origin);

    // SiteHeader sits inside <main>, so <header> is not a banner landmark here;
    // assert the header's logo home link (its accessible name is the
    // aria-label, and the footer renders the same link) and the labelled nav
    // a user actually sees.
    await expect(page.locator("header").getByRole("link", { name: "ContextForDev home", exact: true })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      /Find developer conversations worth joining/i,
    );
    const example = page.getByRole("link", { name: "See an example" });
    // The rebrand draws keyboard focus as a 2px orange ring with a 2px offset
    // (a box-shadow), not as an outline. Resolve the measured orange-400 token
    // through the browser (not class-string matching).
    const focusRing = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--color-orange-400)";
      document.body.appendChild(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
    const focusRingPattern = new RegExp(
      `${focusRing.replace(/[.*+?^${}()|[\]\\%]/g, "\\$&")} 0px 0px 0px 4px`,
    );
    // Tab from the browser entry point, not a programmatic focus call.
    for (let i = 0; i < 10 && !(await example.evaluate(el => el === document.activeElement)); i++) {
      await page.keyboard.press("Tab");
    }
    await expect(example).toBeFocused();
    await expect(example).toHaveCSS("box-shadow", focusRingPattern);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/#example$/);
    // The in-page target is the labelled example region, and it must take
    // focus: otherwise keyboard and screen-reader focus stay on the link the
    // user just left, scrolled out of view.
    const exampleRegion = page.getByRole("region", {
      name: "Not every conversation needs a reply.",
    });
    await expect(exampleRegion).toBeFocused();
    await page.keyboard.press("Tab");
    const source = page.getByRole("link", { name: /Read the original React issue/ });
    await expect(source).toBeFocused();
    await expect(source).toHaveCSS("box-shadow", focusRingPattern);
    await expect(source).toHaveAttribute(
      "href", "https://github.com/facebook/react/issues/24502",
    );

    audit.expectClean("/");
  });

  test("blog index lists the first post and opens it", async ({ page }) => {
    const audit = new PageAudit(page);

    const response = await page.goto("/blog", { waitUntil: "load" });
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      /Finding customers in public conversations/i,
    );

    const firstPost = page.getByRole("link", {
      name: /Client zero: teaching an AI agent when not to market our product/i,
    });
    await expect(firstPost).toBeVisible();
    await firstPost.click();

    await expect(page).toHaveURL(/\/blog\/client-zero$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Client zero: teaching an AI agent when not to market our product",
    );
    await expect(page.getByRole("link", { name: /All posts/i })).toBeVisible();

    audit.expectClean("/blog and /blog/client-zero");
  });

  test("sign-in page is accessible and reports a degraded auth backend to the user", async ({ page }) => {
    const audit = new PageAudit(page);
    // Local preview has no DATABASE_URL, so the code request answers 503. The
    // page must surface that as a message, not a silent dead button or a crash.
    audit.allow(/\/api\/auth\//);
    audit.allowConsole(/Failed to load resource.*503/);

    await page.goto("/sign-in", { waitUntil: "load" });
    await expect(page.getByRole("heading", { name: "Sign in to ContextForDev" })).toBeVisible();

    const email = page.getByRole("textbox", { name: "Email" });
    await expect(email).toBeVisible();
    await email.fill("e2e@example.com");
    const submit = page.getByRole("button", { name: "Email me a code" });
    await submit.click();

    const alert = page.getByRole("alert");
    await expect(alert).toBeVisible();
    await expect(submit).toBeEnabled();
    await expect(page).toHaveURL(/\/sign-in$/);

    audit.expectClean("/sign-in");
  });

  test("favicon is served, so browsers stop asking for a 404", async ({ request }) => {
    const response = await request.get("/favicon.ico");
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"] ?? "").toMatch(/^image\//);
    expect((await response.body()).byteLength).toBeGreaterThan(0);
  });

  test("legacy public routes answer with redirects or pages, never 404s", async ({ request }) => {
    // Issue #82: these URLs answered 200 on the OpenNext site; the free pilot
    // must keep them live as intentional redirects, not silent 404s.
    const redirects: Record<string, string> = {
      "/auth/sign-up": "/sign-in",
      "/tour": "/#example",
      "/launch": "/",
    };
    for (const [path, location] of Object.entries(redirects)) {
      const response = await request.get(path, { maxRedirects: 0 });
      expect(response.status(), `${path} status`).toBe(302);
      expect(response.headers().location, `${path} location`).toBe(location);
    }

    for (const path of [
      "/",
      "/sign-in",
      "/pricing",
      "/blog",
      "/robots.txt",
      "/sitemap.xml",
      "/llms.txt",
      "/blog/rss.xml",
    ]) {
      const response = await request.get(path);
      expect(response.status(), `${path} status`).toBe(200);
    }
  });

  test("pricing states the free-pilot facts and offers no checkout", async ({ page }) => {
    const audit = new PageAudit(page);

    const response = await page.goto("/pricing", { waitUntil: "load" });
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      /free while we pilot/i,
    );
    // The footer repeats "Free invite-only pilot" on every public page, so
    // assert the pricing statement itself rather than any mention.
    await expect(page.getByText(/free pilot: invite-only/i)).toBeVisible();

    // Zero paid CTAs: no form anywhere on the page, no price, no upgrade.
    // Visible text only: body textContent would include RSC script payloads.
    expect(await page.locator("form").count()).toBe(0);
    const visible = (await page.locator("main").textContent()) ?? "";
    expect(visible).not.toMatch(/\$\s?\d/);
    expect(visible).not.toMatch(/upgrade/i);
    expect(visible).not.toMatch(/polar/i);

    const signIn = page.getByRole("link", { name: /sign in with an email code/i });
    await expect(signIn).toBeVisible();
    await expect(signIn).toHaveAttribute("href", "/sign-in");

    audit.expectClean("/pricing");
  });
});

test.describe("workspace console", () => {
  test("every lane renders its fail-closed state for an unauthorized visitor", async ({ page }) => {
    // No session cookie and no DATABASE_URL in the preview: the console must
    // render WorkspaceAccessDenied, never crash. Signed-in journeys run by
    // pointing PLAYWRIGHT_BASE_URL at an environment with a real session.
    const audit = new PageAudit(page);

    for (const lane of WORKSPACE_LANES) {
      const url = `${lane}?workspaceId=${DEV_WORKSPACE_ID}`;
      const response = await page.goto(url, { waitUntil: "load" });
      expect(response?.status(), `${lane} status`).toBe(200);
      await expect(page.getByRole("alert")).toHaveText(/Unable to load this workspace\./);
      await expect(page.getByRole("link", { name: "Return to home" })).toBeVisible();
      audit.expectClean(url);
    }

    const other = await page.goto(`/workspace?workspaceId=${OTHER_WORKSPACE_ID}`, {
      waitUntil: "load",
    });
    expect(other?.status()).toBe(200);
    await expect(page.getByRole("alert")).toHaveText(/Unable to load this workspace\./);
    audit.expectClean("a workspace the visitor is not a member of");
  });

  test("a signed-out visitor is sent home when the workspaceId is missing or unusable", async ({
    page,
  }) => {
    const audit = new PageAudit(page);
    // `/workspace` with no id is the post-sign-in landing, but this preview has
    // no session, so there is no workspace to resolve and the console keeps its
    // redirect home. An empty or malformed id is a bad link and redirects too.
    // (A signed-in landing is covered by test/workspace-landing.test.ts, because
    // this Worker has no session.)
    for (const url of [
      "/workspace",
      "/workspace?workspaceId=",
      "/workspace/seo?workspaceId=not-a-uuid",
    ]) {
      await page.goto(url, { waitUntil: "load" });
      await expect(page).toHaveURL(/\/$/);
      await expect(page.locator("header").getByRole("link", { name: "ContextForDev home", exact: true })).toBeVisible();
      audit.expectClean(url);
    }
  });
});

test.describe("guarded endpoints", () => {
  test("workspace APIs answer JSON, never HTML and never a 500", async ({ request }) => {
    const ping = await request.post("/api/public/ping");
    expect(ping.status()).toBe(404);
    expect(ping.headers()["content-type"]).toContain("application/json");
    expect(await ping.json()).toEqual({ error: "not_found" });

    const interview = await request.post("/api/workspace/interview", { data: {} });
    expect(interview.status()).toBe(400);
    expect(interview.headers()["content-type"]).toContain("application/json");
    expect(await interview.json()).toEqual({ error: "invalid_request" });

    const missingWorkspace = await request.get("/api/workspace/artifacts");
    expect(missingWorkspace.status()).toBe(400);
    expect(await missingWorkspace.json()).toEqual({ error: "invalid_request" });

    // Valid workspace, no session: denied, not a server error.
    for (const path of [
      `/api/workspace/artifacts?workspaceId=${DEV_WORKSPACE_ID}`,
      `/api/workspace/approvals?workspaceId=${DEV_WORKSPACE_ID}`,
    ]) {
      const response = await request.get(path);
      expect(response.status(), path).toBe(401);
      expect(response.headers()["content-type"]).toContain("application/json");
      expect(await response.json()).toEqual({ error: "forbidden" });
    }

    const writeDenied = await request.post("/api/workspace/artifacts", {
      data: {
        workspaceId: DEV_WORKSPACE_ID,
        lane: "seo",
        title: "E2E probe",
        blocks: [{ type: "table", title: "E2E", columns: ["signal"], rows: [["fit"]] }],
      },
    });
    expect(writeDenied.status()).toBe(401);
    expect(await writeDenied.json()).toEqual({ error: "forbidden" });
  });

  test("auth endpoints report an unavailable backend as JSON 503", async ({ request }) => {
    for (const path of ["/api/auth/get-session", "/api/auth/email-otp/send-verification-otp"]) {
      const response = await request.get(path);
      expect(response.status(), path).toBe(503);
      expect(response.headers()["content-type"]).toContain("application/json");
      expect(response.headers()["cache-control"]).toBe("no-store");
      expect(await response.json()).toEqual({ error: "auth_unavailable" });
    }
  });

  test("agent registration surfaces fail closed while the feature is disabled", async ({ request }) => {
    for (const path of [
      "/auth.md",
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-authorization-server",
      "/auth-agents",
    ]) {
      const response = await request.get(path);
      expect(response.status(), path).toBe(404);
    }

    // An agent cannot register or trade a code for a token while disabled.
    const register = await request.post("/oauth/register", {
      data: { client_name: "e2e", redirect_uris: ["http://127.0.0.1/callback"] },
    });
    expect(register.status()).toBe(404);

    const token = await request.post("/oauth/token", {
      form: { grant_type: "authorization_code", code: "e2e", client_id: "e2e" },
    });
    expect(token.status()).toBe(404);
  });
});
