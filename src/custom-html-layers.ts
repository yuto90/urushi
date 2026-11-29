import { defaultTreeAdapter as tree, html, parseFragment, serialize, serializeOuter, type DefaultTreeAdapterTypes as Nodes } from 'parse5';
import type { SlideElement } from './slide-elements.js';

export const layerMarker = 'data-urushi-layer';
const htmlLayers = new Set(['a', 'hr', 'img', 'menu', 'nav', 'picture', 'summary']);
const htmlStructure = new Set(['br', 'wbr', 'col', 'colgroup']);
const svgGraphics = new Set(('svg g switch text tspan textPath line circle ellipse path polygon polyline rect image use foreignObject').split(' '));
const svgResources = new Set(('defs title desc symbol clipPath mask marker pattern linearGradient radialGradient stop filter ' +
  'feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight ' +
  'feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feMerge feMergeNode feMorphology feOffset fePointLight ' +
  'feSpecularLighting feSpotLight feTile feTurbulence').split(' '));
export const htmlTextContainers = new Set(('address article aside b bdi bdo blockquote caption cite code dd del details dfn div dl dt em ' +
  'figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup i ins kbd li main mark ol p pre q rp rt ruby s samp section ' +
  'small span strong sub sup table tbody td tfoot th thead time tr u ul var').split(' '));

function presentationElement(node: Nodes.Element) {
  if (node.namespaceURI === html.NS.SVG) return svgGraphics.has(node.tagName);
  return node.namespaceURI === html.NS.HTML && (htmlTextContainers.has(node.tagName) || htmlLayers.has(node.tagName));
}

export function visibleContent(node: Nodes.Element, includeDecorative = false) {
  const attrs = new Map(node.attrs.map(({ name, value }) => [name, value]));
  if (attrs.has('hidden') || attrs.has('inert') || attrs.has('tabindex') || attrs.has('contenteditable') ||
      (!includeDecorative && attrs.get('aria-hidden')?.trim().toLowerCase() === 'true') || !includeDecorative && node.tagName === 'details' && !attrs.has('open')) return false;
  if (/^(?:button|checkbox|combobox|link|listbox|menuitem\w*|option|radio|scrollbar|searchbox|slider|spinbutton|switch|tab|textbox|treeitem)$/i.test(attrs.get('role') ?? '')) return false;
  return !/(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|content-visibility\s*:\s*hidden)\s*(?:!\s*important\s*)?(?:;|$)/i.test(attrs.get('style') ?? '');
}

type Target = Pick<SlideElement, 'path' | 'value'>;

function parseSource(source: string) {
  return parseFragment(tree.createElement('div', html.NS.HTML, []), source, { sourceCodeLocationInfo: true });
}

// Keep the preview manifest linear even for deeply nested markup. The source version and
// interval distinguish identical siblings and reject selections carried over from another edit.
function sourceVersion(source: string) {
  let a = 0x811c9dc5;
  let b = 5381;
  for (let i = 0; i < source.length; i++) {
    const ch = source.charCodeAt(i);
    a = Math.imul(a ^ ch, 16777619);
    b = Math.imul(b, 33) ^ ch;
  }
  return (a >>> 0).toString(36) + '.' + (b >>> 0).toString(36);
}

const names: Record<string, string> = { img: '画像', image: '画像', svg: 'SVG 図形', g: '図形グループ',
  details: '折りたたみ', summary: '開閉見出し', a: 'リンク', nav: 'ナビゲーション', path: 'パス', rect: '四角形', circle: '円', figure: '図版', section: 'セクション', article: '記事',
  div: 'コンテナ', main: '本文全体', table: '表', ul: '箇条書き', ol: '番号付きリスト', p: '段落', span: 'テキスト枠' };

function layerLabel(node: Nodes.Element) {
  const attr = (name: string) => node.attrs.find(attribute => attribute.name === name)?.value.trim();
  const classes = (attr('class') ?? '').split(/\s+/);
  const style = attr('style') ?? '';
  let label = names[node.tagName] ?? node.tagName;
  if (/^h[1-6]$/.test(node.tagName)) label = '見出し';
  else if (/(?:^|;)\s*display\s*:\s*(?:inline-)?grid\b/i.test(style) || classes.includes('grid')) label = 'グリッド';
  else if (/(?:^|;)\s*display\s*:\s*(?:inline-)?flex\b/i.test(style) || classes.includes('flex')) label = 'フレックスコンテナ';
  if (classes.includes('u-card') || classes.includes('card')) label = label === 'グリッド' ? 'カード枠（グリッド）' : 'カード枠';
  const heading = node.childNodes.find(child => tree.isElementNode(child) && /^h[1-6]$/.test(child.tagName));
  const childNodes = heading && tree.isElementNode(heading) ? heading.childNodes : node.childNodes;
  const text = childNodes.find(child => tree.isTextNode(child) && child.value.trim());
  const description = attr('aria-label') || attr('alt') || (text && tree.isTextNode(text) && text.value.trim()) || attr('id');
  return description ? label + '・' + Array.from(description.replace(/\s+/g, ' ')).slice(0, 20).join('') : label;
}

