import { z } from 'zod';
import { chartLabels, chartSchema, chartState, validChartReferences, type Chart } from './schema/chart.js';
import type { Slide } from './schema/deck.js';
import type { SlideElement } from './slide-elements.js';

type Milestone = Extract<Slide, { type: 'chart' }>;
type ChartEdits = NonNullable<Milestone['chartEdits']>;

function fields(chart: Chart, showBreakdown: boolean) {
  const entries: SlideElement[] = [];
  const add = (path: string, label: string, value?: string | number) => {
    if (value !== undefined && value !== '') entries.push({ path: 'chart.' + path, label, value });
  };
  if (chart.kind === 'flow') {
    chart.nodes.forEach((node, i) => {
      add(`nodes[${i}].label`, `工程${i + 1}の名前`, node.label);
      add(`nodes[${i}].description`, `「${node.label}」の説明`, node.description);
    });
  } else {
    add('unit', 'グラフの単位', chart.unit);
    chart.bars.forEach((bar, i) => {
      add(`bars[${i}].label`, `棒${i + 1}の名前`, bar.label);
      add(`bars[${i}].value`, `「${bar.label}」の値`, bar.value);
    });
    if (showBreakdown) chart.breakdown?.items.forEach((item, i) => {
      add(`breakdown.items[${i}].label`, `内訳${i + 1}の名前`, item.label);
      add(`breakdown.items[${i}].value`, `「${item.label}」の内訳値`, item.value);
    });
  }
  return entries;
}

// A milestone keeps references in shared-chart coordinates. Renaming one displayed label
// also updates the breakdown caption, while the original name still identifies its highlight.
function resolvedChart(chart: Chart, edits?: ChartEdits): Chart {
  if (!edits) return chart;
  function edited<T extends string | number | undefined>(path: string, value: T): T {
    return (edits![path] ?? value) as T;
  }
  if (chart.kind === 'flow') return { ...chart, nodes: chart.nodes.map((node, i) => ({
    ...node,
    label: edited(`nodes[${i}].label`, node.label),
    description: edited(`nodes[${i}].description`, node.description),
  })) };
  const amounts = (prefix: string, items: typeof chart.bars) => items.map((item, i) => ({
    label: edited(`${prefix}[${i}].label`, item.label), value: edited(`${prefix}[${i}].value`, item.value),
  }));
  const bars = amounts('bars', chart.bars);
  const anchor = chart.bars.findIndex((bar) => bar.label === chart.breakdown?.bar);
  return {
    ...chart, bars, unit: edited('unit', chart.unit),
    breakdown: chart.breakdown && {
      bar: bars[anchor]?.label ?? chart.breakdown.bar, items: amounts('breakdown.items', chart.breakdown.items),
    },
  };
}

export function validChartEdits(chart: Chart, edits: ChartEdits) {
  const allowed = new Map(fields(chart, true).map(({ path, value }) => [path.slice('chart.'.length), typeof value]));
  if (Object.entries(edits).some(([path, value]) => typeof value !== allowed.get(path))) return false;
  const resolved = resolvedChart(chart, edits);
  return chartSchema.safeParse(resolved).success && validChartReferences(resolved);
}

export function getSlideChart(slide: Milestone, shared: Chart): Chart {
  return resolvedChart(slide.chartData ?? shared, slide.chartEdits);
}

export function chartElements(slide: Milestone, chart: Chart) {
  return fields(getSlideChart(slide, chart), !!slide.showBreakdown);
}

export function replaceChartElement(slide: Milestone, shared: Chart, target: Pick<SlideElement, 'path' | 'value'>, value: string | number): Milestone {
  const chart = slide.chartData ?? shared;
  const original = fields(chart, !!slide.showBreakdown).find((field) => field.path === target.path);
  const key = target.path.slice('chart.'.length);
  const current = slide.chartEdits?.[key] ?? original?.value;
  if (!original || current !== target.value) throw new Error('選択したグラフ要素と修正元の版が一致しません');
  if (value === current || typeof value !== typeof current || (typeof value === 'string' && !value.trim())) {
    throw new Error('グラフ要素には元と同じ型の新しい値を指定してください');
  }
  const { chartEdits, ...rest } = slide;
  const edits = { ...chartEdits };
  if (value === original.value) delete edits[key];
  else edits[key] = value;
  if (!validChartEdits(chart, edits)) throw new Error('グラフ要素の文字数、数値または項目名を確認してください');
  return Object.keys(edits).length ? { ...rest, chartEdits: edits } : rest;
}

