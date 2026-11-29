export const pickerCss = `
[data-urushi-pickable], [data-urushi-group-enabled] { cursor: pointer; }
[data-urushi-group-enabled]:hover:not(:has([data-urushi-pickable]:hover, [data-urushi-group-enabled]:hover)), [data-urushi-group-selected] {
  outline: 4px dashed var(--urushi-color-cool); outline-offset: 3px;
}
[data-urushi-slide-selected] { outline: 5px solid var(--urushi-color-cool); outline-offset: -5px; }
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
  const groups = new Map<Element, string[]>();
  const controlRoles = new Set(('button checkbox combobox link listbox menuitem menuitemcheckbox menuitemradio option radio ' +
    'scrollbar searchbox slider spinbutton switch tab textbox treeitem').split(' '));
  let page: Element | null = null;
  let port: MessagePort | undefined;

  function groupPaths(node: Element) {
    const paths: string[] = [];
    for (let current: Element | null = node; current && current !== page; current = current.parentElement) {
      const local = groups.get(current);
      if (local) paths.push(...local);
    }
    return paths;
  }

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
    page?.removeAttribute('data-urushi-slide-selected');
    page = event.data.enabled ? document.querySelector('.urushi-deck > .slide.active') : null;
    if (!page || page.getAttribute('data-slide') !== String(event.data.index + 1)) {
      page = null;
      return;
    }
    const allowed = new Set<string>(event.data.paths);
    const allowedGroups = new Set<string>(event.data.groups ?? []);
    const selected = event.data.selected;
    let selectedNode: Element | undefined;
    if (selected === 'slide') page.setAttribute('data-urushi-slide-selected', '');
    for (const node of Array.from(page.querySelectorAll('[data-urushi-group], [data-urushi-layer]'))) {
      const inCustom = Boolean(node.closest('.custom-frame'));
      // A card's editable fields and its authored HTML layer may share a DOM node.
      const paths = ['data-urushi-group', 'data-urushi-layer'].map(name => node.getAttribute(name))
        .filter((path): path is string => !!path && allowedGroups.has(path) && inCustom === path.startsWith('html.'));
      if (!paths.length) continue;
      groups.set(node, paths);
      node.setAttribute('data-urushi-group-enabled', '');
      if (paths.includes(selected)) {
        selectedNode = node;
        node.setAttribute('data-urushi-group-selected', '');
      }
    }
    const markers = '[data-check-path], [data-pick-path], [data-urushi-custom-text]';
    for (const node of Array.from(page.querySelectorAll(markers))) {
      const inCustom = !!node.closest('.custom-frame');
      const path = inCustom ? node.getAttribute('data-urushi-custom-text') :
        node.getAttribute('data-pick-path') ?? node.getAttribute('data-check-path');
      if (!path || !allowed.has(path)) continue;
      if (inCustom && (!node.getClientRects().length || getComputedStyle(node).visibility !== 'visible')) continue;
      // Keep the semantic wrapper around text such as a slide heading or list item.
      const control = !inCustom && node.hasAttribute('data-check-path') && node.firstElementChild instanceof HTMLElement
        ? node.firstElementChild : node;
      fields.set(control, { path, original: attributes.map(name => control.getAttribute(name)) });
      control.setAttribute('data-urushi-pickable', '');
      control.setAttribute('tabindex', node.hasAttribute('data-pick-value') && !inCustom ? '-1' : '0');
      control.setAttribute('role', 'button');
      control.setAttribute('aria-pressed', String(path === selected));
      if (path === selected) selectedNode = control;
    }
    if (selectedNode) {
      const paths = groupPaths(selectedNode);
      port.postMessage({ kind: 'ancestors', paths: paths.slice(paths.indexOf(selected) + 1) });
    }
  });

  function pick(event: MouseEvent | KeyboardEvent) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event instanceof MouseEvent && window.getSelection()?.isCollapsed === false) return;
    if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ') return;
    const target = event.target;
    if (!(target instanceof Element) || !page?.classList.contains('active') || !page.contains(target)) return;
    const nativeControls = 'a, button, input, select, textarea, label, summary, [contenteditable], audio[controls], video[controls], [tabindex]';
    if (event.composedPath().some(node => node instanceof Element && !fields.has(node) &&
      (node.matches(nativeControls) || controlRoles.has(node.getAttribute('role')?.toLowerCase() ?? '')))) return;

    const node = target.closest('[data-urushi-pickable]');
    const path = node && fields.get(node)?.path;
    if (path && node) {
      const value = node.closest('.custom-frame') ? null : node.getAttribute('data-pick-value');
      port?.postMessage({ path, text: value ?? node.textContent?.trim() });
    } else {
      if (event instanceof KeyboardEvent) return;
      const [group] = groupPaths(target);
      port?.postMessage(group ? { path: group, group: true } : { kind: 'slide' });
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  document.addEventListener('click', pick, true);
  document.addEventListener('keydown', pick, true);
}
