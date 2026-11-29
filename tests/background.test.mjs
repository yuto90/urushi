import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse, stringify } from 'yaml';
import { fixExistingDeck, generateWithFixLoop } from '../dist/ai/loop.js';
import { validateDeck } from '../dist/schema/index.js';

const art = '<div style="position:absolute;inset:0;background:repeating-radial-gradient(ellipse at 90% 110%,#103b45 0 35px,#2e7785 36px 40px)"></div>';
const slide = { type: 'conclusion', title: '潮の観測', conclusion: '潮位の変化を記録する' };
const source = { version: 1, meta: { title: '潮汐' }, slides: [slide] };
function recordingProvider(...decks) {
  const requests = [];
  return { name: 'mock', model: 'fixture', requests, async complete(request) {
    requests.push(request);
    const reply = stringify(decks[requests.length - 1]);
    request.onText?.(reply);
    return reply;
  } };
}
const out = () => mkdtemp(join(tmpdir(), 'urushi-background-'));

test('legacy decks and declarative backgrounds validate, active or unpainted markup is rejected', () => {
  assert.deepEqual(validateDeck(source).deck, source);
  for (const background of [{ preset: 'grid' }, { html: art }]) {
    assert.deepEqual(validateDeck({ ...source, background }).deck.background, background);
  }
  for (const background of [{ preset: 'missing' }, { preset: 'ink', html: art }, { html: 'plain text' },
    { html: '<div></div>' }, { html: '<div style="background:navy" tabindex="0"></div>' },
    { html: '<div style="background:url(https://example.invalid/texture)"></div>' }, { html: '<style>body{color:red}</style>' }]) {
    assert.equal(validateDeck({ ...source, background }).ok, false);
  }
});

