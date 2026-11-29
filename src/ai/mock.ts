import { defaultTreeAdapter, parseFragment, serializeOuter } from 'parse5';
import { customLayerContent } from '../custom-text-elements.js';
import { findSlideElement } from '../slide-elements.js';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { requestsArt } from './background.js';
import type { EditRequest } from './revision.js';
import { parse, stringify } from 'yaml';
import type { Deck } from '../schema/index.js';
import type { AiCompleteRequest, AiProvider } from './types.js';

function sampleDeck(overview: string): Deck {
  const short = overview.replace(/\s+/g, ' ').slice(0, 24) || '提案テーマ';
  return {
    version: 1,
    meta: { title: `${short}の叩き台`, subtitle: 'AI生成モック', author: 'Urushi mock' },
    slides: [
      {
        type: 'conclusion',
        title: '結論',
        conclusion: `${short}は小規模検証から始め、効果を測って拡大する`,
        evidence: ['初期費用を抑えられる', '効果を数値で判断できる', '現場負荷を限定できる'],
        callToAction: '2週間の検証計画を作る',
        animation: 'assemble',
      },
      {
        type: 'comparison',
        title: '進め方の比較',
        left: { label: '一括導入', points: ['初期構築が重い', '失敗時の損失が大きい'], score: 38 },
        right: { label: '段階導入', points: ['小さく検証できる', '学びを次に反映できる'], score: 76 },
        verdict: '段階導入でリスクを抑える',
        animation: 'balance',
      },
      {
        type: 'process',
        title: '検証の手順',
        steps: [
          { title: '目的設定', description: '測る指標を1つ決める' },
          { title: '試行', description: '小さい範囲で2週間試す' },
          { title: '判断', description: '結果を見て拡大可否を決める' },
        ],
        outcome: '学びの速さを優先する',
        animation: 'step-in',
      },
    ],
  };
}

function parsePath(path: string): Array<string | number> {
  const parts: Array<string | number> = [];
  for (const segment of path.split('.')) {
    const match = segment.match(/^([^[\]]+)((\[\d+\])*)$/);
    if (!match) {
      parts.push(segment);
      continue;
    }
    parts.push(match[1]);
    for (const index of segment.matchAll(/\[(\d+)\]/g)) parts.push(Number(index[1]));
  }
  return parts.filter((part) => part !== '');
}

function getAtPath(value: unknown, path: Array<string | number>): unknown {
  let node = value as never;
  for (const part of path) node = node?.[part as keyof typeof node] as never;
  return node;
}

function setAtPath(value: unknown, path: Array<string | number>, next: unknown): void {
  let node = value as never;
  for (const part of path.slice(0, -1)) node = node?.[part as keyof typeof node] as never;
  const last = path[path.length - 1];
  if (node && last !== undefined) node[last as keyof typeof node] = next as never;
}

function mutateStrings(value: unknown, mutate: (text: string) => string): void {
  if (typeof value === 'string') return;
  if (Array.isArray(value)) {
    value.forEach((item) => mutateStrings(item, mutate));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (typeof child === 'string') (value as Record<string, unknown>)[key] = mutate(child);
      else mutateStrings(child, mutate);
    }
  }
}

function fixMockYaml(currentYaml: string, errorsJson: string): string {
  let deck: unknown;
  try {
    deck = parse(currentYaml);
  } catch {
    return stringify(sampleDeck('修正後の deck'));
  }
  let errors: Array<{ slide?: number; path?: string; rule?: string }> = [];
  try {
    errors = JSON.parse(errorsJson) as typeof errors;
  } catch {
    errors = [];
  }
  for (const error of errors) {
    if (!error.slide || !error.path) continue;
    const slides = (deck as { slides?: unknown[] }).slides;
    const slide = slides?.[error.slide - 1];
    if (!slide) continue;
    const path = parsePath(error.path);
    const value = getAtPath(slide, path);
    if (typeof value === 'string') {
      const ascii = value.match(/[A-Za-z0-9]{20,}/);
      const shortened = ascii ? '長い英字列を短くした項目' : `${value.slice(0, Math.max(12, Math.floor(value.length * 0.45)))}…`;
      setAtPath(slide, path, shortened);
    }
  }
  mutateStrings(deck, (text) => {
    const ascii = text.match(/[A-Za-z0-9]{20,}/);
    if (ascii) return '短い項目';
    return text.length > 70 ? `${text.slice(0, 48)}…` : text;
  });
  return stringify(deck);
}

