import type {
  FirstScanRunView,
  FirstScanStatusView,
} from "./types";

export const firstScanId = (workspaceId: string) => `first-${workspaceId}`;

/** Fewer documents than this read means the sources, not the topics, drive an empty result. */
export const FEW_DOCUMENTS_READ = 50;

export const REASON_FEW_SOURCES =
  "Few sources are configured. Check your sources or add one.";
export const REASON_TOPICS_TOO_NARROW =
  "Your topics may be too narrow. Try broader wording in your profile.";

export function nothingStrongReason(read: number): "few_sources" | "topics_too_narrow" {
  return read < FEW_DOCUMENTS_READ ? "few_sources" : "topics_too_narrow";
}

export type BuildStatusInput = {
  run: FirstScanRunView | null;
  timeZone: string;
  /** Most recent poll across the workspace sources, if any. */
  lastPolledAt: string | null;
  scanIntervalHours: number;
  scanHealth?: unknown | null;
  now?: number;
};

/**
 * The baseline's status arithmetic, kept pure so the memory adapter and the
 * Neon adapter cannot drift: next scan is at least now, at least one interval
 * after the last poll.
 */
export function buildFirstScanStatus({
  run,
  timeZone,
  lastPolledAt,
  scanIntervalHours,
  scanHealth = null,
  now = Date.now(),
}: BuildStatusInput): FirstScanStatusView {
  const last = lastPolledAt ? new Date(lastPolledAt).getTime() : now;
  return {
    run,
    nextScanAt: new Date(Math.max(now, last + scanIntervalHours * 3600_000)).toISOString(),
    timeZone,
    scanHealth,
    reason:
      nothingStrongReason(run?.read ?? 0) === "few_sources"
        ? REASON_FEW_SOURCES
        : REASON_TOPICS_TOO_NARROW,
  };
}
