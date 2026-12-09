/**
 * The least of a DOM that the page modules in `public/js` need to run in a test: elements with
 * children, text, attributes and flags, and a document that serves the data blocks of a page and
 * one node per `data-slot`. Selectors: `tag`, `.class`, `[data-slot="x"]` and `[data-match="x"]`,
 * joined by spaces for descendants.
 */

/** The height of one child in the fake layout (`offsetTop`). */
export const FAKE_ROW_PX = 44;

/** Where a scrolling node stands before the page scrolls it: a reset to 0 then shows in a test. */
export const FAKE_SCROLL_START_PX = 120;

/**
 * A `ResizeObserver` that a test fires by hand: `resize()` runs the callback as the browser does
 * when an observed node changes size, and not after `disconnect()`.
 */
export class FakeResizeObserver {
  /** Every observer the page made, so a test can read them. */
  static instances: FakeResizeObserver[] = [];
  observed: FakeNode[] = [];
  /** The `box` the page asked to observe. */
  boxes: (string | undefined)[] = [];
  disconnected = false;
  constructor(private readonly callback: () => void) {
    FakeResizeObserver.instances.push(this);
  }
  observe(node: FakeNode, options?: { box?: string }): void {
    this.observed.push(node);
    this.boxes.push(options?.box);
  }
  disconnect(): void {
    this.disconnected = true;
    this.observed = [];
  }
  resize(): void {
    if (this.observed.length > 0) this.callback();
  }
}

export class FakeNode {
  children: FakeNode[] = [];
  parent: FakeNode | null = null;
  attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  private storedHidden: boolean | undefined;
  private storedValue: string | undefined;
  private storedChecked: boolean | undefined;
  private readonly listeners = new Map<string, ((event: object) => unknown)[]>();
  /** The custom properties set on `style`, by name. */
  readonly styleProperties: Record<string, string> = {};
  readonly style = {
    setProperty: (name: string, value: string) => {
      this.styleProperties[name] = value;
    },
  };
  /** The controls of a form by name, as `form.elements`. */
  elements: Record<string, FakeNode> = {};
  private own = "";
  constructor(readonly tag: string) {}

