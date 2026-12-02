import { describe, expect, it, vi } from "vitest";
import {
  DRAFT_KEY,
  forget,
  loadState,
  reset,
  saveState,
  type LocalState,
  type StorageLike,
} from "../src/lib/storage";

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>();
  setCalls = 0;
  removeCalls = 0;
  clearCalls = 0;

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.setCalls++;
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.removeCalls++;
    this.map.delete(key);
  }
  clear(): void {
    this.clearCalls++;
    this.map.clear();
  }
}

const state: LocalState = {
  draft: { url: "https://x.example", excerpt: "quoted", audience: "solo devs" },
};

describe("storage: loadState is read-only (zero autosave)", () => {
  it("returns null on an empty store", () => {
    const s = new MemoryStorage();
    expect(loadState(s)).toBeNull();
  });

  it("never writes during a load", () => {
    const s = new MemoryStorage();
    loadState(s);
    expect(s.setCalls).toBe(0);
    expect(s.clearCalls).toBe(0);
    expect(s.removeCalls).toBe(0);
  });
});

describe("storage: explicit save round-trips", () => {
  it("persists and restores state under the draft key", () => {
    const s = new MemoryStorage();
    saveState(s, state);
    expect(s.getItem(DRAFT_KEY)).not.toBeNull();
    expect(loadState(s)).toEqual(state);
  });
});

describe("storage: Forget and Reset clear all local state", () => {
  it("forget clears the whole store", () => {
    const s = new MemoryStorage();
    saveState(s, state);
    forget(s);
    expect(s.clearCalls).toBe(1);
    expect(loadState(s)).toBeNull();
  });

  it("reset clears the whole store", () => {
    const s = new MemoryStorage();
    saveState(s, state);
    reset(s);
    expect(s.clearCalls).toBe(1);
    expect(loadState(s)).toBeNull();
  });
});
