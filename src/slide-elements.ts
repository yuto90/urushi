import { slideGroups } from './slide-groups.js';
import { customTextElements } from './custom-text-elements.js';
import { chartElements } from './chart-elements.js';
import type { Chart, Slide } from './schema/index.js';

/** A visible value owned by one slide. Paths match the template's data-check-path. */
export interface SlideElement { path: string; label: string; value: string | number; group?: 'card' | 'chart' | 'section' }

export function slideElements(slide: Slide, charts?: Chart[]): SlideElement[] {
  const entries: SlideElement[] = [];
  function add(path: string, label: string, value: SlideElement['value'] | undefined) {
    if (value !== undefined) entries.push({ path, label, value });
  }
  add('title', slide.type === 'chart' ? 'タイトル' : '見出し', slide.title);
  switch (slide.type) {
    case 'conclusion':
      add('conclusion', '結論', slide.conclusion);
      slide.evidence?.forEach((value, i) => add(`evidence[${i}]`, `根拠${i + 1}`, value));
      add('callToAction', '次の行動', slide.callToAction);
      break;
    case 'comparison':
      for (const side of ['left', 'right'] as const) {
        const label = side === 'left' ? '左' : '右';
        const panel = slide[side];
        add(`${side}.label`, `${label}のラベル`, panel.label);
        add(`${side}.summary`, `${label}の説明`, panel.summary);
        add(`${side}.score`, `${label}のスコア`, panel.score);
        panel.points.forEach((value, i) => add(`${side}.points[${i}]`, `${label}の箇条書き${i + 1}`, value));
      }
      add('verdict', '比較の結論', slide.verdict);
      break;
    case 'causal':
      add('cause', '原因', slide.cause);
      slide.mechanism.forEach((value, i) => add(`mechanism[${i}]`, `過程${i + 1}`, value));
      add('effect', '結果', slide.effect);
      add('implication', '示唆', slide.implication);
      break;
    case 'process':
      slide.steps.forEach((step, i) => {
        add(`steps[${i}].title`, `手順${i + 1}の見出し`, step.title);
        add(`steps[${i}].description`, `手順${i + 1}の説明`, step.description);
      });
      add('outcome', '成果', slide.outcome);
      break;
    case 'list':
      slide.items.forEach((item, i) => {
        add(`items[${i}].title`, `項目${i + 1}の見出し`, item.title);
        add(`items[${i}].description`, `項目${i + 1}の説明`, item.description);
      });
      add('takeaway', 'まとめ', slide.takeaway);
      break;
    case 'custom':
      entries.push(...customTextElements(slide.html));
      break;
    case 'chart': {
      add('headline', '見出し', slide.headline);
      add('annotation', '注釈', slide.annotation);
      const chart = charts?.find(c => c.id === slide.chartId);
      if (chart) entries.push(...chartElements(slide, chart));
      break;
    }
  }
  return [...entries, ...slideGroups(slide, charts)];
}

export function findSlideElement(slide: Slide, target: Pick<SlideElement, 'path' | 'value'>, charts?: Chart[]) {
  return slideElements(slide, charts).find((entry) => entry.path === target.path && entry.value === target.value);
}
