/**
 * Narrow, keyboard-navigable panel UI shared by the side panel and popup. It is
 * a thin, DOM-only shell over the pure modules: no network on open, no autosave,
 * and the only writes are the explicit Copy / Forget / Reset / consent-gated
 * save actions.
 *
 * Every node is built with `document.createElement` + `textContent` +
 * `replaceChildren`; the panel never assigns `innerHTML`, so untrusted pasted
 * text and model-shaped content can never become markup.
 */
import { buildBrief, buildIllustrativeSample, type Brief } from "./brief-contract";
import { copyText } from "./copy";
import { captureEditDiff, parseSkipReason, shadowGateCheck } from "./feedback-capture";
import { forget, reset, type StorageLike } from "./storage";
import { WorkspaceClient } from "./workspace-client";

export interface PanelOptions {
  storage?: StorageLike;
  workspaceOrigin?: string;
  clipboard?: (text: string) => Promise<void>;
}

interface ElProps {
  id?: string;
  className?: string;
  text?: string;
  attrs?: Record<string, string>;
  hidden?: boolean;
}

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: ElProps = {},
  ...children: Array<string | Node>
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props.id !== undefined) el.id = props.id;
  if (props.className !== undefined) el.className = props.className;
  if (props.text !== undefined) el.textContent = props.text;
  if (props.hidden) el.hidden = true;
  for (const [name, value] of Object.entries(props.attrs ?? {})) {
    el.setAttribute(name, value);
  }
  if (children.length > 0) el.append(...children);
  return el;
}

const SKIP_OPTIONS: ReadonlyArray<readonly [string, string]> = [
  ["", "— choose —"],
  ["already-answered", "Already answered"],
  ["no-concrete-opening", "No concrete opening"],
  ["nothing-new-from-this-founder", "Nothing new from this founder"],
  ["insufficient-evidence", "Insufficient evidence"],
];

