// Minimal offline DOM used only by browser.test.mjs (never shipped by export.mjs).
// It implements the subset of the DOM the app and wallet modules use and has no
// HTML parser, so any attempt to render markup from data would appear as text.

class Text {
  constructor(data) { this.data = String(data); this.parentNode = null; this.children = []; }
  get textContent() { return this.data; }
  set textContent(value) { this.data = String(value); }
}

export class Element extends EventTarget {
  #value;
  constructor(tag, doc) {
    super();
    this.tagName = tag.toLowerCase();
    this.ownerDocument = doc;
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.dataset = {};
    this.style = {};
    this.hidden = false;
    this.disabled = false;
    this.className = '';
  }
  append(...nodes) {
    for (let node of nodes) {
      if (typeof node === 'string' || typeof node === 'number' || typeof node === 'bigint') node = new Text(node);
      if (!(node instanceof Element) && !(node instanceof Text)) throw new TypeError('append expects nodes or strings, got ' + Object.prototype.toString.call(node) + ' ' + String(node).slice(0, 40));
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      this.children.push(node);
    }
  }
  prepend(...nodes) { const old = this.children; this.children = []; this.append(...nodes); this.children.push(...old); }
  removeChild(node) {
    const i = this.children.indexOf(node);
    if (i >= 0) this.children.splice(i, 1);
    node.parentNode = null;
  }
  replaceChildren(...nodes) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this.#value = undefined;
    this.append(...nodes);
  }
  remove() { this.parentNode?.removeChild(this); }
  get textContent() { return this.children.map(c => c.textContent).join(''); }
  set textContent(value) { this.replaceChildren(String(value)); }
  get innerHTML() { throw new Error('innerHTML is not supported by the fixture'); }
  set innerHTML(_) { throw new Error('innerHTML must not be used'); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); if (name === 'id') this.id = String(value); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  removeAttribute(name) { this.attributes.delete(name); }
  focus() { this.ownerDocument.activeElement = this; }
  scrollIntoView() {}
  click() { if (!this.disabled) this.dispatchEvent(new Event('click')); }
  get value() {
    if (this.#value !== undefined) return this.#value;
    if (this.tagName === 'select') return this.children[0]?.value ?? '';
    return '';
  }
  set value(value) { this.#value = value; }
  /** Visible text: skips hidden subtrees. */
  get visibleText() {
    if (this.hidden) return '';
    return this.children.map(c => (c instanceof Element ? c.visibleText : c.textContent)).join(' ');
  }
}

export function createDocument({ ethereum } = {}) {
  const defaultView = Object.assign(new EventTarget(), { Event, ethereum });
  const doc = {
    defaultView,
    activeElement: null,
    createElement: tag => new Element(tag, doc),
    createTextNode: data => new Text(data),
    getElementById: id => find(doc.body, n => n.id === id) ?? null,
  };
  doc.body = new Element('body', doc);
  const app = doc.createElement('main');
  app.id = 'app';
  doc.body.append(app);
  return doc;
}

export function find(root, predicate) {
  if (!(root instanceof Element)) return undefined;
  if (predicate(root)) return root;
  for (const child of root.children) {
    const found = find(child, predicate);
    if (found) return found;
  }
  return undefined;
}

export function findAll(root, predicate, out = []) {
  if (!(root instanceof Element)) return out;
  if (predicate(root)) out.push(root);
  for (const child of root.children) findAll(child, predicate, out);
  return out;
}