function mockEdit({ base, target, instruction }: EditRequest, editingBackground: boolean) {
  if (target.kind === 'element') {
    const field = findSlideElement(base.slides[target.index], target, base.charts);
    if (field?.group) {
      const slide = base.slides[target.index];
      const value = slide.type === 'custom' && field.path.startsWith('html.layer[')
        ? customLayerContent(slide.html, target) : JSON.parse(String(field.value));
      const quotes = Array.from(instruction.matchAll(/[「『](.+?)[」』]/gu), match => match[1]);
      if (field.path.startsWith('html.layer[')) {
        const px = instruction.normalize('NFKC').match(/(?:間隔|余白)を?\s*(\d{1,3})\s*px/i);
        const [root] = parseFragment(String(value.html)).childNodes;
        if (!px || !root || !defaultTreeAdapter.isElementNode(root))
          throw new Error('Mock の HTML レイヤー修正は「間隔を32px」または「余白を24px」で試せます');
        const property = px[0].startsWith('間隔') ? 'gap' : 'padding';
        const style = root.attrs.find(attr => attr.name === 'style');
        const declaration = property + ': ' + px[1] + 'px';
        if (style) style.value = style.value.trimEnd().replace(/;?$/, '; ') + declaration;
        else root.attrs.push({ name: 'style', value: declaration });
        value.html = serializeOuter(root);
      } else if (field.group === 'section' && field.path !== 'section.chartPlot') {
        const rows = value.items ?? value.steps ?? value.mechanism ?? value.evidence;
        if (/逆順|逆に/.test(instruction) && Array.isArray(rows)) rows.reverse();
        else if (/入れ替|入れ換/.test(instruction) && value.left && value.right)
          [value.left, value.right] = [value.right, value.left];
        else if (quotes.length === 2 && quotes[0]) {
          const revised = JSON.parse(JSON.stringify(value), (_key, item: unknown) =>
            typeof item === 'string' ? item.replaceAll(quotes[0], () => quotes[1]) : item);
          return stringify({ value: revised });
        }
        else throw new Error('Mock の範囲指定では順序の変更、または「旧表記」を「新表記」にする指示を試せます');
      } else if (field.group === 'chart' || field.path === 'section.chartPlot') {
        const series = value.bars ?? value.nodes;
        if (value.bars && /(?:降順|大きい順|多い順)/.test(instruction)) {
          value.bars.sort((a: { value: number }, b: { value: number }) => b.value - a.value);
        } else if (value.bars && /(?:昇順|小さい順|少ない順)/.test(instruction)) {
          value.bars.sort((a: { value: number }, b: { value: number }) => a.value - b.value);
        } else if (/単位/.test(instruction) && quotes[0] && value.bars) value.unit = quotes[0];
        else if (/逆順|逆に/.test(instruction)) series.reverse();
        else if (value.presentation && value.bars && /(?:最大|一番大き|最も多)/.test(instruction) && /強調|目立/.test(instruction)) {
          const peak = Math.max(...value.bars.map((bar: { value: number }) => bar.value));
          value.presentation.highlight = value.bars.filter((bar: { value: number }) => bar.value === peak)
            .map((bar: { label: string }) => bar.label);
        } else if (value.presentation && /内訳/.test(instruction)) value.presentation.showBreakdown = !/隠|非表示/.test(instruction);
        else throw new Error('Mock で試せるグラフ操作は並べ替え・強調・単位・内訳表示です');
      } else {
        const count = instruction.normalize('NFKC').match(/(\d+(?:\.\d+)?)\s*件/u);
        const bar = instruction.normalize('NFKC').match(/(\d+(?:\.\d+)?)\s*%/u);
        const metricEdit = ('count[0]' in value && count) || ('bar[0]' in value && bar);
        const emphasisEdit = target.path.startsWith('html.card[') && /強調/.test(instruction);
        if ('count[0]' in value && count) value['count[0]'] = Number(count[1]);
        if ('bar[0]' in value && bar) value['bar[0]'] = Number(bar[1]);
        if (emphasisEdit) value.emphasis = !/強調を(?:解除|外)/.test(instruction);
        const keys = Object.keys(value).filter(key => typeof value[key] === 'string');
        keys.forEach((key, i) => {
          if (quotes[i]) value[key] = quotes[i];
          else if (!quotes.length && !metricEdit && !emphasisEdit && /短く|簡潔|要約/.test(instruction)) value[key] = Array.from(value[key] as string)
            .slice(0, Math.max(1, Math.ceil(Array.from(value[key] as string).length / 2))).join('');
        });
      }
      return stringify({ value });
    }
    const requested = instruction.match(/[「『](.+?)[」』]/u)?.[1];
    if (typeof target.value === 'number') {
      const normalized = instruction.normalize('NFKC').replace(/\d+枚目/g, '').replace(/\s*\/\s*100\b/g, '');
      const destination = normalized.split(/から|→|->|\bto\b/i).at(-1) ?? normalized;
      const quoted = destination.match(/[「『]\s*(-?\d+(?:\.\d+)?)\s*(?:点)?[」』]/);
      const value = Number(quoted?.[1] ?? destination.match(/-?\d+(?:\.\d+)?/)?.[0] ?? target.value);
      return stringify({ value });
    }
    const chars = Array.from(target.value);
    const shortened = chars.slice(0, Math.max(1, Math.ceil(chars.length / 2))).join('');
    return stringify({ value: requested ?? (/短く|簡潔|要約/.test(instruction) ? shortened : instruction.slice(0, 20)) });
  }
  const copy = structuredClone(base);
  const text = (instruction.match(/[「『](.+?)[」』]/)?.[1] ?? instruction).slice(0, 26);
  if (target.kind === 'transition') {
    const slide = copy.slides[target.index];
    if (slide.type !== 'chart') throw new Error('対象がグラフではありません');
    const timing = slide.transition ?? { emphasisDuration: 0.55, headlineDelay: 0.65, detailDuration: 0.65 };
    return stringify({ ...timing, headlineDelay: /早|速/.test(instruction)
      ? Math.max(0, timing.headlineDelay - 0.65) : Math.min(6, Math.round((timing.headlineDelay + 0.85) * 100) / 100) });
  }
  if (editingBackground && target.kind === 'deck' && !/タイトル|題名|見出し|title|headline/i.test(instruction)) return stringify(copy);
  const slide = copy.slides[target.kind === 'slide' ? target.index : 0];
  if (slide.type === 'chart') slide.headline = text;
  else slide.title = text;
  if (target.kind === 'slide') return stringify(slide);
  copy.meta.title = text;
  return stringify(copy);
}

