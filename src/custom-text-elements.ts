import { defaultTreeAdapter as tree, html, parseFragment, serialize, type DefaultTreeAdapterTypes as Nodes } from 'parse5';
import type { SlideElement } from './slide-elements.js';

const marker = 'data-urushi-custom-text';
const groupMarker = 'data-urushi-group';
const textContainers = new Set(('address article aside b bdi bdo blockquote caption cite code dd del details dfn div dl dt em ' +
  'figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup i ins kbd li main mark ol p pre q rp rt ruby s samp section ' +
  'small span strong sub sup table tbody td tfoot th thead time tr u ul var').split(' '));
const svgContainers = new Set(['svg', 'g', 'text', 'tspan', 'textPath', 'foreignObject']);
const svgText = new Set(['text', 'tspan', 'textPath']);

function textContainer(node: Nodes.Element) {
  const allowed = node.namespaceURI === html.NS.SVG ? svgContainers : textContainers;
  if (!allowed.has(node.tagName)) return false;
  const attrs = new Map(node.attrs.map(({ name, value }) => [name, value]));
  if (attrs.has('hidden') || attrs.has('inert') || attrs.has('tabindex') || attrs.has('contenteditable') ||
      attrs.get('aria-hidden')?.trim().toLowerCase() === 'true' || node.tagName === 'details' && !attrs.has('open')) return false;
  if (/^(?:button|checkbox|combobox|link|listbox|menuitem\w*|option|radio|scrollbar|searchbox|slider|spinbutton|switch|tab|textbox|treeitem)$/i.test(attrs.get('role') ?? '')) return false;
  return !/(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|content-visibility\s*:\s*hidden)\s*(?:!\s*important\s*)?(?:;|$)/i.test(attrs.get('style') ?? '');
}

interface TextRun {
  node: Nodes.TextNode;
  parent: Nodes.ParentNode;
  start: number;
  end: number;
  field: SlideElement;
}

function attribute(node: Nodes.Element, name: string) {
  return node.attrs.find(attr => attr.name === name)?.value;
}

interface Metric {
  key: string;
  kind: 'count' | 'bar';
  node: Nodes.Element;
  value: number;
}

interface Card {
  node: Nodes.Element;
  members: TextRun[];
  metrics: Metric[];
  count: number;
  bar: number;
}

function validMetric(kind: Metric['kind'], value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) &&
    (kind === 'count' ? Math.abs(value) <= Number.MAX_SAFE_INTEGER : value >= 0 && value <= 100);
}

function collectMetric(card: Card, node: Nodes.Element, classes: string[]) {
  const count = classes.includes('u-count');
  const bar = classes.includes('u-bar');
  if (count === bar) return;
  const kind = count ? 'count' : 'bar';
  // The player gives an inline CSS width variable precedence over this attribute.
  if (bar && /--bar-value\s*:/.test(attribute(node, 'style') ?? '')) return;
  const raw = attribute(node, 'data-value')?.trim();
  if (!raw || !node.sourceCodeLocation?.attrs?.['data-value']) return;
  const value = Number(raw);
  if (validMetric(kind, value)) card.metrics.push({ key: `${kind}[${card[kind]++}]`, kind, node, value });
}

