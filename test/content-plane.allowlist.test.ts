import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONTENT_PLANE_ALLOWED_COLLECTIONS,
  CONTENT_PLANE_DENIED_TABLES,
  findDeniedCollectionsInSnapshot,
  findUnexpectedCollections,
  type DirectusSnapshotLike,
} from "@/lib/content-plane/allowlist";

const ROOT = resolve(import.meta.dirname, "..");

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkTs(full));
    else if (/\.(ts|tsx|mts)$/.test(entry)) out.push(full);
  }
  return out;
}

describe("content-plane allowlist (D8)", () => {
  it("pins the allowed collections and denied tenant tables", () => {
    expect(CONTENT_PLANE_ALLOWED_COLLECTIONS).toEqual([
      "site_content",
      "changelog_entries",
      "docs_pages",
      "email_templates",
      "artifact_templates",
      "media_files",
    ]);
    expect(CONTENT_PLANE_DENIED_TABLES).toEqual([
      "workspaces",
      "workspace_members",
      "users",
      "evidence",
      "chunks",
      "artifacts",
      "citations",
      "credentials",
      "oauth_clients",
      "oauth_grants",
      "approvals",
      "usage",
      "runs",
    ]);
    const overlap = CONTENT_PLANE_ALLOWED_COLLECTIONS.filter((c) =>
      (CONTENT_PLANE_DENIED_TABLES as readonly string[]).includes(c),
    );
    expect(overlap).toEqual([]);
  });

  it("fails if a denied table appears in a Directus schema snapshot (collections/fields/relations)", () => {
    const clean: DirectusSnapshotLike = {
      collections: [
        { collection: "site_content" },
        { collection: "docs_pages" },
      ],
      fields: [{ collection: "site_content" }],
      relations: [{ collection: "docs_pages", related_collection: "site_content" }],
    };
    expect(findDeniedCollectionsInSnapshot(clean)).toEqual([]);

    const leakedCollection: DirectusSnapshotLike = {
      collections: [{ collection: "site_content" }, { collection: "workspaces" }],
    };
    expect(findDeniedCollectionsInSnapshot(leakedCollection)).toEqual([
      "workspaces",
    ]);

    const leakedField: DirectusSnapshotLike = {
      collections: [{ collection: "site_content" }],
      fields: [{ collection: "users" }],
    };
    expect(findDeniedCollectionsInSnapshot(leakedField)).toEqual(["users"]);

    const leakedRelation: DirectusSnapshotLike = {
      collections: [{ collection: "site_content" }],
      relations: [
        { collection: "artifacts", related_collection: "evidence" },
      ],
    };
    expect(findDeniedCollectionsInSnapshot(leakedRelation)).toEqual([
      "evidence",
      "artifacts",
    ]);
  });

  it("flags unexpected non-system collections in a Directus-visible collection list", () => {
    expect(
      findUnexpectedCollections([
        "directus_users",
        "site_content",
        "changelog_entries",
        "docs_pages",
        "email_templates",
        "artifact_templates",
        "media_files",
      ]),
    ).toEqual([]);
    expect(
      findUnexpectedCollections(["directus_users", "site_content", "workspaces"]),
    ).toEqual(["workspaces"]);
  });

  it("fails if a Worker route imports a Directus client", () => {
    const appDir = resolve(ROOT, "app");
    const files = walkTs(appDir);
    const offenders: string[] = [];
    const patterns = [
      /from\s+["']directus["']/,
      /from\s+["']@directus\/sdk["']/,
      /from\s+["']@directus\/[^"']+["']/,
      /require\(\s*["']directus["']\s*\)/,
      /createDirectus\s*\(/,
      /new\s+Directus\s*\(/,
    ];
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      if (patterns.some((re) => re.test(src))) {
        offenders.push(file.replace(ROOT + "/", ""));
      }
    }
    expect(offenders).toEqual([]);
  });
});
