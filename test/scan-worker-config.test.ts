import { describe, expect, it } from "vitest";

import config from "@/cloudflare.config";

/**
 * The config is the slice's contract with the platform: if a trigger or binding
 * is dropped here, the cron silently stops and no test elsewhere notices. These
 * assertions are shape checks only; they do not prove a resource exists.
 */
describe("worker config for background jobs", () => {
  const worker = config.worker as unknown as {
    entrypoint?: string;
    triggers?: Array<Record<string, unknown>>;
    exports?: Record<string, Record<string, unknown>>;
    env?: Record<string, unknown>;
  };

  it("points the entry at our worker so event handlers are reachable", () => {
    expect(worker.entrypoint).toBe("./worker/index.ts");
  });

  it("declares an hourly cron and the scan queue consumer", () => {
    const triggers = worker.triggers ?? [];
    expect(triggers).toContainEqual({ type: "scheduled", schedule: "0 * * * *" });
    expect(triggers).toContainEqual(
      expect.objectContaining({
        type: "queue",
        name: "vantage-scan-jobs",
        deadLetterQueue: "vantage-scan-jobs-dlq",
      }),
    );
  });

  it("declares the workflow export and both job bindings", () => {
    expect(worker.exports?.ScanWorkspace).toEqual(
      expect.objectContaining({ type: "workflow", name: "vantage-scan" }),
    );
    expect(worker.env).toHaveProperty("SCAN_QUEUE");
    expect(worker.env).toHaveProperty("SCAN_WORKFLOW");
  });
});
