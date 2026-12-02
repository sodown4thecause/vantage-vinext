/**
 * Narrow, keyboard-navigable panel UI shared by the side panel and popup. It is
 * a thin, DOM-only shell over the pure modules: no network on open, no autosave,
 * and the only writes are the explicit Copy / Forget / Reset / consent-gated
 * save actions.
 */
import { buildBrief, buildIllustrativeSample, type Brief } from "./brief-contract";
import { copyText } from "./copy";
import { captureEditDiff, parseSkipReason, shadowGateCheck } from "./feedback-capture";
import { forget, reset, type StorageLike } from "./storage";
import { WorkspaceClient } from "./workspace-client";

const TEMPLATE = `
  <form id="brain-form" novalidate>
    <h1>Evidence brief</h1>
    <p class="hint">Paste your own source — never your browser tabs. Nothing leaves this panel until you choose.</p>

    <label for="url">Source URL</label>
    <input id="url" name="url" type="url" placeholder="https://docs.example.com/limitations" />

    <label for="excerpt">Excerpt (paste, unedited)</label>
    <textarea id="excerpt" name="excerpt" rows="4" placeholder="Paste one short passage that states a specific, checkable claim."></textarea>

    <label for="audience">Who does your tool serve? (ICP)</label>
    <input id="audience" name="audience" type="text" placeholder="solo developers shipping dev tools" />

    <label for="decision">The decision they face (optional)</label>
    <input id="decision" name="decision" type="text" placeholder="whether to adopt an AI-assisted workflow" />

    <label for="product-name">Product name to remove from output (optional)</label>
    <input id="product-name" name="product-name" type="text" placeholder="Your product name" autocomplete="off" />

    <div class="row">
      <button type="button" id="generate">Generate brief</button>
      <button type="button" id="sample" class="secondary">Show illustrative sample</button>
    </div>

    <section id="result" aria-live="polite" hidden></section>

    <div class="row" id="actions" hidden>
      <button type="button" id="copy">Copy</button>
      <button type="button" id="forget" class="danger">Forget</button>
      <button type="button" id="reset" class="danger">Reset</button>
    </div>

    <fieldset id="skip-group">
      <legend>Skip this brief (optional, one tap)</legend>
      <label for="skip-reason">Reason</label>
      <select id="skip-reason">
        <option value="">— choose —</option>
        <option value="already-answered">Already answered</option>
        <option value="no-concrete-opening">No concrete opening</option>
        <option value="nothing-new-from-this-founder">Nothing new from this founder</option>
        <option value="insufficient-evidence">Insufficient evidence</option>
      </select>
      <button type="button" id="skip-btn" class="secondary">Record skip</button>
      <p id="skip-status" class="status" role="status"></p>
    </fieldset>

    <fieldset id="save-group" hidden>
      <legend>Save to workspace (optional, after value)</legend>
      <p class="hint">Saving is separate and opt-in. It never happens automatically.</p>
      <label for="edit-why">Why this edit (optional, one line)</label>
      <input id="edit-why" type="text" placeholder="clarified the audience" />
      <label for="workspace-token">Workspace token (optional, pasted)</label>
      <input id="workspace-token" type="password" autocomplete="off" placeholder="Paste a scoped token" />
      <label class="check">
        <input id="consent" type="checkbox" />
        I consent to save this brief to my workspace.
      </label>
      <button type="button" id="save-btn">Save to workspace</button>
      <p id="save-status" class="status" role="status"></p>
    </fieldset>
  </form>
`;

export interface PanelOptions {
  storage?: StorageLike;
  workspaceOrigin?: string;
  clipboard?: (text: string) => Promise<void>;
}

