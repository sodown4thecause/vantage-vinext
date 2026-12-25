/**
 * Ten fictional developer-tool founders for fake workspaces.
 * Categories come from the 2026-12-25 Firecrawl launch landscape research
 * (docs/research/2026-12-25-dev-tool-launch-landscape.md). Clearly fake:
 * example.test permalinks, fake founders, zero engagement metrics.
 */
export type FakeFounder = {
  slug: string;
  founderName: string;
  company: string;
  category: string;
  product: string;
  audience: string;
  competitors: string[];
  topics: string[];
  communities: string[];
  website: string;
  market: string;
  briefWhy: string;
  gateWhy: string;
};

export const FAKE_FOUNDERS: readonly FakeFounder[] = [
  {
    slug: "signalloom",
    founderName: "Maya Chen",
    company: "SignalLoom",
    category: "GTM / developer intent",
    product: "Developer intent signals across docs, GitHub and community threads",
    audience: "founder-led devtool sales teams",
    competitors: ["Reo.dev", "Common Room", "Clay"],
    topics: ["developer intent signals", "devtool GTM", "docs analytics"],
    communities: ["r/devtools", "r/SaaS", "Hacker News"],
    website: "https://signalloom.example.test",
    market: "DevTool GTM",
    briefWhy: "Show how to track intent without deanonymising private accounts.",
    gateWhy: "The thread already lists the same three vendors and has no unmet need.",
  },
  {
    slug: "launchgrounded",
    founderName: "Theo Alvarez",
    company: "LaunchGrounded",
    category: "Developer marketing / launch content",
    product: "Repo-grounded launch posts and changelog distribution",
    audience: "solo devtool founders",
    competitors: ["VenturOS", "Typefully", "Buffer"],
    topics: ["developer marketing", "launch content", "changelog distribution"],
    communities: ["r/devtools", "r/indiehackers", "X"],
    website: "https://launchgrounded.example.test",
    market: "Developer marketing",
    briefWhy: "Lead with the changelog-to-post workflow and cite the repo example.",
    gateWhy: "A launch checklist request with no concrete blocker; nothing to add.",
  },
  {
    slug: "tracepilot",
    founderName: "Priya Nair",
    company: "TracePilot",
    category: "Observability / AI traces",
    product: "OpenTelemetry traces and evals for LLM-backed apps",
    audience: "platform engineers running AI features",
    competitors: ["Datadog", "Langfuse", "Confident AI"],
    topics: ["LLM observability", "OpenTelemetry traces", "AI evals"],
    communities: ["r/devops", "r/kubernetes", "Hacker News"],
    website: "https://tracepilot.example.test",
    market: "Observability",
    briefWhy: "Answer with the span-attribute example and pricing caveat.",
    gateWhy: "The OP already marked the thread solved after a vendor reply.",
  },
  {
    slug: "shipqueue",
    founderName: "Jonas Weber",
    company: "ShipQueue",
    category: "Task management for engineering teams",
    product: "Issue and PR-linked task board with agent handoffs",
    audience: "small engineering teams",
    competitors: ["Linear", "Jira", "Motion"],
    topics: ["developer task management", "issue tracking", "sprint planning"],
    communities: ["r/ExperiencedDevs", "r/programming", "Hacker News"],
    website: "https://shipqueue.example.test",
    market: "Engineering productivity",
    briefWhy: "Point to the PR-linked board setup and migration path from Linear.",
    gateWhy: "A rant about Jira with no concrete question or opening.",
  },
  {
    slug: "guardrailai",
    founderName: "Amara Okafor",
    company: "GuardRail AI",
    category: "Application security",
    product: "AI SAST and dependency triage for small AppSec teams",
    audience: "security engineers at startups",
    competitors: ["Endor Labs", "Veracode", "Snyk"],
    topics: ["application security", "SAST", "dependency scanning"],
    communities: ["r/cybersecurity", "r/netsec", "Hacker News"],
    website: "https://guardrailai.example.test",
    market: "AppSec",
    briefWhy: "Explain false-positive triage with a concrete CVE example.",
    gateWhy: "HN is research and links only; no reply is posted there.",
  },
  {
    slug: "diffsentry",
    founderName: "Lucas Martin",
    company: "DiffSentry",
    category: "AI code review",
    product: "AI pull-request review with policy gates",
    audience: "staff engineers and review leads",
    competitors: ["CodeRabbit", "Qodo", "Bugbot"],
    topics: ["AI code review", "pull request review", "static analysis"],
    communities: ["r/programming", "r/ExperiencedDevs", "Hacker News"],
    website: "https://diffsentry.example.test",
    market: "Code review",
    briefWhy: "Compare policy-gate review with the line-comment workflow.",
    gateWhy: "The thread is a vendor comparison with an accepted answer.",
  },
  {
    slug: "pagerloop",
    founderName: "Sofia Rossi",
    company: "PagerLoop",
    category: "Incident response / on-call",
    product: "Slack-first incident coordination and on-call schedules",
    audience: "SRE teams at growing startups",
    competitors: ["incident.io", "PagerDuty", "Rootly"],
    topics: ["incident response", "on-call management", "status pages"],
    communities: ["r/devops", "r/sre", "Hacker News"],
    website: "https://pagerloop.example.test",
    market: "Incident management",
    briefWhy: "Share the escalation-policy template and handoff caveat.",
    gateWhy: "The OP confirmed the incident was resolved two comments down.",
  },
  {
    slug: "contractkite",
    founderName: "Daniel Kim",
    company: "ContractKite",
    category: "API testing / contract testing",
    product: "OpenAPI contract tests and mock servers in CI",
    audience: "backend engineers shipping APIs",
    competitors: ["Postman", "Pact", "Bruno"],
    topics: ["API testing", "contract testing", "OpenAPI"],
    communities: ["r/webdev", "r/node", "Hacker News"],
    website: "https://contractkite.example.test",
    market: "API tooling",
    briefWhy: "Show the CI contract check and the versioning limitation.",
    gateWhy: "A beginner question already answered by the top comment.",
  },
  {
    slug: "docanchor",
    founderName: "Elena Petrova",
    company: "DocAnchor",
    category: "Developer documentation",
    product: "Docs-as-code with answer citations and API references",
    audience: "technical writers and DevRel teams",
    competitors: ["Mintlify", "Docusaurus", "ReadMe"],
    topics: ["developer documentation", "docs-as-code", "API reference"],
    communities: ["r/technicalwriting", "r/webdev", "Hacker News"],
    website: "https://docanchor.example.test",
    market: "Documentation",
    briefWhy: "Point to the docs-as-code migration guide and citation example.",
    gateWhy: "The thread has no concrete question, only a link drop.",
  },
  {
    slug: "branchbench",
    founderName: "Omar Haddad",
    company: "BranchBench",
    category: "Database developer tooling",
    product: "Postgres branch previews for CI and migrations",
    audience: "backend teams using Postgres",
    competitors: ["Neon", "Supabase", "Xata"],
    topics: ["Postgres branching", "database CI", "preview environments"],
    communities: ["r/PostgreSQL", "r/devops", "Hacker News"],
    website: "https://branchbench.example.test",
    market: "Database tooling",
    briefWhy: "Answer with the branch-per-PR workflow and migration caveat.",
    gateWhy: "The thread is already answered with the official branching docs.",
  },
];

export function fakeWorkspaceSlug(slug: string): string {
  return `fake-${slug}`;
}

export function fakeFounderEmail(slug: string): string {
  return `fake-founder-${slug}@fake.contextfor.dev`;
}
