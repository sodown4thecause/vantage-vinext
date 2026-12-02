/**
 * Minimal, dependency-free DOM stub for the panel UI tests. The repo has no
 * jsdom/happy-dom install, so this supplies exactly the surface `mountPanel`
 * uses: element creation, text/attribute properties, `replaceChildren`, id
 * lookup and awaited click dispatch. Test-only — never imported by src.
 */

type Listener = (event: { type: string }) => unknown;

export class StubNode {
  children: StubNode[] = [];
  parentNode: StubNode | null = null;
  private ownText = "";

  get textContent(): string {
    return this.ownText + this.children.map((child) => child.textContent).join("");
  }

  set textContent(value: string) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this.ownText = String(value);
  }

  appendChild<T extends StubNode>(node: T): T {
    node.parentNode = this;
    this.children.push(node);
    return node;
  }

  append(...nodes: Array<StubNode | string>): void {
    for (const node of nodes) {
      this.appendChild(typeof node === "string" ? new StubText(node) : node);
    }
  }

  replaceChildren(...nodes: Array<StubNode | string>): void {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this.ownText = "";
    this.append(...nodes);
  }

  remove(): void {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
    this.parentNode = null;
  }
}

class StubText extends StubNode {
  constructor(text: string) {
    super();
    this.textContent = text;
  }
}

export class StubElement extends StubNode {
  tagName: string;
  id = "";
  className = "";
  value = "";
  type = "";
  name = "";
  placeholder = "";
  autocomplete = "";
  rows = 0;
  checked = false;
  disabled = false;
  hidden = false;
  readonly style: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  private readonly listeners = new Map<string, Listener[]>();

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
  }

  get innerHTML(): string {
    throw new Error("panel must not read innerHTML");
  }

  set innerHTML(_value: string) {
    throw new Error("panel must build DOM nodes, not assign innerHTML");
  }

  setAttribute(name: string, value: string): void {    this.attributes.set(name, value);
    if (["value", "type", "name", "placeholder", "autocomplete", "rows", "role"].includes(name)) {
      (this as unknown as Record<string, unknown>)[name] = value;
    }
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  addEventListener(type: string, listener: Listener): void {
    const existing = this.listeners.get(type) ?? [];
    existing.push(listener);
    this.listeners.set(type, existing);
  }

  async dispatchEvent(event: { type: string }): Promise<void> {
    for (const listener of this.listeners.get(event.type) ?? []) {
      await listener(event);
    }
  }

  async click(): Promise<void> {
    if (this.disabled) return;
    await this.dispatchEvent({ type: "click" });
  }

  select(): void {
    // No-op; the async clipboard path is injected in tests.
  }

  querySelector<T extends StubElement = StubElement>(selector: string): T | null {
    return this.querySelectorAll<T>(selector)[0] ?? null;
  }

  querySelectorAll<T extends StubElement = StubElement>(selector: string): T[] {
    const matches: T[] = [];
    const visit = (node: StubNode): void => {
      for (const child of node.children) {
        if (child instanceof StubElement && matchesSelector(child, selector)) {
          matches.push(child as T);
        }
        visit(child);
      }
    };
    visit(this);
    return matches;
  }
}

function matchesSelector(element: StubElement, selector: string): boolean {
  if (selector.startsWith("#")) return element.id === selector.slice(1);
  if (selector.startsWith(".")) return element.className.split(/\s+/).includes(selector.slice(1));
  return element.tagName === selector.toUpperCase();
}

export class StubDocument {
  readonly body = new StubElement("body");

  createElement(tagName: string): StubElement {
    return new StubElement(tagName);
  }

  getElementById(id: string): StubElement | null {
    return this.body.querySelector(`#${id}`) ?? null;
  }
}

export interface StubDom {
  document: StubDocument;
  root: StubElement;
}

export function createStubDom(): StubDom {
  const document = new StubDocument();
  const root = document.createElement("div");
  root.id = "app";
  document.body.appendChild(root);
  return { document, root };
}
