import { parseTriggerDelivery } from "@neon/functions/triggers";

/** start/end are whole UTC days before the run; scheduledAt is the exact slot. */
type Window = { start: string; end: string; scheduledAt: string };
type Summary = { ok: boolean } & Record<string, unknown>;

// Only expose through Neon's proxy, which strips caller-supplied x-neon-* headers.
// Use scheduled time, even on redelivery after midnight.
export function scheduled(
  name: string,
  run: (window: Window) => Promise<Summary>,
  options: { days?: number } = {},
) {
  return {
    async fetch(request: Request): Promise<Response> {
      if (new URL(request.url).pathname !== "/run") return new Response(null, { status: 404 });
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const parsed = await parseTriggerDelivery(request);
      if (!parsed.ok) {
        return new Response(null, { status: parsed.error === "invalid_body" ? 400 : 401 });
      }
      const { invocation } = parsed;
      if (invocation.type !== "schedule" || invocation.trigger.name !== name) {
        return new Response(null, { status: 403 });
      }
      const midnight = new Date(invocation.data.scheduledAt);
      if (!Number.isFinite(midnight.getTime())) return new Response(null, { status: 400 });
      const scheduledAt = midnight.toISOString();
      midnight.setUTCHours(0, 0, 0, 0);
      const days =
        Number.isInteger(options.days) && (options.days ?? 0) > 0 ? options.days! : 1;
      const end = midnight.toISOString();
      midnight.setUTCDate(midnight.getUTCDate() - days);
      const start = midnight.toISOString();
      const day = start.slice(0, 10);
      const operation = { job: name, day, invocationId: invocation.invocationId };
      try {
        const summary = await run({ start, end, scheduledAt });
        const report = { ...operation, ...summary };
        console.info(JSON.stringify(report));
        return Response.json(report, { status: summary.ok ? 200 : 500 });
      } catch {
        // Never forward driver messages, source text or credentials.
        const failure = { ...operation, ok: false, error: "job_failed" };
        console.info(JSON.stringify(failure));
        return Response.json(failure, { status: 500 });
      }
    },
  };
}
