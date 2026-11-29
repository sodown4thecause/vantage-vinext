# Staging dogfood deployment guard

\`pnpm deploy\` is intentionally disabled. It must never target the unsuffixed
\`vantage-vinext\` Worker.

\`pnpm deploy:staging\` currently runs only \`preflight:staging\`; it always
fails and does not deploy or provision anything. It is a policy guard, **not** a
validation of a future Cloudflare configuration or hosted runtime safety.

A real staging deploy remains blocked until Liam separately approves all of:

- a distinct configuration targeting \`vantage-vinext-staging\`;
- route/DNS, bindings, queues, DLQs, Workflows, Durable Objects, secrets and
  non-production data resources; and
- the manual-only scheduling design and the actual deployment command.

No resource names are reserved or approved by this guard.
