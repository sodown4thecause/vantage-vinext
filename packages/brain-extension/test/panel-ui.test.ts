import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStubDom, type StubDocument, type StubElement } from "./dom-stub";
import { mountPanel } from "../src/lib/panel";
import { DRAFT_KEY, saveState, type StorageLike } from "../src/lib/storage";

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>();
  clearCalls = 0;

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  clear(): void {
    this.clearCalls++;
    this.map.clear();
  }
}

let dom: { document: StubDocument; root: StubElement };
let storage: MemoryStorage;
let fetchImpl: ReturnType<typeof vi.fn>;

beforeEach(() => {
  dom = createStubDom();
  storage = new MemoryStorage();
  fetchImpl = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("fetch", fetchImpl);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function mount(): StubElement {
  mountPanel(dom.root as unknown as HTMLElement, {
    storage,
    clipboard: async () => {},
  });
  return dom.root;
}

function field<T extends StubElement = StubElement>(root: StubElement, selector: string): T {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`missing ${selector}`);
  return el;
}

async function click(root: StubElement, selector: string): Promise<void> {
  await field(root, selector).click();
}

function fillSource(root: StubElement): void {
  field(root, "#url").value = "https://docs.example.com/limitations";
  field(root, "#excerpt").value =
    "The tool indexes public developer discussions and returns the top thread by relevance.";
  field(root, "#audience").value = "solo developers shipping dev tools";
  field(root, "#decision").value = "whether to adopt an AI-assisted workflow";
}

async function generate(root: StubElement): Promise<void> {
  fillSource(root);
  await click(root, "#generate");
}

function expectFormCleared(root: StubElement): void {
  for (const selector of [
    "#url",
    "#excerpt",
    "#audience",
    "#decision",
    "#product-name",
    "#product-url",
    "#edit-brief",
    "#edit-why",
    "#workspace-token",
    "#skip-reason",
  ]) {
    expect(field(root, selector).value, selector).toBe("");
  }
  expect(field(root, "#result").children, "#result nodes").toHaveLength(0);
  expect(field(root, "#result").hidden).toBe(true);
  expect(field(root, "#skip-status").textContent).toBe("");
  expect(field(root, "#save-status").textContent).toBe("");
  expect(field<StubElement>(root, "#consent").checked).toBe(false);
}

describe("mountPanel: lifecycle", () => {
  it("mounts the form without any network call", () => {
    const root = mount();
    expect(root.querySelector("#brain-form")).not.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("generates a brief without any network call", async () => {
    const root = mount();
    await generate(root);
    expect(field(root, "#result").hidden).toBe(false);
    expect(field(root, "#result").textContent).toContain(
      "indexes public developer discussions",
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("mountPanel: editable brief and real edit capture", () => {
  it("prefills an editable brief and captures a genuine before/after diff", async () => {
    const root = mount();
    await generate(root);

    const editBrief = field<StubElement>(root, "#edit-brief");
    expect(editBrief.value.length).toBeGreaterThan(0);

    editBrief.value = `${editBrief.value}\n\n[founder edit] tightened the question`;
    field(root, "#edit-why").value = "tightened the question";
    field(root, "#workspace-token").value = "test-session-token-fixture";
    field<StubElement>(root, "#consent").checked = true;

    await click(root, "#save-btn");

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const body = JSON.parse(
      (fetchImpl.mock.calls[0][1] as RequestInit).body as string,
    ) as { editDiff: { before: string; after: string; why?: string } };
    expect(body.editDiff.before).not.toBe(body.editDiff.after);
    expect(body.editDiff.after).toContain("[founder edit]");
    expect(body.editDiff.why).toBe("tightened the question");
    expect(field(root, "#save-status").textContent).toContain("Saved");
  });
});

describe("mountPanel: one-tap skip stays saveable", () => {
  it("records the skip reason without discarding the current brief", async () => {
    const root = mount();
    await generate(root);

    field(root, "#skip-reason").value = "already-answered";
    await click(root, "#skip-btn");

    expect(field(root, "#skip-status").textContent).toContain("Skipped: already-answered");
    expect(field(root, "#result").hidden).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();

    field(root, "#workspace-token").value = "test-session-token-fixture";
    field<StubElement>(root, "#consent").checked = true;
    await click(root, "#save-btn");

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const body = JSON.parse(
      (fetchImpl.mock.calls[0][1] as RequestInit).body as string,
    ) as { skipReason: string | null };
    expect(body.skipReason).toBe("already-answered");
  });
});

describe("mountPanel: Forget and Reset clear inputs, DOM and storage", () => {
  for (const action of ["#forget", "#reset"] as const) {
    it(`${action} clears every input, the rendered brief and storage`, async () => {
      const root = mount();
      saveState(storage, { draft: { url: "seed", excerpt: "seed", audience: "seed" } });
      await generate(root);

      field(root, "#product-name").value = "Vantage";
      field(root, "#product-url").value = "https://vantage.example";
      field(root, "#edit-why").value = "why";
      field(root, "#workspace-token").value = "test-session-token-fixture";
      field(root, "#edit-brief").value = "edited";
      field(root, "#skip-reason").value = "insufficient-evidence";
      field<StubElement>(root, "#consent").checked = true;

      await click(root, action);

      expectFormCleared(root);
      expect(storage.getItem(DRAFT_KEY)).toBeNull();
      expect(storage.clearCalls).toBe(1);
    });
  }
});

describe("mountPanel: illustrative samples cannot be saved", () => {
  it("disables Save for an illustrative sample and never calls fetch", async () => {
    const root = mount();
    await click(root, "#sample");

    expect(field(root, "#result").textContent).toContain("Illustrative sample");
    expect(field<StubElement>(root, "#save-btn").disabled).toBe(true);

    field(root, "#workspace-token").value = "test-session-token-fixture";
    field<StubElement>(root, "#consent").checked = true;
    await click(root, "#save-btn");

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(field(root, "#save-status").textContent).toMatch(/illustrative/i);
  });

  it("resets editWhy and skipReason when generating a new brief, and ignores stale in-flight saves after Reset", async () => {
    let resolveSave!: (res: Response) => void;
    const fetchImpl = vi.fn().mockImplementation(
      () => new Promise<Response>((resolve) => { resolveSave = resolve; }),
    );
    vi.stubGlobal("fetch", fetchImpl);

    const root = mount();
    fillSource(root);
    await click(root, "#generate");
    field(root, "#edit-why").value = "Old brief reason";
    field(root, "#skip-reason").value = "already-answered";

    // Re-generating clears stale editWhy & skipReason from previous brief.
    await click(root, "#generate");
    expect(field(root, "#edit-why").value).toBe("");
    expect(field(root, "#skip-reason").value).toBe("");

    // Start an async save, then Reset and enter a fresh token before save resolves.
    field(root, "#workspace-token").value = "old-value";
    field<StubElement>(root, "#consent").checked = true;
    const pendingClick = click(root, "#save-btn");
    await click(root, "#reset");
    field(root, "#workspace-token").value = "new-value";

    resolveSave(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await pendingClick;

    expect(field(root, "#workspace-token").value).toBe("new-value");
    expect(field(root, "#save-status").textContent).toBe("");
  });
});

describe("panel source hygiene", () => {
  const panelSource = readFileSync(
    fileURLToPath(new URL("../src/lib/panel.ts", import.meta.url)),
    "utf8",
  );

  it("assigns no innerHTML or insertAdjacentHTML (XSS structurally impossible)", () => {
    expect(panelSource).not.toMatch(/\.innerHTML\s*=/);
    expect(panelSource).not.toMatch(/innerHTML\s*\+=/);
    expect(panelSource).not.toMatch(/insertAdjacentHTML/);
  });

  it("has one shared stylesheet instead of duplicated entrypoint CSS", () => {
    const shared = fileURLToPath(new URL("../src/styles/panel.css", import.meta.url));
    const popup = fileURLToPath(new URL("../entrypoints/popup/style.css", import.meta.url));
    const sidepanel = fileURLToPath(
      new URL("../entrypoints/sidepanel/style.css", import.meta.url),
    );
    expect(existsSync(shared)).toBe(true);
    expect(existsSync(popup)).toBe(false);
    expect(existsSync(sidepanel)).toBe(false);
  });
});