function buildForm(): HTMLFormElement {
  const skipSelect = h(
    "select",
    { id: "skip-reason" },
    ...SKIP_OPTIONS.map(([value, label]) =>
      h("option", { text: label, attrs: { value } }),
    ),
  );

  return h(
    "form",
    { id: "brain-form", attrs: { novalidate: "" } },
    h("h1", { text: "Evidence brief" }),
    h("p", {
      className: "hint",
      text: "Paste your own source — never your browser tabs. Nothing leaves this panel until you choose.",
    }),

    h("label", { attrs: { for: "url" }, text: "Source URL" }),
    h("input", {
      id: "url",
      attrs: {
        name: "url",
        type: "url",
        placeholder: "https://docs.example.com/limitations",
      },
    }),

    h("label", { attrs: { for: "excerpt" }, text: "Excerpt (paste, unedited)" }),
    h("textarea", {
      id: "excerpt",
      attrs: {
        name: "excerpt",
        rows: "4",
        placeholder: "Paste one short passage that states a specific, checkable claim.",
      },
    }),

    h("label", { attrs: { for: "audience" }, text: "Who does your tool serve? (ICP)" }),
    h("input", {
      id: "audience",
      attrs: {
        name: "audience",
        type: "text",
        placeholder: "solo developers shipping dev tools",
      },
    }),

    h("label", {
      attrs: { for: "decision" },
      text: "The decision they face (optional)",
    }),
    h("input", {
      id: "decision",
      attrs: {
        name: "decision",
        type: "text",
        placeholder: "whether to adopt an AI-assisted workflow",
      },
    }),

    h("label", {
      attrs: { for: "product-name" },
      text: "Product name to remove from output (optional)",
    }),
    h("input", {
      id: "product-name",
      attrs: {
        name: "product-name",
        type: "text",
        placeholder: "Your product name",
        autocomplete: "off",
      },
    }),

    h("label", {
      attrs: { for: "product-url" },
      text: "Product link to remove from output (optional)",
    }),
    h("input", {
      id: "product-url",
      attrs: {
        name: "product-url",
        type: "url",
        placeholder: "https://your-product.example",
        autocomplete: "off",
      },
    }),

    h(
      "div",
      { className: "row" },
      h("button", { id: "generate", attrs: { type: "button" }, text: "Generate brief" }),
      h("button", {
        id: "sample",
        className: "secondary",
        attrs: { type: "button" },
        text: "Show illustrative sample",
      }),
    ),

    h("section", { id: "result", attrs: { "aria-live": "polite" }, hidden: true }),

    h(
      "div",
      { id: "actions", className: "row", hidden: true },
      h("button", { id: "copy", attrs: { type: "button" }, text: "Copy" }),
      h("button", {
        id: "forget",
        className: "danger",
        attrs: { type: "button" },
        text: "Forget",
      }),
      h("button", {
        id: "reset",
        className: "danger",
        attrs: { type: "button" },
        text: "Reset",
      }),
    ),

    h(
      "fieldset",
      { id: "skip-group" },
      h("legend", { text: "Skip this brief (optional, one tap)" }),
      h("label", { attrs: { for: "skip-reason" }, text: "Reason" }),
      skipSelect,
      h("button", {
        id: "skip-btn",
        className: "secondary",
        attrs: { type: "button" },
        text: "Record skip",
      }),
      h("p", { id: "skip-status", className: "status", attrs: { role: "status" } }),
    ),

    h(
      "fieldset",
      { id: "save-group", hidden: true },
      h("legend", { text: "Save to workspace (optional, after value)" }),
      h("p", {
        className: "hint",
        text: "Saving is separate and opt-in. It never happens automatically.",
      }),
      h("label", {
        attrs: { for: "edit-brief" },
        text: "Edit the brief (your changes are captured)",
      }),
      h("textarea", { id: "edit-brief", attrs: { name: "edit-brief", rows: "6" } }),
      h("label", {
        attrs: { for: "edit-why" },
        text: "Why this edit (optional, one line)",
      }),
      h("input", {
        id: "edit-why",
        attrs: { type: "text", placeholder: "clarified the audience" },
      }),
      h("label", {
        attrs: { for: "workspace-token" },
        text: "Workspace token (optional, pasted)",
      }),
      h("input", {
        id: "workspace-token",
        attrs: {
          type: "password",
          autocomplete: "off",
          placeholder: "Paste a scoped token",
        },
      }),
      h(
        "label",
        { className: "check" },
        h("input", { id: "consent", attrs: { type: "checkbox" } }),
        "I consent to save this brief to my workspace.",
      ),
      h("button", {
        id: "save-btn",
        attrs: { type: "button" },
        text: "Save to workspace",
      }),
      h("p", { id: "save-status", className: "status", attrs: { role: "status" } }),
    ),
  );
}

