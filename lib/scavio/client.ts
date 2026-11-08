import type { Scavio } from "scavio";
import type { AdapterEnv } from "@/lib/env";

/** Scavio X API: structured JSON, no X developer account. Primary X provider (issue #10). */
export function hasScavioApiKey(
  env: AdapterEnv = process.env,
): boolean {
  return Boolean(env.SCAVIO_API_KEY?.trim());
}

export async function createScavioClient(
  apiKey: string = process.env.SCAVIO_API_KEY ?? "",
): Promise<Scavio> {
  const key = apiKey.trim();
  if (!key) {
    throw new Error("SCAVIO_API_KEY is not configured");
  }
  const { Scavio } = await import("scavio");
  return new Scavio({ apiKey: key, maxRetries: 0, timeout: 30_000 });
}
