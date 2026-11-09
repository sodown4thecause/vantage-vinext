import { memoryBackend } from "@/lib/workspace/access";
import { memoryScanService } from "./memory-repository";
import { neonScanService } from "./neon-repository";
import type { ScanService } from "./types";

/**
 * No backend refuses rather than inventing scan state for an unknown caller; the
 * route answers 503. Neon is selected whenever a database is configured, and the
 * memory adapter stays available for local UI work behind VANTAGE_BACKEND=memory.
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
  if (memoryBackend()) return memoryScanService;
  if (process.env.DATABASE_URL || process.env.TEST_DATABASE_URL) {
    return neonScanService;
  }
  return unavailableScanService;
}