export function mountPanel(root: HTMLElement, options: PanelOptions = {}): void {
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

  root.replaceChildren(buildForm());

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
  const productUrl = $<HTMLInputElement>("#product-url");
  const result = $<HTMLElement>("#result");
  const actions = $<HTMLElement>("#actions");
  const saveGroup = $<HTMLElement>("#save-group");
  const skipReason = $<HTMLSelectElement>("#skip-reason");
  const skipStatus = $<HTMLElement>("#skip-status");
  const editBrief = $<HTMLTextAreaElement>("#edit-brief");
  const editWhy = $<HTMLInputElement>("#edit-why");
  const workspaceToken = $<HTMLInputElement>("#workspace-token");
  const consent = $<HTMLInputElement>("#consent");
  const saveStatus = $<HTMLElement>("#save-status");
  const saveBtn = $<HTMLButtonElement>("#save-btn");

  let current: Brief | null = null;
  /** The brief as first rendered; the editable textarea is diffed against it. */
  let renderedText = "";
  let skipped: string | null = null;
  let saveGeneration = 0;

  function render(brief: Brief): void {
    saveGeneration += 1;
    current = brief;
    renderedText = copyText(brief);
    skipped = null;
    skipReason.value = "";
    skipStatus.textContent = "";
    editBrief.value = renderedText;
    editWhy.value = "";
    saveBtn.disabled = brief.illustrative === true;
    saveStatus.textContent =
      brief.illustrative === true ? "Illustrative sample — not saveable to a workspace." : "";

    const gate = shadowGateCheck(brief, productName.value || undefined);
    const heading = h(
      "h2",
      {},
      ...(brief.illustrative
        ? [h("strong", { text: "Illustrative sample" }), " — "]
        : []),
      "Brief",
    );

    const pairs: Array<[string, string]> = [
      ["Question", brief.suggestedQuestion],
      ["Evidence", brief.supportingPassage.text],
      ["Source", brief.supportingPassage.source],
      ["Conditions", brief.supportingPassage.conditions],
      ["Limit", brief.supportingPassage.limit],
      ["Community", `${brief.community.name} — ${brief.community.reason}`],
      ["Rule check", brief.community.ruleCheck],
    ];
    const list = h("dl", {});
    for (const [term, value] of pairs) {
      list.append(h("dt", { text: term }), h("dd", { text: value }));
    }

    const nodes: Node[] = [heading, list];
    if (!gate.passed) {
      nodes.push(h("p", { className: "warn", text: `Gate: ${gate.failures.join(", ")}` }));
    }
    result.replaceChildren(...nodes);
    result.hidden = false;
    actions.hidden = false;
    saveGroup.hidden = false;
  }

  function renderNoFit(nextTest: string): void {
    current = null;
    renderedText = "";
    skipped = null;
    editBrief.value = "";
    saveBtn.disabled = false;
    saveStatus.textContent = "";
    result.replaceChildren(
      h("h2", { text: "No destination" }),
      h("p", { text: nextTest }),
    );
    result.hidden = false;
    actions.hidden = true;
    saveGroup.hidden = true;
  }

  $<HTMLButtonElement>("#generate").addEventListener("click", () => {
    const outcome = buildBrief({
      audience: audience.value,
      decision: decision.value || undefined,
      productName: productName.value || undefined,
      productUrl: productUrl.value || undefined,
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
  });

  $<HTMLButtonElement>("#skip-btn").addEventListener("click", () => {
    const reason = parseSkipReason(skipReason.value);
    if (!reason) {
      skipStatus.textContent = "Choose a reason.";
      return;
    }
    skipped = reason;
    skipStatus.textContent = `Skipped: ${reason}`;
    // Keep `current` and the rendered brief: the skip reason is feedback that
    // is only saved when the founder chooses Save, so it must not be discarded.
  });

  $<HTMLButtonElement>("#save-btn").addEventListener("click", async () => {
    if (!current) {
      saveStatus.textContent = "Generate a brief first.";
      return;
    }
    if (current.illustrative === true) {
      saveStatus.textContent = "Illustrative samples can't be saved to a workspace.";
      return;
    }
    if (!consent.checked) {
      saveStatus.textContent = "Consent is required before saving.";
      return;
    }
    const generation = saveGeneration;
    const diff = captureEditDiff(renderedText, editBrief.value, editWhy.value);
    const client = new WorkspaceClient({ origin });
    const resultSave = await client.saveWorkspace({
      workspaceId: "lead-magnet",
      accessToken: workspaceToken.value,
      consent: true,
      payload: { brief: current, editDiff: diff, skipReason: skipped },
    });
    if (generation !== saveGeneration) return;
    saveStatus.textContent = resultSave.ok
      ? `Saved (${resultSave.status}).`
      : `Not saved: ${resultSave.error}.`;
    workspaceToken.value = "";
  });

  /**
   * Forget and Reset both clear every input, the rendered brief nodes and all
   * local state, so no draft, edit or skip reason survives the click.
   */
  function clearPanel(): void {
    saveGeneration += 1;
    current = null;
    renderedText = "";
    skipped = null;
    result.replaceChildren();
    result.hidden = true;
    actions.hidden = true;
    saveGroup.hidden = true;

    url.value = "";
    excerpt.value = "";
    audience.value = "";
    decision.value = "";
    productName.value = "";
    productUrl.value = "";
    editBrief.value = "";
    editWhy.value = "";
    workspaceToken.value = "";
    skipReason.value = "";
    skipStatus.textContent = "";
    saveStatus.textContent = "";
    consent.checked = false;
    saveBtn.disabled = false;
  }
}
