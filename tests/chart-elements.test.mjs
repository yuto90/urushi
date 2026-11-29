import assert from 'node:assert/strict';
import test from 'node:test';
import { parse, stringify } from 'yaml';
import { applyReply, canReplay, prepareEdit } from '../dist/ai/revision.js';
import { launchChromium } from '../dist/check/chromium.js';
import { chartElements, chartGroupContent, getSlideChart, replaceChartGroup } from '../dist/chart-elements.js';
import { renderDeckHtml } from '../dist/render/html.js';
import { validateDeck } from '../dist/schema/index.js';

const chart = {
  id: 'orders', unit: '件', bars: [{ label: '新規', value: 30 }, { label: '継続', value: 120 }],
  breakdown: { bar: '継続', items: [{ label: '月契約', value: 120 }] },
};
const slide = {
  type: 'chart', chartId: chart.id, title: '契約', headline: '受注件数',
  highlight: ['継続'], showBreakdown: true,
};
const deck = { meta: { title: '共有グラフ' }, charts: [chart], slides: [slide, slide, slide] };
const change = (source, path, before, after) => {
  const revision = { yaml: stringify(source), target: { kind: 'element', index: 1, path: 'chart.' + path, value: before } };
  prepareEdit(revision, '選択した要素を変更');
  return parse(applyReply(revision, stringify({ value: after })));
};

test('chart revisions validate visible scalar values and preserve shared data, adjacent milestones and references', () => {
  const revised = change(change(deck, 'bars[1].value', 120, 312.5), 'bars[1].label', '継続', '更新');
  assert.deepEqual(revised, { ...deck, slides: [slide, { ...slide, chartEdits: {
    'bars[1].value': 312.5, 'bars[1].label': '更新',
  } }, slide] });
  assert.ok(validateDeck(revised).ok);
  assert.ok(canReplay(revised, 1) && canReplay(revised, 2));
  assert.throws(() => change(revised, 'bars[1].value', 120, 400));
  assert.throws(() => change(revised, 'bars[1].label', '更新', '新規'));
  assert.throws(() => change(revised, 'unit', '件', 'とても長すぎる単位'));
  assert.throws(() => change(revised, 'bars[1].value', 312.5, -1));
  assert.throws(() => change(revised, 'bars[1].value', 312.5, '400'));
  const restored = change(change(revised, 'bars[1].label', '更新', '継続'), 'bars[1].value', 312.5, 120);
  assert.deepEqual(restored, deck);
  const hidden = { ...deck, slides: [slide, { ...slide, showBreakdown: false }] };
  assert.throws(() => change(hidden, 'breakdown.items[0].value', 120, 200));
  for (const chartEdits of [{ 'bars[2].value': 50 }, { 'nodes[0].label': '他' }, { unit: 80 }]) {
    assert.equal(validateDeck({ ...deck, slides: [{ ...slide, chartEdits }] }).ok, false);
  }
});

test('selecting a flow label or description edits just that milestone', () => {
  const flow = { kind: 'flow', id: 'work', nodes: [{ label: '着手', description: '準備する' }, { label: '確認' }] };
  const state = { type: 'chart', chartId: 'work', title: '工程', headline: '進め方', highlight: ['着手'] };
  const source = { meta: { title: '工程図' }, charts: [flow], slides: [state, state] };
  const updated = change(change(source, 'nodes[0].label', '着手', '準備'), 'nodes[0].description', '準備する', '計画を立てる');
  assert.ok(validateDeck(updated).ok);
  const fields = chartElements(updated.slides[1], flow);
  assert.deepEqual(fields.map(({ value }) => value), ['準備', '計画を立てる', '確認']);
  assert.deepEqual(updated.charts, [flow]);
  assert.deepEqual(updated.slides[0], state);
});

