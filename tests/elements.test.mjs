import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createEditorServer } from '../dist/server.js';
import { parse, stringify } from 'yaml';
import { parseFragment } from 'parse5';
import { applyReply, prepareEdit, targetSchema } from '../dist/ai/revision.js';
import { renderSlide } from '../dist/render/html.js';
import { previewInfo } from '../dist/server-jobs.js';
import { MockProvider } from '../dist/ai/mock.js';

const item = { title: '同じ見出し', description: '同じ説明' };
const slide = { type: 'list', title: '一覧', items: [item, item], animation: 'assemble', notes: '発表用' };
const yaml = stringify({ meta: { title: '一覧' }, slides: [slide, slide], extension: { keep: true } });
const target = { kind: 'element', index: 1, path: 'items[1].title', value: item.title };

test('mock score edits use the requested destination, ignoring slide numbers and the original score', async () => {
  const panel = { label: '比較', score: 80, points: ['項目'] };
  const comparison = { type: 'comparison', title: '案', left: panel, right: panel };
  const yaml = stringify({ meta: { title: '比較' }, slides: [comparison, comparison] });
  const revision = { yaml, target: { kind: 'element', index: 1, path: 'right.score', value: 80 } };
  const mock = new MockProvider();
  for (const instruction of ['80から90に変更', '2枚目のスコアを「90」に', '８０点から９０点へ', '90/100に変更', '「90」に変更（元は80）', '80/100 → 90/100']) {
    const reply = await mock.complete({ edit: prepareEdit(revision, instruction), prompt: '' });
    const result = parse(applyReply(revision, reply));
    assert.equal(result.slides[1].right.score, 90);
    assert.equal(result.slides[1].left.score, 80);
    assert.equal(result.slides[0].right.score, 80);
  }
});

test('an element revision replaces exactly one existing value, including in an aliased deck', () => {
  assert.ok(targetSchema.safeParse(target).success);
  const edit = prepareEdit({ yaml, target }, '短く');
  const fields = previewInfo('example', edit.base).slides[1].elements;
  assert.equal(fields.find((el) => el.path === target.path).value, target.value);
  const after = parse(applyReply({ yaml, target }, 'value: 短い見出し'));
  const expected = JSON.parse(JSON.stringify(parse(yaml)));
  expected.slides[1].items[1].title = '短い見出し';
  assert.deepEqual(after, expected);
});

test('the editable fields and the original value bound the target and provider reply', () => {
  for (const patch of [{ path: 'items[2].title' }, { path: 'title', value: '旧版の一覧' },
    { path: 'notes', value: '発表用' }, { path: 'animation', value: 'assemble' }, { path: 'items[0]' },
    { path: 'left.label' }, { index: 2 }]) {
    assert.throws(() => prepareEdit({ yaml, target: { ...target, ...patch } }, '修正'));
  }
  for (const reply of ['value: 42', 'value: [a, b]', 'value: 新\ntitle: 別の見出し', 'value: ""', 'value: 同じ見出し']) {
    assert.throws(() => applyReply({ yaml, target }, reply));
  }
});

test('editable fields match the rendered template paths across the example decks', async () => {
  for (const name of ['planning-proposal', 'custom-and-flow', 'annual-sales']) {
    const deck = parse(await readFile(`examples/${name}.yaml`, 'utf8'));
    const preview = previewInfo('example', deck);
    for (const [i, slide] of deck.slides.entries()) {
      const html = renderSlide(deck, slide, i, undefined, true);
      const paths = [...html.matchAll(/(?:data-check-path|data-urushi-custom-text)="([^"]+)"/g)].map((m) => m[1]);
      // The shared chart contains the annotation node even on milestones without a note.
      const visible = paths.filter((path) => path !== 'annotation' || slide.annotation !== undefined);
      assert.deepEqual(preview.slides[i].elements.filter(e => !e.group).map((e) => e.path).sort(), visible.sort(), slide.type);
    }
  }
  const deck = { meta: { title: '比較' }, slides: [{ type: 'comparison', title: '比較',
    left: { label: '左', points: ['候補'], score: 0 }, right: { label: '右', points: ['候補'], score: 0 } }] };
  const request = { yaml: stringify(deck), target: { kind: 'element', index: 0, path: 'right.score', value: 0 } };
  assert.throws(() => applyReply(request, 'value: "95"'));
  assert.throws(() => applyReply(request, 'value: 101'));
  const changed = parse(applyReply(request, 'value: 95'));
  deck.slides[0].right.score = 95;
  assert.deepEqual(changed, deck);
  const custom = { meta: { title: '既存の資料' }, slides: [{ type: 'custom', html: '<p>本文</p>' }] };
  assert.deepEqual(previewInfo('example', custom).slides[0].elements.filter(field => !field.group).map(field => field.value), ['本文']);
});

function markedAncestors(node, child, groups = []) {
  if (node.attrs?.some(attr => attr.name === 'data-check-path' && attr.value === child)) return groups;
  const group = node.attrs?.find(attr => attr.name === 'data-urushi-group')?.value;
  for (const descendant of node.childNodes ?? []) {
    const found = markedAncestors(descendant, child, group ? [...groups, group] : groups);
    if (found) return found;
  }
}

