import { chartGroupContent, replaceChartGroup } from './chart-elements.js';
import { customCardGroups, replaceCustomCard } from './custom-text-elements.js';
import { comparisonSideSchema, listItemSchema, processStepSchema, type Chart, type Slide } from './schema/index.js';
import type { SlideElement } from './slide-elements.js';

type FieldRef = Pick<SlideElement, 'path' | 'value'>;

export function slideGroups(slide: Slide, charts?: Chart[]): SlideElement[] {
  const card = (path: string, label: string, content: unknown): SlideElement =>
    ({ path, label, value: JSON.stringify(content), group: 'card' });
  switch (slide.type) {
    case 'custom':
      return customCardGroups(slide.html).map(field => ({ ...field, group: 'card' }));
    case 'chart': {
      const chart = charts?.find(c => c.id === slide.chartId);
      return chart ? [{ path: 'chart', label: 'グラフ全体', value: JSON.stringify(chartGroupContent(slide, chart)), group: 'chart' }] : [];
    }
    case 'comparison':
      return [card('card.left', '左のカード・' + slide.left.label, slide.left),
        card('card.right', '右のカード・' + slide.right.label, slide.right)];
    case 'list':
      return slide.items.map((item, i) => card(`card.items[${i}]`, `カード${i + 1}・${item.title}`, item));
    case 'process':
      return slide.steps.map((step, i) => card(`card.steps[${i}]`, `工程カード${i + 1}・${step.title}`, step));
    case 'causal':
      return [card('card.cause', '原因カード', { cause: slide.cause }), card('card.effect', '結果カード', { effect: slide.effect })];
    default:
      return [];
  }
}

export function replaceSlideGroup(slide: Slide, charts: Chart[] | undefined, target: FieldRef, replacement: Record<string, unknown>): Slide {
  if (slide.type === 'chart' && target.path === 'chart') {
    const chart = charts?.find(c => c.id === slide.chartId);
    if (chart) return replaceChartGroup(slide, chart, replacement);
  }
  if (slide.type === 'custom') return { ...slide, html: replaceCustomCard(slide.html, target, JSON.stringify(replacement)) };
  if (slide.type === 'comparison' && (target.path === 'card.left' || target.path === 'card.right')) {
    return { ...slide, [target.path.slice(5)]: comparisonSideSchema.strict().parse(replacement) };
  }
  if (slide.type === 'list') return { ...slide, items: slide.items.map((item, i) =>
    target.path === `card.items[${i}]` ? listItemSchema.strict().parse(replacement) : item) };
  if (slide.type === 'process') return { ...slide, steps: slide.steps.map((step, i) =>
    target.path === `card.steps[${i}]` ? processStepSchema.strict().parse(replacement) : step) };
  if (slide.type === 'causal' && (target.path === 'card.cause' || target.path === 'card.effect')) {
    const key = target.path === 'card.cause' ? 'cause' : 'effect';
    const value = replacement[key];
    if (Object.keys(replacement).length === 1 && typeof value === 'string' && value.trim() && value.length <= 72)
      return { ...slide, [key]: value };
  }
  throw new Error('カードまたはグラフの編集内容を確認してください');
}