test('whole-chart replacement uses the displayed version, keeps highlights on reorder and supports further scalar edits', () => {
  const first = change(deck, 'bars[1].label', '継続', '更新');
  const current = getSlideChart(first.slides[1], chart);
  const replacement = { ...current, bars: [...current.bars].reverse(), unit: '千件' };
  const revised = replaceChartGroup(first.slides[1], chart, replacement);
  assert.deepEqual(revised.highlight, ['更新']);
  assert.equal(revised.showBreakdown, true);
  assert.equal(revised.chartEdits, undefined);
  assert.equal(revised.chartId, chart.id);
  assert.deepEqual(getSlideChart(revised, chart), replacement);
  const next = change({ ...deck, slides: [slide, revised, slide] }, 'bars[0].value', 120, 240);
  assert.ok(validateDeck(next).ok);
  assert.ok(canReplay(next, 1) && canReplay(next, 2));
  assert.deepEqual(next.charts, deck.charts);
  assert.deepEqual(next.slides[0], slide);
  assert.deepEqual(next.slides[2], slide);
  assert.equal(getSlideChart(next.slides[1], chart).bars[0].value, 240);
  assert.throws(() => replaceChartGroup(revised, chart, replacement));
  assert.throws(() => replaceChartGroup(revised, chart, { ...replacement, id: 'elsewhere' }));
  assert.throws(() => replaceChartGroup(revised, chart, { ...replacement, breakdown: { ...replacement.breakdown, bar: '不明' } }));
  const flow = { kind: 'flow', nodes: [{ label: '開始' }, { label: '完了' }] };
  const converted = replaceChartGroup(revised, chart, flow);
  assert.deepEqual(getSlideChart(converted, chart), { id: chart.id, ...flow });
  assert.equal(converted.highlight, undefined);
  assert.equal(converted.showBreakdown, undefined);
  assert.ok(validateDeck({ ...deck, slides: [converted] }).ok);
  assert.equal(validateDeck({ ...deck, slides: [{ ...converted, chartId: '不明' }] }).ok, false);
});

test('whole-chart presentation changes hit only the selected milestone and preserve scalar data edits', () => {
  const source = { ...slide, highlight: ['新規'], showBreakdown: false, chartEdits: { 'bars[1].label': '更新' } };
  const current = chartGroupContent(source, chart);
  const revised = replaceChartGroup(source, chart, { ...current, presentation: {
    headline: '更新が最多', annotation: '月契約が中心', highlight: ['更新'], showBreakdown: true,
  } });
  assert.deepEqual(revised, { ...source, headline: '更新が最多', annotation: '月契約が中心', highlight: ['継続'], showBreakdown: true });
  assert.ok(validateDeck({ ...deck, slides: [source, revised, source] }).ok);
  assert.deepEqual(chartGroupContent(revised, chart).presentation, {
    headline: '更新が最多', annotation: '月契約が中心', highlight: ['更新'], showBreakdown: true,
  });
  assert.equal(Object.hasOwn(revised, 'chartData'), false);
  const cleared = replaceChartGroup(revised, chart, { ...current, presentation: { annotation: null, highlight: [] } });
  assert.equal(cleared.annotation, undefined);
  assert.equal(cleared.highlight, undefined);
  assert.equal(cleared.headline, revised.headline);
  assert.equal(cleared.showBreakdown, true);
  const reordered = replaceChartGroup(revised, chart, { ...current, bars: [...current.bars].reverse(), presentation: { highlight: ['更新'] } });
  assert.deepEqual(reordered.highlight, ['更新']);
  assert.equal(reordered.chartData.bars[0].label, '更新');
  for (const presentation of [{ highlight: ['不明'] }, { highlight: ['更新', '更新'] },
    { headline: '長'.repeat(43) }, { annotation: '長'.repeat(51) }, { showBreakdown: 'yes' }, { notes: '別要素' }]) {
    assert.throws(() => replaceChartGroup(source, chart, { ...current, presentation }));
  }
  assert.throws(() => replaceChartGroup(source, chart, { ...current, breakdown: undefined, presentation: { showBreakdown: true } }));
  assert.throws(() => replaceChartGroup(source, chart, current));
});

test('presentation navigation and print resolve bar geometry, anchors and highlights for each milestone', async (t) => {
  const revised = change(change(deck, 'bars[1].value', 120, 15.5), 'bars[1].label', '継続', '更新');
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(renderDeckHtml(revised, []));
  const live = page.locator('.slide.active .shared-chart');
  const graph = await live.elementHandle();
  const activeBar = live.locator('.chart-bar').nth(1);
  for (const [index, label, value, height] of [[1, '更新', '15.5', 340 * 15.5 / 30], [2, '継続', '120', 340]]) {
    await page.evaluate((index) => window.__urushi.go(index), index);
    assert.equal(await activeBar.getAttribute('data-label'), label);
    assert.equal(await activeBar.locator('text').textContent(), value);
    assert.ok(Math.abs(Number(await activeBar.locator('rect').first().getAttribute('height')) - height) < 1e-8);
    assert.equal(await activeBar.evaluate(node => getComputedStyle(node).opacity), '1');
    assert.equal(await live.locator('.breakdown-title').textContent(), label + 'の内訳');
    assert.equal(await graph.evaluate(node => node === document.querySelector('.slide.active .shared-chart')), true);
  }
  await page.emulateMedia({ media: 'print' });
  const amounts = page.locator('.chart-host [data-check-path="chart.bars[1].value"]');
  await page.waitForFunction(() => document.querySelectorAll('.shared-chart').length === 3);
  assert.deepEqual(await amounts.allTextContents(), ['120', '15.5', '120']);
});