function inspect(source: string, editor = false) {
  const context = tree.createElement('div', html.NS.HTML, []);
  const fragment = parseFragment(context, source, { sourceCodeLocationInfo: true });
  const runs: TextRun[] = [];
  const cards: Card[] = [];
  function visit(parent: Nodes.ParentNode, allowed: boolean, card?: Card) {
    for (const node of parent.childNodes) {
      if (tree.isElementNode(node)) {
        // Only markers generated for this render may participate in the editor picker.
        if (editor) node.attrs = node.attrs.filter(attr => attr.name !== marker && attr.name !== groupMarker);
        const descend = allowed && textContainer(node);
        const classes = attribute(node, 'class')?.split(/\s+/) ?? [];
        let owner = card;
        if (descend && node.sourceCodeLocation?.startTag && node.namespaceURI === html.NS.HTML &&
            (node.tagName === 'article' || classes.includes('u-card') || classes.includes('card'))) {
          owner = { node, members: [], metrics: [], count: 0, bar: 0 };
          cards.push(owner);
        }
        if (descend && owner) collectMetric(owner, node, classes);
        const editableText = descend && !classes.includes('u-count');
        if (editableText || editor) visit(node, editableText, owner);
        if (editor && 'content' in node) visit(node.content, false);
        continue;
      }
      if (!allowed || !tree.isTextNode(node) || !node.value.trim()) continue;
      if (tree.isElementNode(parent) && parent.namespaceURI === html.NS.SVG && !svgText.has(parent.tagName)) continue;
      const location = node.sourceCodeLocation;
      if (!location) continue;
      const { startOffset: start, endOffset: end } = location;
      // HTML error recovery can join disjoint text runs (e.g. around table rows).
      // Such a source interval could cover markup that belongs to another element.
      const raw = source.slice(start, end);
      if (/<[!?/a-z]/i.test(raw)) continue;
      const i = runs.length;
      const run = { node, parent, start, end, field: { path: `html.text[${i}]`, label: `本文${i + 1}`, value: node.value.trim() } };
      runs.push(run);
      card?.members.push(run);
    }
  }
  visit(fragment, true);
  const groups = cards.filter(card => card.members.length || card.metrics.length).map((card, i) => {
    const values: Record<string, string | number | boolean> = Object.fromEntries(card.members.map(({ field }) => [field.path, field.value]));
    for (const metric of card.metrics) values[metric.key] = metric.value;
    if (attribute(card.node, 'class')?.split(/\s+/).includes('u-emphasis')) values.emphasis = true;
    return { ...card, field: { path: `html.card[${i}]`, label: `カード${i + 1}`, value: JSON.stringify(values) } };
  });
  return { fragment, runs, groups };
}

export function customTextElements(source: string): SlideElement[] {
  return inspect(source).runs.map(run => run.field);
}

export function customCardGroups(source: string) {
  return inspect(source).groups.map(({ field }) => field);
}

export function annotateCustomText(source: string): string {
  const { fragment, runs, groups } = inspect(source, true);
  for (const { node, field } of groups) node.attrs.push({ name: groupMarker, value: field.path });
  for (const { node, parent, field } of runs) {
    const attr = { name: marker, value: field.path };
    if (tree.isElementNode(parent) && parent.childNodes.length === 1) {
      parent.attrs.push(attr);
    } else {
      const svg = tree.isElementNode(parent) && parent.namespaceURI === html.NS.SVG;
      const span = tree.createElement(svg ? 'tspan' : 'span', svg ? html.NS.SVG : html.NS.HTML, [attr]);
      tree.insertBefore(parent, span, node);
      tree.detachNode(node);
      tree.appendChild(span, node);
    }
  }
  return serialize(fragment);
}

type Target = Pick<SlideElement, 'path' | 'value'>;

