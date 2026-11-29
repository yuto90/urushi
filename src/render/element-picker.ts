export const pickerCss = `
[data-urushi-pickable], [data-urushi-group-enabled] { cursor: pointer; }
[data-urushi-group-enabled]:hover:not(:has([data-urushi-pickable]:hover)), [data-urushi-group-selected] {
  outline: 4px dashed var(--urushi-color-cool); outline-offset: 3px;
}
[data-urushi-pickable]:hover, [data-urushi-pickable]:focus-visible {
  outline: 3px dashed var(--urushi-color-cool); outline-offset: 5px;
}
[data-urushi-pickable][aria-pressed="true"] {
  outline: 5px solid var(--urushi-color-cool); outline-offset: 5px;
  box-shadow: 0 0 0 5px var(--urushi-color-cool-soft);
}
`;

// Serialized only into the sandboxed editor frame. Each port belongs to one displayed page/version.
export function installElementPicker() {
  const fields = new Map<Element, { path: string; original: (string | null)[] }>();
  const attributes = ['data-urushi-pickable', 'tabindex', 'role', 'aria-pressed'];
  const groups = new Map<Element, string>();
  let page: Element | null = null;
  let port: MessagePort | undefined;
  window.addEventListener('message', (event) => {
    if (window === parent || event.source !== parent || event.data?.type !== 'urushi:picker' || !event.ports[0]) return;
    if (!Number.isSafeInteger(event.data.index) || !Array.isArray(event.data.paths)) return;
    port?.close();
    port = event.ports[0];
    for (const [node, field] of fields) {
      attributes.forEach((name, index) => {
        const value = field.original[index];
        if (value === null) node.removeAttribute(name);
        else node.setAttribute(name, value);
      });
    }
    fields.clear();
    for (const node of groups.keys()) {
      node.removeAttribute('data-urushi-group-enabled');
      node.removeAttribute('data-urushi-group-selected');
    }
    groups.clear();
    page = document.querySelector('.urushi-deck > .slide.active');
    if (!page || page.getAttribute('data-slide') !== String(event.data.index + 1)) return;
    const allowed = new Set<string>(event.data.paths);
    const allowedGroups = new Set<string>(event.data.groups ?? []);
    for (const node of Array.from(page.querySelectorAll('[data-urushi-group]'))) {
      const path = node.getAttribute('data-urushi-group')!;
      if (!allowedGroups.has(path) || node.closest('.slide') !== page ||
          Boolean(node.closest('.custom-frame')) !== path.startsWith('html.card[')) continue;
      groups.set(node, path);
      node.setAttribute('data-urushi-group-enabled', '');
      if (path === event.data.selected) node.setAttribute('data-urushi-group-selected', '');
    }
    const markers = '[data-check-path], [data-pick-path], [data-urushi-custom-text]';
    for (const node of Array.from(page.querySelectorAll(markers))) {
      const inCustom = !!node.closest('.custom-frame');
      const path = inCustom ? node.getAttribute('data-urushi-custom-text') :
        node.getAttribute('data-pick-path') ?? node.getAttribute('data-check-path');
      if (!path || !allowed.has(path) || node.closest('.slide') !== page) continue;
      if (inCustom && (!node.getClientRects().length || getComputedStyle(node).visibility !== 'visible')) continue;
      // Keep the semantic wrapper around text such as a slide heading or list item.
      const control = !inCustom && node.hasAttribute('data-check-path') && node.firstElementChild instanceof HTMLElement
        ? node.firstElementChild : node;
      fields.set(control, { path, original: attributes.map(name => control.getAttribute(name)) });
      control.setAttribute('data-urushi-pickable', '');
      control.setAttribute('tabindex', node.hasAttribute('data-pick-value') && !inCustom ? '-1' : '0');
      control.setAttribute('role', 'button');
      control.setAttribute('aria-pressed', String(path === event.data.selected));
    }
  });

  function pick(event: MouseEvent | KeyboardEvent) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event instanceof MouseEvent && window.getSelection()?.isCollapsed === false) return;
    if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ') return;
    if (!(event.target instanceof Element) || !page?.classList.contains('active') || event.target.closest('.slide') !== page) return;
    const node = event.target.closest('[data-urushi-pickable]');
    const path = node && fields.get(node)?.path;
    const group = event.target.closest('[data-urushi-group-enabled]');
    const groupPath = group && groups.get(group);
    if (path && node) {
      const value = node.closest('.custom-frame') ? null : node.getAttribute('data-pick-value');
      port?.postMessage({ path, text: value ?? node.textContent?.trim(), groupPath });
    } else {
      if (!groupPath || event instanceof KeyboardEvent ||
          event.target.closest('a, button, input, select, textarea, summary, [contenteditable], [tabindex], [role="button"], [role="link"]')) return;
      port?.postMessage({ path: groupPath, group: true });
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  document.addEventListener('click', pick, true);
  document.addEventListener('keydown', pick, true);
}
