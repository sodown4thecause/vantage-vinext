import { memoryBackend } from "@/lib/workspace/access";
import { memoryScanService } from "./memory-repository";
import type { ScanService } from "./types";

/**
 * No Neon wiring yet (Slice 3), so the only authorized backend is the memory
 * adapter. The default refuses rather than inventing scan state for an unknown
 * caller; the route answers 404 for every workspace.
 */
const unavailableScanService: ScanService = {
  async getFirstScanStatus() {
    throw new Error("Scan backend is not configured");
  },
  async startFirstScan() {
    return { status: "failed" };
  },
};

export function getScanService(): ScanService {
  return memoryBackend() ? memoryScanService : unavailableScanService;
}
