Slice 7 (piagent, 8 Nov): branch slice-7-pi-agent-layer, draft PR #19 (Closes #7). No merge.
- lib/agents/: FeatureAgent (DO+Lifecycle+PiHarness), GtmCollectorAgent scan prototype,
  FiveSignalScorerAgent, MorningDigestAgent skeleton, orchestrator stub, roster+registry.
- Pure core node-tested: 89/89 vitest green, typecheck+build green; DO pool-workers lane blocked on #17.
- Pinned agents@0.33.0 + pi-*@1.5.0 + chord@1.5.0; transitive build scripts explicitly ignored in pnpm-workspace.yaml.
- cloudflare.config.ts untouched; rule-2 list in PR body (4 DO bindings+migration v1, AI+VANTAGE_PI_MODEL, queue, 2 crons).
- WatchCall carries ops on kind "value" (no separate "ops" kind); watch failure kind is "failed".
- Next: mark PR ready when CI green; model wiring + DO deploy held for Liam.