test('template sections contain the marked descendants and replace only their source fields', () => {
  const panel = { label: '候補', points: ['特徴'] };
  const cases = [
    [{ ...slide, takeaway: '残す' }, 'section.items', 'items[1].title', 'card.items[1]',
      { items: [item, { title: '新案' }] }],
    [{ type: 'process', title: '工程', steps: [item, item], outcome: '残す' },
      'section.steps', 'steps[0].title', 'card.steps[0]', { steps: [{ title: '着手' }, item] }],
    [{ type: 'comparison', title: '比較', left: panel, right: panel, verdict: '残す' },
      'section.comparison', 'left.label', 'card.left', { left: { ...panel, label: '改訂案' }, right: panel }],
    [{ type: 'causal', title: '因果', cause: '原因', mechanism: ['過程'], effect: '結果', implication: '残す' },
      'section.causal', 'effect', 'card.effect', { cause: '起点', mechanism: ['過程'], effect: '結果' }],
    [{ type: 'conclusion', title: '結論', conclusion: '提案', evidence: ['根拠'], callToAction: '検討する' },
      'section.conclusion', 'evidence[0]', undefined, { conclusion: '決定', evidence: ['根拠'] }],
  ];
  for (const [original, path, child, card, next] of cases) {
    const source = { meta: { title: '例' }, slides: [original, original] };
    const fields = previewInfo('example', source).slides[1].elements;
    const field = fields.find(el => el.path === path);
    assert.equal(field.group, 'section');
    const revision = { yaml: stringify(source), target: { kind: 'element', index: 1, path, value: field.value } };
    const markup = parseFragment(renderSlide(source, original, 1, undefined, true));
    assert.deepEqual(markedAncestors(markup, child), card ? [path, card] : [path]);
    prepareEdit(revision, '修正');
    const changed = parse(applyReply(revision, stringify({ value: next })));
    const expected = { ...original };
    for (const key of Object.keys(JSON.parse(field.value))) delete expected[key];
    assert.deepEqual(changed.slides, [original, { ...expected, ...next }]);
    const stale = { ...revision, yaml: stringify(changed) };
    assert.throws(() => prepareEdit(stale, '修正'));
    assert.throws(() => applyReply(stale, stringify({ value: next })));
    assert.throws(() => applyReply(revision, stringify({ value: { ...next, notes: '別の範囲' } })));
    assert.throws(() => applyReply(revision, stringify({ value: JSON.parse(field.value) })));
  }
});

test('a chart plot revision preserves presentation, shared data and other milestones', async () => {
  const source = parse(await readFile('examples/annual-sales.yaml', 'utf8'));
  const index = 2;
  const before = source.slides[index];
  const field = previewInfo('example', source).slides[index].elements.find(el => el.path === 'section.chartPlot');
  const markup = parseFragment(renderSlide(source, before, index, undefined, true));
  assert.deepEqual(markedAncestors(markup, 'chart.bars[0].value'), ['chart', 'section.chartPlot']);
  assert.deepEqual(markedAncestors(markup, 'headline'), ['chart']);
  const plot = JSON.parse(field.value);
  const revision = { yaml: stringify(source), target: { kind: 'element', index, path: field.path, value: field.value } };
  const next = { ...plot, bars: [...plot.bars].reverse() };
  const changed = parse(applyReply(revision, stringify({ value: next })));
  assert.deepEqual(changed, { ...source, slides: [...source.slides.slice(0, index), { ...before, chartData: next }] });
  assert.throws(() => prepareEdit({ ...revision, yaml: stringify(changed) }, '修正'));
  assert.throws(() => applyReply(revision, stringify({ value: { ...next, presentation: { headline: '別の範囲' } } })));
});

test('editing a custom slide title or a chart annotation preserves the authored HTML and shared artwork', async () => {
  for (const [name, index, path] of [['custom-and-flow', 1, 'title'], ['annual-sales', 2, 'annotation']]) {
    const yaml = await readFile(`examples/${name}.yaml`, 'utf8');
    const original = parse(yaml);
    const target = { kind: 'element', index, path, value: original.slides[index][path] };
    const revised = parse(applyReply({ yaml, target }, 'value: 次の一歩'));
    const expected = structuredClone(original);
    expected.slides[index][path] = '次の一歩';
    assert.deepEqual(revised, expected);
  }
});

test('an imported deck keeps its build-time animation catalog in the editor and download', async (t) => {
  const root = process.cwd();
  const temp = await mkdtemp(join(tmpdir(), 'urushi-animation-'));
  const component = await readFile('urushi.components/fade-rise.mjs', 'utf8');
  const source = await readFile('examples/product-review.yaml', 'utf8');
  process.chdir(temp);
  t.after(async () => { process.chdir(root); await rm(temp, { recursive: true, force: true }); });
  const server = await createEditorServer('mock');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = 'http://127.0.0.1:' + server.address().port;
  await mkdir('urushi.components');
  const file = 'urushi.components/test.mjs';
  await writeFile(file, component.replace('fade-rise', 'added-after-start'));
  const deck = parse(source);
  deck.slides[0].animation = 'added-after-start';
  const opened = await fetch(url + '/api/render', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ yaml: stringify(deck) }) });
  assert.equal(opened.status, 201);
  const { id } = await opened.json();
  await rm(file);
  for (const query of ['editor=1', 'download=1']) {
    const response = await fetch(url + '/api/jobs/' + id + '/html?' + query);
    assert.equal(response.status, 200);
    const html = await response.text();
    const catalog = JSON.parse(html.match(/window\.__URUSHI_ANIMATIONS__=(.*?);<\/script>/)[1]);
    assert.equal(catalog['added-after-start'].name, 'added-after-start');
  }
});
