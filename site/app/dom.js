// Small DOM helpers. All submitted text is inserted with textContent / text nodes;
// this module never parses HTML.

/** Create an element. props: text, class, on<event>, aria-/data-/role attributes, or properties. */
export function h(doc, tag, props = {}, ...children) {
  const node = doc.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') node.textContent = String(value);
    else if (key === 'class') node.className = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (key === 'role' || key.startsWith('aria-') || key.startsWith('data-')) node.setAttribute(key, String(value));
    else node[key] = value;
  }
  append(node, children);
  return node;
}

export function append(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    node.append(typeof child === 'string' ? child : child);
  }
  return node;
}

const CONTROL = new RegExp('[\\u0000-\\u0020\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]');

/** Return a normalized http(s) URL string, or null when the value must not be clickable. */
export function safeHref(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048 || CONTROL.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password || !url.hostname) return null;
  return url.href;
}

/** Render submitted text isolated from surrounding bidi context. */
export function userText(doc, value, props = {}) {
  return h(doc, 'bdi', { class: 'user-text', ...props, text: String(value ?? '') });
}

/** External link restricted to http(s); anything else is shown as inert text. */
export function externalLink(doc, label, value) {
  const href = safeHref(value);
  if (!href) {
    return h(doc, 'span', { class: 'inert-url' },
      userText(doc, value), h(doc, 'small', { text: ' (not an http(s) link; shown as text)' }));
  }
  return h(doc, 'a', {
    href, target: '_blank', rel: 'noopener noreferrer nofollow ugc', referrerPolicy: 'no-referrer',
    'aria-label': `${label}: ${href} (opens a new tab, external site)`,
  }, userText(doc, value));
}