function updatedRun(source: string, run: TextRun, value: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('本文のテキストを指定してください');
  const raw = source.slice(run.start, run.end);
  // Keep literal indentation and surrounding character references exactly as authored.
  const tokens = raw.match(/\s+|&(?:#\d+|#[xX][\da-fA-F]+|[a-zA-Z][a-zA-Z\d]*);?|[^\s&]+|&/gu)!;
  function isSpace(token: string) {
    if (!token.startsWith('&')) return !token.trim();
    const [node] = parseFragment(token).childNodes;
    return node && tree.isTextNode(node) && !node.value.trim();
  }
  let first = 0;
  let last = tokens.length;
  while (first < last && isSpace(tokens[first])) first++;
  while (last > first && isSpace(tokens[last - 1])) last--;
  const prefix = tokens.slice(0, first).join('');
  const suffix = tokens.slice(last).join('');
  const escaped = value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return prefix + escaped + suffix;
}

export function replaceCustomText(source: string, target: Target, value: string): string {
  const run = inspect(source).runs.find(({ field }) => field.path === target.path && field.value === target.value);
  if (!run) throw new Error('選択した本文と修正元の版が一致しません');
  return source.slice(0, run.start) + updatedRun(source, run, value) + source.slice(run.end);
}

interface SourceEdit { start: number; end: number; value: string }

function changeAttribute(source: string, node: Nodes.Element, name: string, value: string): SourceEdit {
  const tag = node.sourceCodeLocation!.startTag!;
  const loc = node.sourceCodeLocation?.attrs?.[name];
  const encoded = value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  if (!loc) {
    const start = tag.startOffset + source.slice(tag.startOffset, tag.endOffset).match(/^<[^\s/>]+/)![0].length;
    return { start, end: start, value: ` ${name}="${encoded}"` };
  }
  const raw = source.slice(loc.startOffset, loc.endOffset);
  const prefix = raw.match(/^[^=]+?\s*=\s*/)?.[0];
  if (!prefix) return { start: loc.startOffset, end: loc.endOffset, value: `${name}="${encoded}"` };
  const old = raw.slice(prefix.length);
  const quote = old[0] === "'" || old[0] === '"' ? old[0] : '';
  let quoted = encoded;
  if (quote) quoted = quote + encoded.replaceAll("'", '&#39;') + quote;
  else if (/[\s"'=`]/.test(encoded)) quoted = `"${encoded}"`;
  return { start: loc.startOffset + prefix.length, end: loc.endOffset, value: quoted };
}

export function replaceCustomCard(source: string, target: Target, value: string): string {
  const group = inspect(source).groups.find(({ field }) => field.path === target.path && field.value === target.value);
  if (!group) throw new Error('選択したカードと修正元の版が一致しません');
  const values = JSON.parse(value);
  if (!values || typeof values !== 'object' || Array.isArray(values) ||
      Object.keys(values).filter(key => key !== 'emphasis').length !== group.members.length + group.metrics.length) {
    throw new Error('カードに含まれる本文と数値を指定してください');
  }
  const edits: SourceEdit[] = [];
  for (const run of group.members) {
    const text = values[run.field.path];
    if (text !== run.field.value) edits.push({ start: run.start, end: run.end, value: updatedRun(source, run, text) });
  }
  for (const { key, kind, node, value: original } of group.metrics) {
    const next = values[key];
    if (!validMetric(kind, next)) throw new Error('カードの数値またはバーの割合を確認してください');
    if (next === original) continue;
    edits.push(changeAttribute(source, node, 'data-value', String(next)));
    // Keep a plain authored fallback usable even in a slide without a count animation.
    const [child] = node.childNodes;
    if (kind === 'count' && node.childNodes.length === 1 && tree.isTextNode(child) && child.value.trim() && Number.isFinite(Number(child.value))) {
      const loc = child.sourceCodeLocation;
      if (loc && !source.slice(loc.startOffset, loc.endOffset).includes('<')) {
        const raw = source.slice(loc.startOffset, loc.endOffset);
        edits.push({ start: loc.startOffset, end: loc.endOffset, value: raw.replace(raw.trim(), String(Math.round(next))) });
      }
    }
  }
  if ('emphasis' in values) {
    if (typeof values.emphasis !== 'boolean') throw new Error('カードの強調には true または false を指定してください');
    const classes = (attribute(group.node, 'class') ?? '').split(/\s+/).filter(Boolean);
    if (classes.includes('u-emphasis') !== values.emphasis) {
      const next = values.emphasis ? [...classes, 'u-emphasis'] : classes.filter(token => token !== 'u-emphasis');
      edits.push(changeAttribute(source, group.node, 'class', next.join(' ')));
    }
  }
  if (!edits.length) throw new Error('カードの内容が変わっていません');
  // Edit from the end so all offsets continue to address the original source.
  let result = source;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, edit.start) + edit.value + result.slice(edit.end);
  }
  return result;
}