test('a standard background is attached locally to partial and final slides in one content call', async () => {
  const provider = recordingProvider({ ...source, slides: [slide, { ...slide, title: '次の観測' }] });
  const partials = [];
  const result = await generateWithFixLoop({ provider, background: 'grid', overview: '潮汐の観測', outDir: await out(),
    onPreview: (deck) => partials.push(deck.background) });
  assert.ok(result.ok); assert.equal(provider.requests.length, 1);
  assert.deepEqual(parse(await readFile(result.deckPath, 'utf8')).background, { preset: 'grid' });
  assert.deepEqual(partials, [{ preset: 'grid' }, { preset: 'grid' }]);
  assert.match(provider.requests[0].prompt, /grid/);
  assert.doesNotMatch(provider.requests[0].prompt, /(?:linear|radial)-gradient\(|<div style=/);
});

test('prompt-requested art is required even through the default entry and kept while repairing content', async () => {
  const provider = recordingProvider(source, { ...source, background: { html: art }, slides: [{ ...slide, title: '長'.repeat(50) }] }, source);
  const result = await generateWithFixLoop({ provider, overview: '潮汐の観測。背景に同心円の波を描いて', outDir: await out() });
  assert.ok(result.ok); assert.equal(provider.requests.length, 3);
  assert.ok(result.iterations[0].errors.some((err) => err.path.startsWith('background')));
  assert.ok(result.iterations[1].errors.some((err) => err.path === 'title'));
  assert.ok(!provider.requests[2].prompt.includes(art));
  assert.deepEqual(parse(await readFile(result.deckPath, 'utf8')).background, { html: art });
});

test('an unrelated whole-deck edit cannot replace the saved art, including in streamed previews', async () => {
  const dir = await out(), deckPath = join(dir, 'source.yaml');
  await writeFile(deckPath, stringify({ ...source, background: { html: art } }));
  const provider = recordingProvider({ ...source, background: { preset: 'ripple' }, slides: [{ ...slide, title: '新しい題名' }] });
  const partials = [];
  const result = await fixExistingDeck({ provider, overview: '資料全体のタイトルを短く', deckPath, outDir: dir, target: { kind: 'deck' },
    onPreview: (deck) => partials.push(deck.background) });
  assert.ok(result.ok); assert.equal(provider.requests.length, 1);
  assert.ok(!provider.requests[0].prompt.includes(art));
  assert.deepEqual(partials, [{ html: art }]);
  assert.deepEqual(parse(await readFile(result.deckPath, 'utf8')).background, { html: art });
});

test('a generator may finish its background after its slides without losing the preview', async () => {
  const provider = recordingProvider({ ...source, background: { html: art } });
  const partials = [];
  const result = await generateWithFixLoop({ provider, overview: '潮位観測', background: 'ai', outDir: await out(),
    onPreview: (deck) => partials.push(deck.background) });
  assert.ok(result.ok); assert.equal(provider.requests.length, 1);
  assert.deepEqual(partials, [{ html: art }]);
});

test('the thumbnail and standalone deck paint the shared HTML behind the content on every milestone', async (t) => {
  const { launchChromium } = await import('../dist/check/chromium.js');
  const { renderDeckHtml, renderThumbnail } = await import('../dist/render/html.js');
  const browser = await launchChromium(); t.after(() => browser.close());
  const deck = parse(await readFile('examples/annual-sales.yaml', 'utf8'));
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const clip = { x: 3, y: 3, width: 24, height: 24 };
  await page.setContent(renderThumbnail(deck, 0));
  const legacy = await page.screenshot({ clip });
  deck.background = { html: art };
  await page.setContent(renderThumbnail(deck, 1));
  const thumb = await page.screenshot({ clip });
  assert.notDeepEqual(thumb, legacy);
  const html = renderDeckHtml(deck, []);
  assert.equal((html.match(/data:image\/svg\+xml;base64/g) ?? []).length, 1);
  await page.goto('about:blank'); await page.setContent(html);
  for (let i = 0; i < deck.slides.length; i++) {
    const slide = page.locator(`.slide.active[data-slide="${i + 1}"]`);
    await slide.waitFor();
    assert.deepEqual(await page.screenshot({ clip }), thumb);
    assert.ok(await slide.locator('h1').evaluate((h) => {
      const r = h.getBoundingClientRect(); return h.contains(document.elementFromPoint(r.x + 4, r.y + 4));
    }));
    if (i + 1 < deck.slides.length) await page.mouse.click(930, 480);
  }
  await page.emulateMedia({ media: 'print' });
  assert.deepEqual(await page.locator('.slide').evaluateAll(slides =>
    slides.map(slide => getComputedStyle(slide).printColorAdjust)), deck.slides.map(() => 'exact'));
});

test('only a visual deck-wide request unlocks existing artwork', async () => {
  const { planBackground } = await import('../dist/ai/background.js');
  const base = { ...source, background: { html: art } };
  const target = { kind: 'deck' };
  for (const instruction of ['各社の創業背景を追加して', '背景の説明を短く', '研究の背景を2行で要約', '背景を変えずに見出しを直す', '「背景」を「経緯」に変更']) {
    assert.deepEqual(planBackground('auto', instruction, { base, target, instruction }), { kind: 'keep', value: base.background });
  }
  for (const request of ['背景が暗いので明るくしてください', '背景の波をもう少し細く']) {
    assert.equal(planBackground('auto', request, { base, target, instruction: request }).kind, 'ai');
  }
  assert.equal(planBackground('auto', '全ページに青い波紋を敷いて').kind, 'ai');
  const instruction = '研究の背景を説明し、背景には藍色の波を描く';
  assert.equal(planBackground('auto', instruction, { base, target, instruction }).kind, 'ai');
  assert.equal(planBackground('auto', instruction, { base, target: { kind: 'slide', index: 0 }, instruction }).kind, 'keep');
});

test('a background-only revision changes the artwork and keeps the mock deck content', async () => {
  const { MockProvider } = await import('../dist/ai/mock.js');
  const dir = await out(), deckPath = join(dir, 'source.yaml');
  await writeFile(deckPath, stringify({ ...source, background: { preset: 'grid' } }));
  const result = await fixExistingDeck({ provider: new MockProvider(), overview: '背景だけを波紋に変更',
    deckPath, outDir: dir, target: { kind: 'deck' }, maxIterations: 1 });
  assert.ok(result.ok);
  const { background, ...content } = parse(await readFile(result.deckPath, 'utf8'));
  assert.match(background.html, /gradient/);
  assert.deepEqual(content, source);
});

test('background revisions receive their own saved art and element revisions retain it locally', async () => {
  for (const original of [{ preset: 'grid' }, { html: art }]) {
    const dir = await out(), deckPath = join(dir, 'source.yaml');
    await writeFile(deckPath, stringify({ ...source, background: original }));
    const provider = recordingProvider({ ...source, background: { html: art.replace('#103b45', '#275661') } });
    const result = await fixExistingDeck({ provider, overview: '背景を少し明るくして', deckPath, outDir: dir, target: { kind: 'deck' } });
    assert.ok(result.ok);
    assert.deepEqual(provider.requests[0].edit.base.background, original);
    const sourceYaml = provider.requests[0].prompt.split('元の版:\n')[1].split('\n修正依頼:')[0];
    assert.deepEqual(parse(sourceYaml).background, original);
    const fieldProvider = recordingProvider({ value: '朝の潮位' });
    const fieldEdit = await fixExistingDeck({ provider: fieldProvider, overview: '見出しを変更', deckPath,
      outDir: await out(), target: { kind: 'element', index: 0, path: 'title', value: slide.title } });
    assert.ok(fieldEdit.ok);
    assert.equal(fieldProvider.requests[0].edit.base.background, undefined);
    assert.ok(!fieldProvider.requests[0].prompt.includes(original.html ?? 'grid'));
    assert.deepEqual(parse(await readFile(fieldEdit.deckPath, 'utf8')), {
      ...source, background: original, slides: [{ ...slide, title: '朝の潮位' }],
    });
  }
});
