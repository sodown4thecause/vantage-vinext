/**
 * Workers AI is a binding, not an HTTP API: present in the Worker runtime and
 * absent under Node (vitest). Callers must treat null as "feature unavailable"
 * and degrade explicitly instead of failing the whole request.
 */
export type AiBinding = {
  run(model: string, input: unknown): Promise<unknown>;
};

export async function getAi(): Promise<AiBinding | null> {
  try {
    const { env } = (await import("cloudflare:workers")) as unknown as {
      env: { AI?: AiBinding };
    };
    return env.AI ?? null;
  } catch {
    return null;
  }
}
