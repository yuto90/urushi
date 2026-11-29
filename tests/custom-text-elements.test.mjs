import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFragment, defaultTreeAdapter as tree } from 'parse5';
import { annotateCustomText, customCardGroups, customTextElements, replaceCustomCard, replaceCustomText } from '../dist/custom-text-elements.js';

const marker = 'data-urushi-custom-text';

function markedText(source) {
  const found = [];
  function visit(node) {
    if (tree.isElementNode(node)) {
      const attr = node.attrs.find(({ name }) => name === marker);
      if (attr) found.push([attr.value, node.tagName, node.childNodes.map(child => child.value).join('').trim()]);
    }
    node.childNodes?.forEach(visit);
  }
  visit(parseFragment(annotateCustomText(source)));
  return found;
}

test('custom HTML edits address a single authored text node by path and decoded value', () => {
  const source = `<ARTICLE data-name='A &amp; B'>\r\n<p>A &amp; B</p><p>先頭 <b>&nbsp;A &amp; B&#32;</b> 末尾</p>\r\n</ARTICLE>`;
  const fields = customTextElements(source);
  assert.deepEqual(fields.map(({ value }) => value), ['A & B', '先頭', 'A & B', '末尾']);
  assert.deepEqual(markedText(source), [
    ['html.text[0]', 'p', 'A & B'], ['html.text[1]', 'span', '先頭'],
    ['html.text[2]', 'b', 'A & B'], ['html.text[3]', 'span', '末尾'],
  ]);
  const result = replaceCustomText(source, fields[2], '<追加> & 更新');
  assert.equal(result, source.replace('&nbsp;A &amp; B&#32;', '&nbsp;&lt;追加&gt; &amp; 更新&#32;'));
  assert.deepEqual(customTextElements(result).map(({ value }) => value), ['A & B', '先頭', '<追加> & 更新', '末尾']);
  assert.throws(() => replaceCustomText(result, fields[2], '古い値'));
  assert.throws(() => replaceCustomText(source, { ...fields[2], path: 'html' }, '別の値'));
});

test('controls, nonrendered content and animation-owned numbers do not claim picker paths', () => {
  const source = `<div ${marker}="html.text[0]" hidden>隠す</div><p aria-hidden="true">隠す</p>
    <style>.sample { color: red; }</style><script type="application/json">{"x":true}</script>
    <template><p>見本</p></template><button><b>送信</b></button><a href="#/3">次へ</a>
    <section style="display: none !important"><b>隠す</b></section><details><summary>開く</summary><p>説明</p></details>
    <label>入力<input></label><span contenteditable>入力</span><span role="button">切り替える</span>
    <p>売上 <b class="u-count" data-value="55">0</b> 件</p><svg><title>読上</title><text>合計</text></svg>`;
  assert.deepEqual(customTextElements(source).map(({ value }) => value), ['売上', '件', '合計']);
  assert.deepEqual(markedText(source), [['html.text[0]', 'span', '売上'], ['html.text[1]', 'span', '件'], ['html.text[2]', 'text', '合計']]);
});

test('plain fragment text is selectable and parser-recovered text cannot consume markup', () => {
  assert.deepEqual(markedText('2 < 3'), [['html.text[0]', 'span', '2 < 3']]);
  const source = '<table>A<tr><td>中身</td></tr>B</table>';
  const fields = customTextElements(source);
  assert.deepEqual(fields.map(({ value }) => value), ['中身']);
  assert.equal(replaceCustomText(source, fields[0], '変化'), '<table>A<tr><td>変化</td></tr>B</table>');
});

test('card revisions validate the nearest card and replace only its own visible text fields', () => {
  const source = `<div data-urushi-group="html.card[9]">先</div><article class='u-card' style='color:red'>\r\n<h2>見出し</h2>
    <p>詳細 &amp; 注記</p><article class="card"><h3>見出し</h3></article>
    <button>開く</button><small>末尾</small></article><div class="card">同じ</div>`;
  const groups = customCardGroups(source);
  const members = groups.map(({ value }) => JSON.parse(value));
  assert.deepEqual(members, [
    { 'html.text[1]': '見出し', 'html.text[2]': '詳細 & 注記', 'html.text[4]': '末尾' },
    { 'html.text[3]': '見出し' }, { 'html.text[5]': '同じ' },
  ]);
  const editor = annotateCustomText(source);
  assert.equal((editor.match(/data-urushi-group=/g) ?? []).length, 3);
  assert.doesNotMatch(editor, /html\.card\[9\]/);
  const next = { ...members[0], 'html.text[1]': '変更 & 更新', 'html.text[4]': '<末尾>' };
  const changed = replaceCustomCard(source, groups[0], JSON.stringify(next));
  assert.equal(changed, source.replace('<h2>見出し</h2>', '<h2>変更 &amp; 更新</h2>').replace('<small>末尾</small>', '<small>&lt;末尾&gt;</small>'));
  assert.throws(() => replaceCustomCard(changed, groups[0], groups[0].value));
  assert.throws(() => replaceCustomCard(source, groups[0], JSON.stringify(members[0], null, 2)));
  for (const invalid of [members[1], { ...members[0], 'html.text[3]': '外側' }, { ...members[0], 'html.text[2]': {} }, []]) {
    assert.throws(() => replaceCustomCard(source, groups[0], JSON.stringify(invalid)));
  }
});

