-- Issue #90: at most one promoted rule per workspace and community.
CREATE UNIQUE INDEX "learning_skill_versions_one_promoted_uidx" ON "learning_skill_versions" ("workspace_id","community") WHERE "status" = 'promoted';
