export const pickerCss = `
[data-urushi-pickable] { cursor: pointer; }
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
  const fields = new Map<HTMLElement, string>();
  let page: Element | null = null;
  let port: MessagePort | undefined;
  window.addEventListener('message', (event) => {
    if (window === parent || event.source !== parent || event.data?.type !== 'urushi:picker' || !event.ports[0]) return;
    if (!Number.isSafeInteger(event.data.index) || !Array.isArray(event.data.paths)) return;
    port?.close();
    port = event.ports[0];
    for (const node of fields.keys()) {
      for (const name of ['data-urushi-pickable', 'tabindex', 'role', 'aria-pressed']) node.removeAttribute(name);
    }
    fields.clear();
    page = document.querySelector('.urushi-deck > .slide.active');
    if (!page || page.getAttribute('data-slide') !== String(event.data.index + 1)) return;
    const allowed = new Set<string>(event.data.paths);
    for (const node of Array.from(page.querySelectorAll<HTMLElement>('[data-check-path]'))) {
      const path = node.dataset.checkPath!;
      if (node.closest('.custom-frame') || node.closest('.slide') !== page || !allowed.delete(path)) continue;
      fields.set(node, path);
      node.dataset.urushiPickable = '';
      node.tabIndex = 0;
      node.setAttribute('role', 'button');
      node.setAttribute('aria-pressed', String(path === event.data.selected));
    }
  });

  function pick(event: MouseEvent | KeyboardEvent) {
    if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ') return;
    const node = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-urushi-pickable]') : null;
    const path = node && fields.get(node);
    if (!node || !path || !page?.classList.contains('active') || node.closest('.slide') !== page) return;
    event.preventDefault();
    event.stopImmediatePropagation(); // Picking a field on the right must not also advance the deck.
    port?.postMessage({ path, text: node.textContent?.trim() });
  }
  document.addEventListener('click', pick, true);
  document.addEventListener('keydown', pick, true);
}