export function mountPanel(root: HTMLElement, options: PanelOptions = {}): void {
  root.innerHTML = TEMPLATE;

  const storage = options.storage ?? window.localStorage;
  const origin = options.workspaceOrigin ?? "https://contextfor.dev";
  const writeClipboard =
    options.clipboard ??
    (async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        // Fallback for environments without the async clipboard API.
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
      }
    });

  const $ = <T extends HTMLElement>(sel: string): T => {
    const el = root.querySelector<T>(sel);
    if (!el) throw new Error(`missing element: ${sel}`);
    return el;
  };

  const url = $<HTMLInputElement>("#url");
  const excerpt = $<HTMLTextAreaElement>("#excerpt");
  const audience = $<HTMLInputElement>("#audience");
  const decision = $<HTMLInputElement>("#decision");
  const productName = $<HTMLInputElement>("#product-name");
  const result = $<HTMLElement>("#result");
  const actions = $<HTMLElement>("#actions");
  const saveGroup = $<HTMLElement>("#save-group");
  const skipReason = $<HTMLSelectElement>("#skip-reason");
  const skipStatus = $<HTMLElement>("#skip-status");
  const editWhy = $<HTMLInputElement>("#edit-why");
  const workspaceToken = $<HTMLInputElement>("#workspace-token");
  const consent = $<HTMLInputElement>("#consent");
  const saveStatus = $<HTMLElement>("#save-status");

  let current: Brief | null = null;
  let skipped: string | null = null;

  function render(brief: Brief): void {
    current = brief;
    skipped = null;
    skipStatus.textContent = "";

    const gate = shadowGateCheck(brief, productName.value || undefined);
    const label = brief.illustrative ? "<strong>Illustrative sample</strong> — " : "";

    result.innerHTML = `
      <h2>${label}Brief</h2>
      <dl>
        <dt>Question</dt><dd>${escapeHtml(brief.suggestedQuestion)}</dd>
        <dt>Evidence</dt><dd>${escapeHtml(brief.supportingPassage.text)}</dd>
        <dt>Source</dt><dd>${escapeHtml(brief.supportingPassage.source)}</dd>
        <dt>Conditions</dt><dd>${escapeHtml(brief.supportingPassage.conditions)}</dd>
        <dt>Limit</dt><dd>${escapeHtml(brief.supportingPassage.limit)}</dd>
        <dt>Community</dt><dd>${escapeHtml(brief.community.name)} — ${escapeHtml(brief.community.reason)}</dd>
        <dt>Rule check</dt><dd>${escapeHtml(brief.community.ruleCheck)}</dd>
      </dl>
      ${gate.passed ? "" : `<p class="warn">Gate: ${escapeHtml(gate.failures.join(", "))}</p>`}
    `;
    result.hidden = false;
    actions.hidden = false;
    saveGroup.hidden = false;
  }

  function renderNoFit(nextTest: string): void {
    current = null;
    result.innerHTML = `<h2>No destination</h2><p>${escapeHtml(nextTest)}</p>`;
    result.hidden = false;
    actions.hidden = true;
    saveGroup.hidden = true;
  }

  $<HTMLButtonElement>("#generate").addEventListener("click", () => {
    const outcome = buildBrief({
      audience: audience.value,
      decision: decision.value || undefined,
      productName: productName.value || undefined,
      evidence: { url: url.value, excerpt: excerpt.value },
    });
    if (outcome.kind === "brief") render(outcome);
    else renderNoFit(outcome.nextTest);
  });

  $<HTMLButtonElement>("#sample").addEventListener("click", () => {
    render(buildIllustrativeSample());
  });

  $<HTMLButtonElement>("#copy").addEventListener("click", async () => {
    if (!current) return;
    await writeClipboard(copyText(current));
  });

  $<HTMLButtonElement>("#forget").addEventListener("click", () => {
    forget(storage);
    clearPanel();
  });

  $<HTMLButtonElement>("#reset").addEventListener("click", () => {
    reset(storage);
    clearPanel();
    url.value = "";
    excerpt.value = "";
    audience.value = "";
    decision.value = "";
    productName.value = "";
  });

  $<HTMLButtonElement>("#skip-btn").addEventListener("click", () => {
    const reason = parseSkipReason(skipReason.value);
    if (!reason) {
      skipStatus.textContent = "Choose a reason.";
      return;
    }
    skipped = reason;
    skipStatus.textContent = `Skipped: ${reason}`;
    if (current) {
      // A skipped brief is no longer a destination.
      current = null;
      result.hidden = true;
      actions.hidden = true;
      saveGroup.hidden = true;
    }
  });

  $<HTMLButtonElement>("#save-btn").addEventListener("click", async () => {
    if (!current) {
      saveStatus.textContent = "Generate a brief first.";
      return;
    }
    if (!consent.checked) {
      saveStatus.textContent = "Consent is required before saving.";
      return;
    }
    const diff = captureEditDiff(
      current.supportingPassage.text,
      current.supportingPassage.text,
      editWhy.value,
    );
    const client = new WorkspaceClient({ origin });
    const resultSave = await client.saveWorkspace({
      workspaceId: "lead-magnet",
      accessToken: workspaceToken.value,
      consent: true,
      payload: { brief: current, editDiff: diff, skipReason: skipped },
    });
    saveStatus.textContent = resultSave.ok
      ? `Saved (${resultSave.status}).`
      : `Not saved: ${resultSave.error}.`;
    workspaceToken.value = "";
  });

  function clearPanel(): void {
    current = null;
    skipped = null;
    result.hidden = true;
    actions.hidden = true;
    saveGroup.hidden = true;
    skipStatus.textContent = "";
    saveStatus.textContent = "";
    skipReason.value = "";
    editWhy.value = "";
    workspaceToken.value = "";
    consent.checked = false;
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
