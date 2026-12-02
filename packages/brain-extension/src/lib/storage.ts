/**
 * Explicit local state for the lead-magnet panel. Storage is read-only on load
 * (no autosave on mount/open); `saveState` is the only writer and is called only
 * by an explicit user action. `forget` and `reset` clear all local state.
 */
import type { Brief } from "./brief-contract";

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem" | "clear">;

export const DRAFT_KEY = "brain-extension:draft";

export interface DraftInput {
  url: string;
  excerpt: string;
  audience: string;
  decision?: string;
}

export interface LocalState {
  brief?: Brief;
  draft?: DraftInput;
}

export function loadState(storage: StorageLike): LocalState | null {
  const raw = storage.getItem(DRAFT_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as LocalState;
  } catch {
    return null;
  }
}

export function saveState(storage: StorageLike, state: LocalState): void {
  storage.setItem(DRAFT_KEY, JSON.stringify(state));
}

/** Forget the current brief: clear all local state. */
export function forget(storage: StorageLike): void {
  storage.clear();
}

/** Reset the whole form and any generated state: clear all local state. */
export function reset(storage: StorageLike): void {
  storage.clear();
}