  get textContent(): string {
    return this.own + this.children.map((child) => child.textContent).join("");
  }
  set textContent(text: string) {
    this.own = text;
    this.children = [];
  }
  /** The text of the node and its descendants. */
  text(): string {
    return this.textContent;
  }
  get hidden(): boolean {
    return this.storedHidden ?? "hidden" in this.attrs;
  }
  set hidden(value: boolean) {
    this.storedHidden = value;
  }
  /** The value of a control: what was set, else its `value` attribute. */
  get value(): string {
    return this.storedValue ?? this.attrs.value ?? "";
  }
  set value(value: string) {
    this.storedValue = String(value);
  }
  get checked(): boolean {
    return this.storedChecked ?? "checked" in this.attrs;
  }
  set checked(value: boolean) {
    this.storedChecked = value;
  }
  /** `open` of a details element. */
  get open(): boolean {
    return "open" in this.attrs;
  }
  get options(): FakeNode[] {
    return this.children;
  }
  /** The value a control starts with, as the browser keeps it apart from what is typed. */
  get defaultValue(): string {
    return this.attrs.value ?? "";
  }
  /** True for this node and every node below it. */
  contains(node: FakeNode | null): boolean {
    return node !== null && (node === this || this.children.some((child) => child.contains(node)));
  }
  /** Takes the node out of its parent, as `Element.remove`. */
  remove(): void {
    const siblings = this.parent?.children;
    if (siblings) siblings.splice(siblings.indexOf(this), 1);
    this.parent = null;
  }
  replaceWith(node: FakeNode): void {
    const siblings = this.parent?.children;
    if (!siblings) return;
    node.parent?.children.splice(node.parent.children.indexOf(node), 1);
    siblings.splice(siblings.indexOf(this), 1, node);
    node.parent = this.parent;
    this.parent = null;
  }
  get disabled(): boolean {
    return "disabled" in this.attrs;
  }
  set disabled(value: boolean) {
    if (value) this.attrs.disabled = "";
    else delete this.attrs.disabled;
  }
  get classList() {
    const set = (names: string[]) => {
      this.attrs.class = names.join(" ");
    };
    return {
      contains: (name: string) => this.classes().includes(name),
      add: (name: string) => set([...this.classes().filter((c) => c !== name), name]),
      remove: (name: string) => set(this.classes().filter((c) => c !== name)),
    };
  }
  classes(): string[] {
    return (this.attrs.class ?? "").split(" ").filter(Boolean);
  }
  append(...nodes: (FakeNode | undefined)[]): void {
    for (const node of nodes) {
      if (node === undefined) continue;
      node.parent = this;
      this.children.push(node);
    }
  }
  /** True while the node hangs below a `body`, as in a page. */
  get isConnected(): boolean {
    return this.tag === "body" || (this.parent?.isConnected ?? false);
  }
  replaceChildren(...nodes: (FakeNode | undefined)[]): void {
    this.own = "";
    for (const child of this.children) child.parent = null;
    this.children = [];
    this.append(...nodes);
  }
  /**
   * How a failed assertion prints the node. A test that stubs `HTMLElement` with this class makes
   * chai treat the node as a DOM element, and chai then reads `tagName` and `getAttributeNames`,
   * which this fake does not have: a red run would show a TypeError, not the assertion. Page code
   * reads `tagName` too, so adding it here would change what the page tests run.
   */
  [Symbol.for("chai/inspect")](): string {
    const attributes = Object.entries(this.attrs).map(([name, value]) => ` ${name}="${value}"`);
    return `<${this.tag}${attributes.join("")}>`;
  }
  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null;
  }
  /** The caret of a control. A number field has none: it reads null and refuses a new caret. */
  get selectionStart(): number | null {
    return this.attrs.type === "number" ? null : this.caret;
  }
  set selectionStart(position: number | null) {
    if (this.attrs.type === "number") {
      throw new Error("InvalidStateError: a number field has no selection");
    }
    this.caret = position;
    this.caretEnd = null;
  }
  private caret: number | null = null;
  private caretEnd: number | null = null;
  /** The end of the selected text; it equals the caret when nothing is selected. */
  get selectionEnd(): number | null {
    return this.attrs.type === "number" ? null : (this.caretEnd ?? this.caret);
  }
  setSelectionRange(start: number, end: number): void {
    if (this.attrs.type === "number") {
      throw new Error("InvalidStateError: a number field has no selection");
    }
    this.caret = start;
    this.caretEnd = end;
  }
  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
    const data = /^data-(.+)$/.exec(name)?.[1];
    if (data) this.dataset[data.replace(/-(\w)/g, (_, c: string) => c.toUpperCase())] = value;
  }
  /** The message of a control that is wrong, as `setCustomValidity` sets it; "" means valid. */
  validationMessage = "";
  setCustomValidity(message: string): void {
    this.validationMessage = message;
  }
  removeAttribute(name: string): void {
    delete this.attrs[name];
  }
  addEventListener(type: string, listener: (event: object) => unknown): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  /**
   * Types into a control as a person does: a new value fires `input`, as the browser does for
   * each change; typing the value the control already shows fires nothing.
   */
  type(value: string): void {
    if (this.value === value) return;
    this.value = value;
    void this.fire("input");
  }
  /** Runs the listeners of an event, as the browser would, and waits for async ones. */
  async fire(type: string, event: object = {}): Promise<void> {
    const target = { target: this, preventDefault: () => {}, ...event };
    for (const listener of this.listeners.get(type) ?? []) await listener(target);
  }
  /** Every node below this one that the predicate accepts. */
  find(predicate: (node: FakeNode) => boolean): FakeNode[] {
    return this.children.flatMap((child) => [
      ...(predicate(child) ? [child] : []),
      ...child.find(predicate),
    ]);
  }
  /** The nearest ancestor, or this node, that a compound selector accepts. */
  closest(selector: string): FakeNode | null {
    if (this.is(selector)) return this;
    return this.parent?.closest(selector) ?? null;
  }
  /** `showModal` and `close` of a dialog: it is open while it has the `open` attribute. */
  showModal(): void {
    this.attrs.open = "";
  }
  close(): void {
    delete this.attrs.open;
  }
  /** The node that has the focus in the page after `focus()`, so a test can read it. */
  static focused: FakeNode | null = null;
  focus(): void {
    FakeNode.focused = this;
  }
  /** The nodes `scrollIntoView` was called on, in order, so a test can read them. */
  static scrolledNodes: FakeNode[] = [];
  /** The node that `scrollIntoView` was last called on. */
  static get scrolledIntoView(): FakeNode | null {
    return FakeNode.scrolledNodes.at(-1) ?? null;
  }
  static set scrolledIntoView(node: FakeNode | null) {
    FakeNode.scrolledNodes = node ? [node] : [];
  }
  scrollIntoView(): void {
    FakeNode.scrolledNodes.push(this);
  }
  /** How far a scrolling node is scrolled. */
  scrollTop = FAKE_SCROLL_START_PX;
  /** A layout of one character per pixel: a node is as tall as its text, so a longer text grows it. */
  get offsetHeight(): number {
    return this.textContent.length;
  }
  /** The place of the node in its parent: every child is {@link FAKE_ROW_PX} tall, one below the other. */
  get offsetTop(): number {
    return (this.parent?.children.indexOf(this) ?? 0) * FAKE_ROW_PX;
  }

  /** One compound selector: `tag`, `.class` and `[name="value"]` parts, in any mix: `input[name="x"]`. */
  private is(part: string): boolean {
    const [, tag = "", rest = ""] = /^([a-z0-9]*)(.*)$/.exec(part) ?? [];
    if (tag && this.tag !== tag) return false;
    for (const [, className] of rest.matchAll(/\.([\w-]+)/g)) {
      if (!this.classes().includes(className as string)) return false;
    }
    for (const [, name, value] of rest.matchAll(/\[([\w-]+)="([^"]*)"\]/g)) {
      if (this.attrs[name as string] !== value) return false;
    }
    return true;
  }

  querySelectorAll(selector: string): FakeNode[] {
    const parts = selector.trim().split(/\s+/);
    const found: FakeNode[] = [];
    const walk = (node: FakeNode, ancestors: FakeNode[]) => {
      for (const child of node.children) {
        let part = parts.length - 2;
        for (const ancestor of ancestors.toReversed()) {
          if (part >= 0 && ancestor.is(parts[part] as string)) part -= 1;
        }
        if (child.is(parts.at(-1) as string) && part < 0) found.push(child);
        walk(child, [...ancestors, child]);
      }
    };
    walk(this, []);
    return found;
  }
  querySelector(selector: string): FakeNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

