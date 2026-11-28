import { afterAll, beforeAll, describe, expect, it, type TestContext } from "vitest";

import { loadContracts, portedRoutes } from "./helpers/parity";
import { startPreviewServer, type PreviewServer } from "./helpers/worker-preview";

/**
 * Everything else in `test/` calls handlers directly. Nothing proves a ported
 * handler survives the real Worker runtime — bindings, Request/Response
 * semantics, vinext's route collection. This boots the built Worker in workerd
 * (via `vite preview`) and speaks HTTP to it.
 *
 * It runs in its own lane (`pnpm test:smoke`) because it needs `.cloudflare/output`
 * from `pnpm build`; the default unit run skips it visibly.
 */

const SMOKE = process.env.SMOKE === "1";
const fixture = loadContracts();
const ported = portedRoutes(fixture);

let server: PreviewServer;

const UUID = "11111111-1111-1111-1111-111111111111";

describe.skipIf(!SMOKE)("live Worker smoke tests", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    server = await startPreviewServer();
  }, 90_000);

  afterAll(async () => {
    await server?.stop();
  });

  /**
   * The fixture is the inventory; this table is the probe. A pin may only be
   * counted ported if it also carries a live probe, so the two cannot drift.
   */
  const probes: Record<string, (ctx: TestContext) => Promise<void>> = {
    "auth-md": async (ctx) => {
      const res = await server.fetch("/auth.md");
      if (res.status === 404) {
        // vite preview exposes no worker env, so the flag cannot be set here.
        // The disabled document is a real contract; the enabled one is unit-tested.
        ctx.skip(
          "agent registration is disabled in the preview Worker (no env injection); enabled path is covered by unit tests",
        );
      }
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/markdown");
      expect(await res.text()).toContain("auth.md");
    },

    "auth-catchall": async (ctx) => {
      // Delegated to the Better Auth handler, which needs a database. The
      // preview Worker exposes no env, so a 5xx means "cannot reach the auth
      // backend here", not a broken route: skip with the status in the reason.
      const res = await server.fetch("/api/auth/get-session");
      if (res.status >= 500) {
        ctx.skip(
          `auth handler cannot reach its database in the preview Worker (status ${res.status}); delegated contract is covered by unit tests`,
        );
      }
      // Better Auth answers 2xx/3xx/4xx; assert it did not fall through.
      expect([200, 204, 301, 302, 400, 401, 403, 404, 405]).toContain(res.status);
    },

    "workspace-first-scan": async () => {
      const get = await server.fetch(
        `/api/workspace/first-scan?workspaceId=${UUID}`,
      );
      expect(get.status).toBe(404);
      expect(get.headers.get("content-type")).toContain("application/json");
      expect(await get.json()).toEqual({ error: "not found" });

      const post = await server.fetch("/api/workspace/first-scan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(post.status).toBe(404);
      expect(await post.json()).toEqual({ error: "not found" });
    },

    // Repo-local routes can have a live probe without an OpenNext parity pin.
    "workspace-geo-provenance": async () => {
      const res = await server.fetch(
        "/api/workspace/geo/provenance?workspaceId=00000000-0000-4000-8000-000000000002",
      );
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(await res.json()).toEqual({ error: "not found" });
    },

    "workspace-artifacts": async () => {
      const get = await server.fetch("/api/workspace/artifacts");
      expect(get.status).toBe(400);
      expect(get.headers.get("content-type")).toContain("application/json");
      expect(await get.json()).toEqual({ error: "invalid_request" });

      const post = await server.fetch("/api/workspace/artifacts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(post.status).toBe(400);
      expect(await post.json()).toEqual({ error: "invalid_request" });
    },

    "workspace-artifact-by-id": async () => {
      const res = await server.fetch(
        `/api/workspace/artifacts/${UUID}`,
        { method: "DELETE" },
      );
      expect(res.status).toBe(400);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(await res.json()).toEqual({ error: "invalid_request" });
    },

    "public-ping": async () => {
      // The preview Worker has no ENABLE_PUBLIC_PING, so the guarded route must
      // fail closed. The enabled 200 path belongs to the unit test.
      const res = await server.fetch("/api/public/ping", { method: "POST" });
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(await res.json()).toEqual({ error: "not_found" });
    },

    "workspace-interview": async () => {
      // Body validation runs before the workspace gate, so a malformed body is
      // the auth-free path this preview Worker can always exercise.
      const res = await server.fetch("/api/workspace/interview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(await res.json()).toEqual({ error: "invalid_request" });
    },

    mcp: async () => {
      const post = await server.fetch("/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      // Pinned: 401 challenge when enabled, 404 when agent registration is off.
      expect([401, 404]).toContain(post.status);
      if (post.status === 401) {
        expect(post.headers.get("www-authenticate")).toContain("resource_metadata");
        expect(post.headers.get("content-type")).toContain("application/json");
        expect(await post.json()).toMatchObject({ jsonrpc: "2.0", id: 1 });
      } else {
        expect(post.headers.get("content-type")).toContain("text/plain");
      }

      // Stateless: no server-initiated SSE, nothing to delete.
      for (const method of ["GET", "DELETE"]) {
        const res = await server.fetch("/api/mcp", { method });
        expect([404, 405]).toContain(res.status);
      }
    },
  };

  it("covers every ported parity pin", () => {
    for (const route of ported) {
      expect(
        probes[route.id],
        `${route.methods.join("/")} ${route.path} is ported but has no live probe`,
      ).toBeTypeOf("function");
    }
  });

  for (const [id, probe] of Object.entries(probes)) {
    it(`serves ${id} from the built Worker`, async (ctx) => {
      await probe(ctx);
    });
  }
});
