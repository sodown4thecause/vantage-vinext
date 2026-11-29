# Staging dogfood deployment guard

\`pnpm deploy\` is intentionally disabled. It must never target the unsuffixed
\`vantage-vinext\` Worker.

\`pnpm deploy:staging\` currently runs only \`preflight:staging\`; it does not
deploy or provision anything. It fails unless a separately approved
\`cloudflare.staging.config.ts\` exists and all of the following are true:

- Worker name is exactly \`vantage-vinext-staging\`.
- It does not reference \`vantage-scan-jobs\`, \`vantage-scan-jobs-dlq\`, or
  \`vantage-scan\`, which belong to the existing generic configuration.
- It has no \`triggers.scheduled\` declaration, so manual dogfood cannot enqueue
  background work.

Creating that config, assigning a route/DNS record, or adding bindings, queues,
DLQs, Workflows, Durable Objects, secrets, databases, or a real deployment
command remains a separate approval checkpoint.
