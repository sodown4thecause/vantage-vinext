import { buildFirstScanStatus, firstScanId } from "./repository";
import type {
  FirstScanRunView,
  FirstScanStatusView,
  ScanService,
  ScanStatus,
} from "./types";

/**
 * In-memory adapter for the workspace console. It exists so the route and page
 * contracts can ship and be tested before Slice 3 wires Neon; it is selected
 * only by VANTAGE_SCAN_BACKEND=memory, and the production default fails closed
 * (see lib/scan/index.ts).
 *
 * shortcut: single-process Map, no persistence, one fixed dev workspace;
 * upgrade in Slice 3 by implementing ScanService over Neon.
 */
export const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const SCAN_INTERVAL_HOURS = 24;
const TIME_ZONE = "UTC";

type StoredRun = {
  status: ScanStatus;
  read: number;
  relevant: number;
  picked: number;
  costUsd: string;
  capped: boolean;
  startedAt: Date | null;
  finishedAt: Date | null;
};

const runs = new Map<string, StoredRun>();

export function resetMemoryScanStore(): void {
  runs.clear();
}

function view(run: StoredRun): FirstScanRunView {
  return {
    status: run.status,
    read: run.read,
    relevant: run.relevant,
    picked: run.picked,
    costUsd: run.costUsd,
    capped: run.capped,
    startedAt: run.startedAt?.toISOString() ?? null,
    finishedAt: run.finishedAt?.toISOString() ?? null,
  };
}

export async function getFirstScanStatus(workspaceId: string): Promise<FirstScanStatusView> {
  const stored = runs.get(firstScanId(workspaceId)) ?? null;
  return buildFirstScanStatus({
    run: stored ? view(stored) : null,
    timeZone: TIME_ZONE,
    lastPolledAt: null,
    scanIntervalHours: SCAN_INTERVAL_HOURS,
  });
}

export async function startFirstScan(workspaceId: string): Promise<{ status: string }> {
  const id = firstScanId(workspaceId);
  const existing = runs.get(id);
  if (existing && (existing.status === "queued" || existing.status === "running")) {
    return { status: existing.status };
  }
  const run: StoredRun = {
    status: "queued",
    read: 0,
    relevant: 0,
    picked: 0,
    costUsd: "0.000000",
    capped: false,
    startedAt: new Date(),
    finishedAt: null,
  };
  runs.set(id, run);
  return { status: run.status };
}

export const memoryScanService: ScanService = {
  async authorize(workspaceId: string) {
    return workspaceId === DEV_WORKSPACE_ID
      ? ({ ok: true } as const)
      : ({ ok: false, status: 404 } as const);
  },
  getFirstScanStatus,
  startFirstScan,
};
