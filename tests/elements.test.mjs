import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { parse, stringify } from 'yaml';
import { applyReply, prepareEdit, targetSchema } from '../dist/ai/revision.js';
import { renderSlide } from '../dist/render/html.js';
import { previewInfo } from '../dist/server-jobs.js';

const item = { title: '同じ見出し', description: '同じ説明' };
const slide = { type: 'list', title: '一覧', items: [item, item], animation: 'assemble', notes: '発表用' };
const yaml = stringify({ meta: { title: '一覧' }, slides: [slide, slide], extension: { keep: true } });
const target = { kind: 'element', index: 1, path: 'items[1].title', value: item.title };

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
      const paths = [...renderSlide(deck, slide, i).matchAll(/data-check-path="([^"]+)"/g)].map((m) => m[1]);
      // The shared chart contains the annotation node even on milestones without a note.
      const visible = paths.filter((path) => path !== 'annotation' || slide.annotation !== undefined);
      assert.deepEqual(preview.slides[i].elements.map((e) => e.path).sort(), visible.sort(), slide.type);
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
  assert.deepEqual(previewInfo('example', custom).slides[0].elements, []);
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