// A deterministic stand-in for the normal writer, including actual decorative markup.
function mockArtwork(overview: string) {
  if (/波|海|潮|wave|ocean/i.test(overview)) {
    return '<div style="position:absolute;inset:0;background:linear-gradient(120deg,#0e1e28 15%,#143c48 65%,#275562)"></div>' +
      '<div style="position:absolute;inset:0;opacity:0.55;background:repeating-radial-gradient(ellipse at 105% 220%,transparent 0% 5%,#47818b 5.3% 5.6%,transparent 6% 8%)"></div>';
  }
  const hue = [...overview].reduce((sum, letter) => sum + letter.codePointAt(0)!, 0) % 360;
  return `<div style="position:absolute;inset:0;background:linear-gradient(135deg,hsl(${hue} 35% 9%),hsl(${hue} 45% 22%))"></div>` +
    `<div style="position:absolute;inset:0;background:repeating-linear-gradient(${hue}deg,transparent 0 86px,hsl(${hue} 36% 33%) 87px 89px,transparent 90px 160px)"></div>`;
}

export class MockProvider implements AiProvider {
  name = 'mock' as const;
  model = 'mock';

  async complete(request: AiCompleteRequest): Promise<string> {
    let text = request.edit ? mockEdit(request.edit, request.backgroundMode === 'ai') : await this.generate(request);
    const overview = request.edit?.instruction ?? request.prompt.match(/(?:作成してほしいスライド概要|元の概要):\n([^]*?)(?:\n現在のdeck.yaml:|$)/)?.[1] ?? '';
    if (request.backgroundMode === 'ai' || (request.backgroundMode === 'auto' && requestsArt(overview))) {
      const { slides, ...rest } = parse(text) as Deck;
      text = stringify({ ...rest, background: { html: mockArtwork(overview) }, slides }, { aliasDuplicateObjects: false });
    }
    if (request.onText) {
      for (let offset = 0; offset < text.length; offset += 32) {
        request.onText(text.slice(offset, offset + 32));
        await delay(65);
      }
    }
    return text;
  }

  private async generate(request: AiCompleteRequest) {
    const current = request.prompt.match(/---CURRENT-YAML---\n([\s\S]*?)\n---END-CURRENT-YAML---/);
    if (current) {
      const errors = request.prompt.match(/検証エラーJSON:\n([\s\S]*)$/);
      return fixMockYaml(current[1], errors?.[1]?.trim() || '[]');
    }
    const overview = request.prompt.match(/作成してほしいスライド概要:\n([\s\S]*)$/)?.[1] ?? 'サンプル';
    if (/売上|年間グラフ/.test(overview)) {
      return readFile(new URL('../../examples/annual-sales.yaml', import.meta.url), 'utf8');
    }
    const deck = sampleDeck(overview);
    const requested = Number(overview.match(/(\d+)枚/)?.[1] ?? deck.slides.length);
    const originals = deck.slides;
    deck.slides = Array.from({ length: Math.min(20, Math.max(1, requested)) }, (_, i) => originals[i % originals.length]);
    return stringify(deck, { aliasDuplicateObjects: false });
  }
}