// Parsing gives canonical key ordering. The optional bar kind and an explicit "bar"
// denote the same diagram, including on decks imported from an older version.
function chartContent(chart: Chart) {
  return JSON.stringify(chartSchema.parse({ ...chart, kind: chart.kind ?? 'bar' }));
}

export function chartGroupContent(slide: Milestone, shared: Chart) {
  const current = chartSchema.parse(getSlideChart(slide, shared));
  const keys = chartLabels(slide.chartData ?? shared);
  const names = chartLabels(current);
  const highlight = (slide.highlight ?? []).map((key) => names[keys.indexOf(key)]);
  return { ...current, presentation: {
    headline: slide.headline, annotation: slide.annotation ?? null,
    highlight: [...new Set(highlight)], showBreakdown: slide.showBreakdown ?? false,
  } };
}

const presentationEditSchema = z.strictObject({
  headline: chartState.headline.optional(),
  annotation: chartState.annotation.nullable(),
  highlight: chartState.highlight,
  showBreakdown: chartState.showBreakdown,
}).optional();

export function replaceChartGroup(slide: Milestone, shared: Chart, replacement: unknown): Milestone {
  if (!replacement || typeof replacement !== 'object' || Array.isArray(replacement)) {
    throw new Error('グラフ全体のデータを指定してください');
  }
  const { presentation, ...data } = replacement as Record<string, unknown>;
  const changes = presentationEditSchema.parse(presentation);
  const next = chartSchema.parse({ id: slide.chartId, ...data });
  if (next.id !== slide.chartId || !validChartReferences(next)) throw new Error('グラフID・項目名・内訳を確認してください');
  const current = chartGroupContent(slide, shared);
  const before = chartLabels(current);
  const after = chartLabels(next);
  const dataChanged = chartContent(current) !== chartContent(next);
  const result = { ...slide };
  if (dataChanged) {
    delete result.chartEdits;
    if (chartContent(next) === chartContent(shared)) delete result.chartData;
    else result.chartData = next;
  }

  const old = current.presentation;
  const requested = changes?.highlight ?? old.highlight;
  if (new Set(requested).size !== requested.length) throw new Error('強調する項目が重複しています');
  const highlighted = requested.flatMap((name) => {
    if (after.includes(name)) return [name];
    const i = before.indexOf(name);
    // A retained name follows its category through reorders. An in-place rename
    // can be matched when the old and new labels do not appear elsewhere.
    if (i >= 0 && before.length === after.length && (current.kind ?? 'bar') === (next.kind ?? 'bar') && !before.includes(after[i])) {
      return [after[i]];
    }
    if (changes?.highlight !== undefined) throw new Error('強調する項目がグラフにありません');
    return [];
  });
  if (new Set(highlighted).size !== highlighted.length) throw new Error('強調する項目が重複しています');
  if (dataChanged || JSON.stringify(highlighted) !== JSON.stringify(old.highlight)) {
    // Scalar label overrides leave the stored highlight in shared-chart coordinates.
    const keys = chartLabels(result.chartData ?? shared);
    if (highlighted.length) result.highlight = highlighted.map((name) => keys[after.indexOf(name)]);
    else delete result.highlight;
  }

  const hasBreakdown = next.kind !== 'flow' && !!next.breakdown;
  if (changes?.showBreakdown && !hasBreakdown) throw new Error('表示する内訳がありません');
  if (changes?.showBreakdown !== undefined && changes.showBreakdown !== old.showBreakdown) {
    result.showBreakdown = changes.showBreakdown;
  } else if (!hasBreakdown && result.showBreakdown) delete result.showBreakdown;
  if (changes?.headline !== undefined) result.headline = changes.headline;
  if (changes?.annotation === null) delete result.annotation;
  else if (changes?.annotation !== undefined) result.annotation = changes.annotation;
  if (!dataChanged && JSON.stringify(chartGroupContent(result, shared).presentation) === JSON.stringify(old)) {
    throw new Error('元のグラフと同じです');
  }
  return result;
}
