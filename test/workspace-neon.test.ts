import { describe, expect, it } from "vitest";
import { describeWithDb } from "./helpers/db";

import { authorizeWorkspace } from "@/lib/workspace/access";
import { neonArtifactsService } from "@/lib/workspace/neon-backend";
import { requestWith, signInTestUser } from "./helpers/session";

describeWithDb("neon artifacts", () => {
  it("scopes every operation to the owning workspace", async () => {
    const a = await signInTestUser();
    const b = await signInTestUser();

    const created = await neonArtifactsService.create(a.workspaceId, {
      lane: "gtm",
      title: "mine",
      blocks: [],
    });

    expect(await neonArtifactsService.list(b.workspaceId)).toHaveLength(0);
    expect(await neonArtifactsService.count(a.workspaceId)).toBe(1);
    expect(await neonArtifactsService.delete(b.workspaceId, created.id)).toBe(
      false,
    );
    expect(await neonArtifactsService.delete(a.workspaceId, created.id)).toBe(
      true,
    );
  }, 60_000);

  it("authorizes the owner and rejects everyone else", async () => {
    const a = await signInTestUser();

    expect(
      await authorizeWorkspace(a.workspaceId, requestWith(a.cookie)),
    ).toEqual({ ok: true, userId: a.userId, workspaceId: a.workspaceId });
    // The post-sign-in landing has no id: the session resolves its own workspace.
    expect(await authorizeWorkspace(undefined, requestWith(a.cookie))).toEqual({
      ok: true,
      userId: a.userId,
      workspaceId: a.workspaceId,
    });
    // A supplied empty id is a value, not a landing.
    expect(await authorizeWorkspace("", requestWith(a.cookie))).toEqual({
      ok: false,
      status: 403,
    });
    expect(await authorizeWorkspace(a.workspaceId, requestWith(""))).toEqual({
      ok: false,
      status: 401,
    });
    expect(
      await authorizeWorkspace(crypto.randomUUID(), requestWith(a.cookie)),
    ).toEqual({ ok: false, status: 403 });
  }, 60_000);
});