interface PageData {
  /** The page text block: `{ locale, ui }`. */
  ui: unknown;
  /** JSON data blocks of the page by element id. */
  data?: Record<string, unknown>;
  /** Children a slot has before the page code runs, e.g. the first option of a select. */
  slotChildren?: Record<string, FakeNode[]>;
}

export class FakeDocument {
  readonly documentElement = { lang: "de" };
  get activeElement(): FakeNode | null {
    return FakeNode.focused;
  }
  readonly body = new FakeNode("body");
  private readonly slots = new Map<string, FakeNode>();

  constructor(private readonly page: PageData) {}

  /** The node of `data-slot="name"`, made on first use. */
  slot(name: string): FakeNode {
    let node = this.slots.get(name);
    if (!node) {
      node = new FakeNode("div");
      node.attrs["data-slot"] = name;
      node.hidden = true;
      node.append(...(this.page.slotChildren?.[name] ?? []));
      this.slots.set(name, node);
    }
    return node;
  }

  getElementById = (id: string): { textContent: string } | null => {
    if (id === "turnierwand-ui") return { textContent: JSON.stringify(this.page.ui) };
    const data = this.page.data?.[id];
    return data === undefined ? null : { textContent: JSON.stringify(data) };
  };
  querySelector = (selector: string): FakeNode | null => {
    const slot = /^\[data-slot="(.+)"\]$/.exec(selector);
    return slot ? this.slot(slot[1] as string) : this.body.querySelector(selector);
  };
  querySelectorAll = (selector: string): FakeNode[] => this.body.querySelectorAll(selector);
  createElement = (tag: string): FakeNode => new FakeNode(tag);
  createElementNS = (_namespace: string, tag: string): FakeNode => new FakeNode(tag);
  createTextNode = (text: string): FakeNode => {
    const node = new FakeNode("#text");
    node.textContent = text;
    return node;
  };
  private readonly listeners = new Map<string, ((event: any) => unknown)[]>();
  addEventListener(type: string, listener: (event: any) => unknown): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  /** How many listeners the page holds on the document for this event. */
  listenerCount(type: string): number {
    return (this.listeners.get(type) ?? []).length;
  }
  removeEventListener(type: string, listener: (event: any) => unknown): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((candidate) => candidate !== listener),
    );
  }
  /** Runs the listeners of an event that the page dispatched itself, such as a `CustomEvent`. */
  dispatchEvent(event: { type: string }): boolean {
    for (const listener of this.listeners.get(event.type) ?? []) void listener(event);
    return true;
  }
  /** An event of the browser: a click, key press or focus change on `target`. */
  async fire(type: string, target: FakeNode | null, event: object = {}): Promise<void> {
    const full = {
      type,
      target,
      key: "",
      timeStamp: 0,
      defaultPrevented: false,
      isComposing: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...event,
    };
    for (const listener of this.listeners.get(type) ?? []) await listener(full);
  }
}