test('monthly metric cards keep numeric animation and scriptless print in sync with a scoped group edit', async () => {
  const { numericSlideHtml } = await import('../dist/render/numeric-slide.js');
  const { builtInAnimations } = await import('../dist/animations/index.js');
  const card = (title, count, percent) => `<section class='u-card' style="padding:var(--urushi-space-4)"><h2>${title}</h2><p><span class="u-count" data-value="${count}">0</span><small>件</small></p><div class="metric-track"><span class="u-bar" data-value="${percent}"></span></div></section>`;
  const siblings = [card('発行の相談合計', 64, 100), card('管理者からの依頼', 44, 68.75), card('利用者からの依頼', 20, 31.25)];
  const source = `<div>${siblings.join('\n')}</div>`;
  const selected = customCardGroups(source)[1];
  const fields = JSON.parse(selected.value);
  assert.deepEqual(fields, { 'html.text[2]': '管理者からの依頼', 'html.text[3]': '件', 'count[0]': 44, 'bar[0]': 68.75 });
  const next = { ...fields, 'count[0]': 48, 'bar[0]': 75, emphasis: true };
  const changed = replaceCustomCard(source, selected, JSON.stringify(next));
  assert.equal(changed, source.replace(siblings[1], siblings[1].replace("class='u-card'", "class='u-card u-emphasis'")
    .replace('data-value="44">0', 'data-value="48">48').replace('data-value="68.75"', 'data-value="75"')));
  const rendered = numericSlideHtml({ type: 'custom', html: changed, animation: 'bar-grow' }, builtInAnimations);
  assert.match(rendered, /class="u-count" data-value="48">48</);
  assert.match(rendered, /class="u-bar" data-value="75" style="--bar-value:75%[^"]*width:var\(--bar-value\)/);
  assert.deepEqual(JSON.parse(customCardGroups(changed)[1].value), next);
  assert.throws(() => replaceCustomCard(source, selected, JSON.stringify({ ...fields, 'bar[0]': 134 })));
  assert.throws(() => replaceCustomCard(source, selected, JSON.stringify({ ...fields, 'count[0]': '<b>48</b>' })));
  assert.throws(() => replaceCustomCard(source, selected, JSON.stringify({ ...fields, emphasis: 'red' })));
});

test('numeric-only cards expose just their active authored metric attributes', () => {
  const html = `<article><span CLASS=u-count DATA-VALUE = '7'> 0 </span>
    <span class=u-bar data-value=10></span><span class=u-bar style="--bar-value:80%" data-value=3></span>
    <button><span class=u-count data-value=2>0</span></button><span hidden class=u-count data-value=10>0</span></article>`;
  assert.deepEqual(customTextElements(html), []);
  const [card] = customCardGroups(html);
  assert.deepEqual(JSON.parse(card.value), { 'count[0]': 7, 'bar[0]': 10 });
  assert.match(annotateCustomText(html), /data-urushi-group="html\.card\[0\]"/);
  const changed = replaceCustomCard(html, card, JSON.stringify({ 'count[0]': 0, 'bar[0]': 0, emphasis: true }));
  assert.equal(changed, html.replace('<article>', '<article class="u-emphasis">').replace("DATA-VALUE = '7'", "DATA-VALUE = '0'").replace('class=u-bar data-value=10', 'class=u-bar data-value=0'));
  const [updated] = customCardGroups(changed);
  assert.equal(replaceCustomCard(changed, updated, JSON.stringify({ ...JSON.parse(updated.value), emphasis: false })),
    changed.replace('class="u-emphasis"', 'class=""'));
});
