/** Mirrors the baseline's `scan_run.status` domain (lib/db/schema.ts in the OpenNext repo). */
export type ScanStatus = "queued" | "running" | "done" | "partial" | "failed";

/** The run fields the baseline route exposes to the console. */
export type FirstScanRunView = {
  status: ScanStatus;
  read: number;
  relevant: number;
  picked: number;
  costUsd: string;
  capped: boolean;
  startedAt: string | null;
  finishedAt: string | null;
};

/** GET /api/workspace/first-scan body, pinned in test/fixtures/parity/contracts.json. */
export type FirstScanStatusView = {
  run: FirstScanRunView | null;
  nextScanAt: string;
  timeZone: string;
  scanHealth: unknown | null;
  reason: string;
};

export type ScanAuthorization =
  | { ok: true }
  | { ok: false; status: 401 | 403 | 404 };

/**
 * The data edge for the workspace console. Slice 3 replaces the adapter behind
 * this interface with Neon; the route and page contracts do not change.
 */
export interface ScanService {
  authorize(workspaceId: string): Promise<ScanAuthorization>;
  getFirstScanStatus(workspaceId: string): Promise<FirstScanStatusView>;
  startFirstScan(workspaceId: string, retry?: boolean): Promise<{ status: string }>;
}