export function layersIn(fragment: Nodes.DocumentFragment, source: string) {
  const version = sourceVersion(source);
  const layers: { node: Nodes.Element; field: SlideElement }[] = [];
  const counts = new Map<string, number>();
  const pending = [...fragment.childNodes].reverse();
  while (pending.length) {
    const node = pending.pop()!;
    if (!tree.isElementNode(node) || !presentationElement(node) || !visibleContent(node, true)) continue;
    const loc = node.sourceCodeLocation;
    if (loc?.startTag) {
      const label = layerLabel(node);
      counts.set(label, (counts.get(label) ?? 0) + 1);
      const i = layers.length;
      layers.push({ node, field: { path: `html.layer[${i}]`, label,
        value: `${version}:${loc.startOffset}:${loc.endOffset}` } });
    }
    if (node.tagName === 'details' && !node.attrs.some(attribute => attribute.name === 'open')) {
      const summary = node.childNodes.find(child => tree.isElementNode(child) && child.tagName === 'summary');
      if (summary) pending.push(summary);
    } else {
      for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]);
    }
  }
  const seen = new Map<string, number>();
  for (const { field } of layers) {
    if (counts.get(field.label)! < 2) continue;
    const index = (seen.get(field.label) ?? 0) + 1;
    seen.set(field.label, index);
    field.label += ' ' + index;
  }
  return layers;
}

export function customLayerGroups(source: string) {
  return layersIn(parseSource(source), source).map(({ field }) => field);
}

function locateLayer(fragment: Nodes.DocumentFragment, source: string, target: Target) {
  const layer = layersIn(fragment, source).find(({ field }) => field.path === target.path && field.value === target.value);
  if (!layer) throw new Error('選択したレイヤーと修正元の版が一致しません');
  return layer.node;
}

export function customLayerContent(source: string, target: Target) {
  const node = locateLayer(parseSource(source), source, target);
  const loc = node.sourceCodeLocation!;
  return { html: source.slice(loc.startOffset, loc.endOffset) };
}

function safeLink(value: string) {
  try { return ['https:', 'http:', 'mailto:', 'tel:'].includes(new URL(value, 'https://urushi.invalid').protocol); }
  catch { return false; }
}

const localRef = /^#[\w.:-]+$/u;
const inlineImage = /^data:image\/(?:png|apng|jpeg|gif|webp|avif|svg\+xml)(?:;[^,]*)?,/i;

