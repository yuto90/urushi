import { chartGroupContent, replaceChartGroup } from './chart-elements.js';
import { customCardGroups, customLayerGroups, replaceCustomCard, replaceCustomLayer } from './custom-text-elements.js';
import {
  causalSlideSchema, chartSchema, comparisonSideSchema, comparisonSlideSchema, conclusionSlideSchema,
  listItemSchema, listSlideSchema, processSlideSchema, processStepSchema, type Chart, type Slide,
} from './schema/index.js';
import type { SlideElement } from './slide-elements.js';

type FieldRef = Pick<SlideElement, 'path' | 'value'>;

// Each schema names the source fields rendered inside one marked template region.
// Parsing the slide projects its content for the picker; strict parsing bounds a reply.
const sections = {
  conclusion: { path: 'section.conclusion', label: '結論と根拠', schema: conclusionSlideSchema.pick({ conclusion: true, evidence: true, callToAction: true }) },
  comparison: { path: 'section.comparison', label: '比較カード全体', schema: comparisonSlideSchema.pick({ left: true, right: true }) },
  causal: { path: 'section.causal', label: '因果関係全体', schema: causalSlideSchema.pick({ cause: true, mechanism: true, effect: true }) },
  process: { path: 'section.steps', label: '工程全体', schema: processSlideSchema.pick({ steps: true }) },
  list: { path: 'section.items', label: 'カード一覧', schema: listSlideSchema.pick({ items: true }) },
};

export function slideGroups(slide: Slide, charts?: Chart[]): SlideElement[] {
  if (slide.type === 'custom') return [
    ...customCardGroups(slide.html).map(field => ({ ...field, group: 'card' as const })),
    ...customLayerGroups(slide.html).map(field => ({ ...field, group: 'section' as const })),
  ];
  if (slide.type === 'chart') {
    const chart = charts?.find(c => c.id === slide.chartId);
    if (!chart) return [];
    const content = chartGroupContent(slide, chart);
    const { presentation, ...plot } = content;
    return [
      { path: 'chart', label: 'グラフ全体', value: JSON.stringify(content), group: 'chart' },
      { path: 'section.chartPlot', label: 'グラフの描画領域', value: JSON.stringify(plot), group: 'section' },
    ];
  }
  const { path, label, schema } = sections[slide.type];
  return [...structuredCards(slide), { path, label, value: JSON.stringify(schema.parse(slide)), group: 'section' }];
}

function structuredCards(slide: Exclude<Slide, { type: 'custom' | 'chart' }>): SlideElement[] {
  const card = (path: string, label: string, content: unknown): SlideElement =>
    ({ path, label, value: JSON.stringify(content), group: 'card' });
  switch (slide.type) {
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
  if (slide.type === 'chart') {
    const chart = charts?.find(c => c.id === slide.chartId);
    if (chart && target.path === 'chart') return replaceChartGroup(slide, chart, replacement);
    if (chart && target.path === 'section.chartPlot') {
      const data = chartSchema.parse(replacement);
      if (Object.keys(replacement).some(key => !Object.hasOwn(data, key))) {
        throw new Error('グラフの描画領域にはグラフの定義だけを指定してください');
      }
      const { presentation } = chartGroupContent(slide, chart);
      return replaceChartGroup(slide, chart, { ...data, presentation });
    }
  } else if (slide.type === 'custom') {
    const html = target.path.startsWith('html.card[')
      ? replaceCustomCard(slide.html, target, JSON.stringify(replacement))
      : replaceCustomLayer(slide.html, target, replacement);
    return { ...slide, html };
  } else {
    const section = sections[slide.type];
    if (section.path === target.path) {
      // Optional source fields omitted from the replacement are removed within this section.
      const next = section.schema.strict().parse(replacement);
      if (JSON.stringify(next) === JSON.stringify(section.schema.parse(slide))) throw new Error('対象の内容が変わっていません');
      const revised = { ...slide } as Record<string, unknown>;
      for (const key of Object.keys(section.schema.shape)) delete revised[key];
      return Object.assign(revised, next) as Slide;
    }
  }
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
