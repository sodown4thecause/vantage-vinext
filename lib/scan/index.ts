import { memoryScanService } from "./memory-repository";
import type { ScanService } from "./types";

/**
 * No Neon wiring yet (Slice 3), so the only authorized backend is the memory
 * adapter. The default refuses every workspace: the route answers 404 rather
 * than inventing scan state for an unknown caller.
 */
const unavailableScanService: ScanService = {
  async authorize() {
    return { ok: false, status: 404 } as const;
  },
  async getFirstScanStatus() {
    throw new Error("Scan backend is not configured");
  },
  async startFirstScan() {
    return { status: "failed" };
  },
};

export function getScanService(): ScanService {
  return process.env.VANTAGE_SCAN_BACKEND === "memory"
    ? memoryScanService
    : unavailableScanService;
}