// The deck CSP permits inline styles and data images. Scoped replies can introduce passive
// markup and local SVG references, but may never inject picker attributes or a stylesheet.
function passiveMarkup(root: Nodes.Element, selected: Nodes.Element, descendants = true) {
  const pending: [Nodes.Element, Nodes.Element | undefined][] = [[root, selected]];
  while (pending.length) {
    const [node, old] = pending.pop()!;
    if (!presentationElement(node) && !(node.namespaceURI === html.NS.SVG ? svgResources : htmlStructure).has(node.tagName)) return false;
    for (const attr of node.attrs) {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim();
      if (/^(?:on|data-urushi-|data-pick-)/.test(name) || ['is', 'srcset', 'srcdoc', 'ping', 'attributionsrc', 'background', 'data-check-path'].includes(name)) return false;
      if (name === 'src' && !(node.tagName === 'img' && inlineImage.test(value))) return false;
      if (name === 'href') {
        if (node.tagName === 'a') {
          const previous = old?.tagName === 'a' && old.attrs.find(attribute => attribute.name === 'href')?.value;
          if (previous !== attr.value || !safeLink(value)) return false;
        } else if (!(localRef.test(value) || node.tagName === 'image' && inlineImage.test(value))) return false;
      }
      if (name === 'style' && /[@{}\\]|\/\*|(?:image-set|image|src|paint)\s*\(/i.test(value)) return false;
      if ((name === 'style' || node.namespaceURI === html.NS.SVG) && /url\s*\(/i.test(value.replace(/url\(\s*(['"]?)#[\w.:-]+\1\s*\)/gi, ''))) return false;
    }
    if (descendants) {
      const previous = old?.childNodes.filter(tree.isElementNode);
      node.childNodes.filter(tree.isElementNode).forEach((child, i) => pending.push([child, previous?.[i]]));
    }
  }
  return true;
}

// An authored layer may contain a stylesheet, a control or other opaque content. A
// presentation-only edit can safely keep that body byte-for-byte, including comments or
// script text. Only the new opening tag is taken from the reply, after validation.
function restyleExistingLayer(source: string, selected: Nodes.Element, root: Nodes.Element) {
  const loc = selected.sourceCodeLocation!;
  if (!loc.startTag || !loc.endTag || root.tagName !== selected.tagName || root.namespaceURI !== selected.namespaceURI ||
      serialize(root) !== serialize(selected) || !passiveMarkup(root, selected, false)) return;
  const fixedAttributes = (node: Nodes.Element) => node.attrs.filter(attr => attr.name !== 'class' && attr.name !== 'style')
    .map(attr => [attr.namespace ?? '', attr.name, attr.value]).sort((a, b) => a[1].localeCompare(b[1]));
  if (JSON.stringify(fixedAttributes(root)) !== JSON.stringify(fixedAttributes(selected))) return;
  const empty = tree.createElement(root.tagName, root.namespaceURI, root.attrs);
  const opening = serializeOuter(empty).slice(0, -(`</${root.tagName}>`).length);
  return opening + source.slice(loc.startTag.endOffset, loc.endOffset);
}

// Compare the parsed surroundings, including the DOM position, after hiding the selected
// subtree. This catches HTML parser repairs such as foster parenting or implicit </p>.
function surroundingMarkup(fragment: Nodes.DocumentFragment, node: Nodes.Element) {
  const parent = node.parentNode!;
  tree.insertBefore(parent, tree.createCommentNode('urushi-selected-layer'), node);
  tree.detachNode(node);
  return serialize(fragment);
}

export function replaceCustomLayer(source: string, target: Target, replacement: Record<string, unknown>) {
  const original = parseSource(source);
  const selected = locateLayer(original, source, target);
  const loc = selected.sourceCodeLocation!;
  const value = replacement.html;
  if (Object.keys(replacement).length !== 1 || typeof value !== 'string' || !value.trim() || value.length > 20_000) {
    throw new Error('レイヤーの HTML を指定してください');
  }
  const parent = selected.parentNode!;
  const context = tree.isElementNode(parent) ? parent : tree.createElement('div', html.NS.HTML, []);
  const markup = value.trim();
  const children = parseFragment(context, markup, { sourceCodeLocationInfo: true }).childNodes;
  const root = children[0];
  if (children.length !== 1 || !tree.isElementNode(root) || root.sourceCodeLocation?.startOffset !== 0 ||
      root.sourceCodeLocation.endOffset !== markup.length) {
    throw new Error('レイヤーには静的な要素を1つ指定してください');
  }
  const normalized = serializeOuter(root);
  if (normalized === serializeOuter(selected)) throw new Error('レイヤーの内容が変わっていません');
  let safe = restyleExistingLayer(source, selected, root);
  if (safe === undefined) {
    if (!passiveMarkup(root, selected)) throw new Error('レイヤーには静的な内容を指定してください');
    safe = normalized;
  }
  const result = source.slice(0, loc.startOffset) + safe + source.slice(loc.endOffset);
  if (result.length > 20_000) throw new Error('自由HTMLの文字数が上限を超えています');
  const revised = parseSource(result);
  // The replacement itself may now be hidden, so locate it by source offset.
  const pending = [...revised.childNodes];
  let after: Nodes.Element | undefined;
  while (pending.length) {
    const node = pending.pop()!;
    if (!tree.isElementNode(node)) continue;
    if (node.sourceCodeLocation?.startOffset === loc.startOffset) { after = node; break; }
    pending.push(...node.childNodes);
  }
  if (!after || after.sourceCodeLocation?.endOffset !== loc.startOffset + safe.length ||
      serializeOuter(after) !== normalized || surroundingMarkup(original, selected) !== surroundingMarkup(revised, after)) {
    throw new Error('レイヤーの外側を変更できません');
  }
  return result;
}
