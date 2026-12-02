// DOM patch helpers: keyed redraws and skip-if-unchanged innerHTML. Moved out of main.ts (TASK-042), no init.
// Redraws by key: only new, changed or removed children touch the DOM, the rest keep their images, input text and scroll.
// Children listen through delegation on the container. `nodeSrc` keeps the html a child was built from: its live
// outerHTML differs (onerror rewrites src).
const nodeSrc = new WeakMap<Element, string>();
export function reconcile(container: HTMLElement, html: string, keyOf: (el: HTMLElement) => string | undefined) {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const next = Array.from(tpl.content.children) as HTMLElement[];
  const cur = Array.from(container.children) as HTMLElement[];
  const keyed = (l: HTMLElement[]) => l.length > 0 && l.every((n) => keyOf(n));
  if (!keyed(next) || !keyed(cur)) {
    // empty states and the like: plain redraw
    container.replaceChildren(...Array.from(tpl.content.childNodes));
    for (const n of Array.from(container.children)) nodeSrc.set(n, n.outerHTML);
    return;
  }
  const old = new Map(cur.map((n) => [keyOf(n)!, n]));
  const keep = new Set<Element>();
  let cursor: Element | null = container.firstElementChild;
  for (const n of next) {
    const src = n.outerHTML;
    const ex = old.get(keyOf(n)!);
    const el = ex && nodeSrc.get(ex) === src ? ex : n;
    nodeSrc.set(el, src);
    keep.add(el);
    if (el === cursor) cursor = cursor.nextElementSibling;
    else {
      const nextCur = cursor && cursor === ex ? cursor.nextElementSibling : cursor;
      container.insertBefore(el, cursor);
      cursor = nextCur;
    }
  }
  for (const n of cur) if (!keep.has(n)) n.remove();
}

/** Same as `reconcile`, from html already split per child: an unchanged child is neither parsed nor serialized again. */
export function reconcileItems(container: HTMLElement, items: { key: string; html: string }[], keyOf: (el: HTMLElement) => string | undefined) {
  const old = new Map<string, Element>();
  for (const n of Array.from(container.children) as HTMLElement[]) {
    const k = keyOf(n);
    if (k) old.set(k, n);
    else n.remove(); // an empty state drawn before
  }
  const keep = new Set<Element>();
  let cursor: Element | null = container.firstElementChild;
  for (const { key, html } of items) {
    let el = old.get(key);
    if (!el || nodeSrc.get(el) !== html) {
      const tpl = document.createElement("template");
      tpl.innerHTML = html;
      el = tpl.content.firstElementChild!;
      nodeSrc.set(el, html);
    }
    keep.add(el);
    if (el === cursor) cursor = cursor.nextElementSibling;
    else {
      const ex = old.get(key);
      const nextCur = cursor && cursor === ex ? cursor.nextElementSibling : cursor;
      container.insertBefore(el, cursor);
      cursor = nextCur;
    }
  }
  for (const n of old.values()) if (!keep.has(n)) n.remove();
}

// For small lists whose rows get listeners after each draw: an identical draw is skipped (the DOM and its listeners stay).
const lastHtml = new WeakMap<Element, string>();
export function setHtmlIfChanged(el: Element, html: string): boolean {
  if (lastHtml.get(el) === html) return false;
  lastHtml.set(el, html);
  el.innerHTML = html;
  return true;
}
