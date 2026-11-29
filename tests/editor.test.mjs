import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse, stringify } from 'yaml';
import { launchChromium } from '../dist/check/chromium.js';

async function localApi(t) {
  if (process.env.URUSHI_TEST_URL) return process.env.URUSHI_TEST_URL;
  const child = spawn(process.execPath, ['dist/cli.js', 'serve', '--port', '0', '--provider', 'mock'], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
    try { await exited; } finally { clearTimeout(timer); }
  });
  const [start] = await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error('Server failed to start'); })]);
  return start.toString().match(/http:\/\/localhost:(\d+)/)[0].replace('localhost', '127.0.0.1');
}

function observeReplay() {
  window.streamPaints = [];
  const firstPaint = new Promise(resolve => window.addEventListener('message', (event) => {
    if (event.data?.type !== 'test:paint' || event.source !== document.querySelector('.stream-frame')?.contentWindow) return;
    window.streamPaints.push({ ...event.data, duringGeneration: !!document.querySelector('.progress') });
    resolve();
  }));
  // Give the first real preview a chance to paint even when localhost delivers the SSE backlog in one burst.
  window.EventSource = class extends EventSource {
    set onmessage(receive) {
      let delivered = Promise.resolve();
      super.onmessage = event => {
        delivered = delivered.then(() => {
          receive.call(this, event);
          if (JSON.parse(event.data).type === 'preview') return firstPaint;
        });
      };
    }
  };
  window.addEventListener('message', (event) => {
    if (event.data?.type === 'urushi:partial') {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const slide = document.querySelector('.slide.active');
        if (slide) parent.postMessage({ type: 'test:paint', title: slide.querySelector('h1')?.textContent, background: slide.dataset.background,
          position: document.querySelector('.deck-footer')?.textContent }, '*');
      }));
    }
  });
  window.addEventListener('message', (e) => {
    if (e.data?.type !== 'urushi:replay') return;
    queueMicrotask(() => {
      const chart = document.querySelector('.slide.active .shared-chart');
      if (chart) window.replayStart = {
        headline: chart.querySelector('h1').textContent,
        opacity: [...chart.querySelectorAll('.chart-bar')].map((bar) => getComputedStyle(bar).opacity),
        values: [...chart.querySelectorAll('.chart-bar')].map((bar) => bar.dataset.value),
      };
    });
  });
}

test('edit, compare, present, restore, export and resume through the editor', { timeout: 240000 }, async (t) => {
  const base = await localApi(t);
  const evidence = process.env.URUSHI_EVIDENCE;
  const files = evidence ? resolve(evidence) : await mkdtemp(join(tmpdir(), 'urushi-editor-'));
  await mkdir(files, { recursive: true });
  const browser = await launchChromium();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(observeReplay);
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  const events = [];
  cdp.on('Network.eventSourceMessageReceived', (e) => events.push(JSON.parse(e.data)));
  const shot = async (name) => { if (evidence) await page.screenshot({ path: join(files, name + '.png') }); };
  const frame = () => page.frameLocator('.deck-frame');
  const active = () => frame().locator('.slide.active');
  const thumb = (n) => page.locator('.thumb').nth(n - 1);
  const headline = async (expected) => {
    await active().locator('.chart-headline').filter({ hasText: expected }).waitFor();
  };
  const version = async (n, target = page) => {
    await target.waitForFunction((v) => document.querySelector('[aria-label="表示する版"]')?.value === String(v), n, { timeout: 60000 });
  };
  const submit = async (instruction, n) => {
    const field = page.getByRole('textbox', { name: '修正の依頼' });
    await field.fill(instruction); await field.press('Enter'); await version(n);
  };
  await page.goto(base);
  assert.equal(await page.getByRole('heading', { name: '最近の資料' }).count(), 0);
  await page.getByRole('button', { name: '年間売上を3つの節目で' }).click();
  const intro = page.getByRole('textbox', { name: '資料の要望' });
  await intro.press('Shift+Enter');
  assert.equal(await intro.inputValue(), '年間売上を3つの節目で\n');
  await page.getByLabel('生成モデル').selectOption('mock');
  await page.getByRole('radio', { name: '青図' }).check();
  await shot('home');
  // The fast mock can finish early milestones while a cold sandbox is still loading.
  await page.route('**/api/generate', async route => {
    await page.frameLocator('.stream-frame').locator('.urushi-deck').waitFor({ state: 'attached' });
    await route.continue();
  }, { times: 1 });
  await intro.press('Enter');
  await page.waitForFunction(() => window.streamPaints.some((paint) =>
    paint.title === '今年の売上はどう伸びたか' && paint.position === '1 / 1' && paint.background === 'grid' && paint.duringGeneration),
  undefined, { timeout: 60000 });
  await shot('stream');
  await version(1);
  const paints = await page.evaluate(() => window.streamPaints);
  assert.deepEqual(events.filter((e) => e.type === 'preview' && e.background).map((e) => e.background), [{ preset: 'grid' }]);
  await headline('今年の売上はどう伸びたか');
  assert.deepEqual(events.filter((e) => e.type === 'preview').map((e) => e.preview.slides.length), [1,2,3]);
  assert.deepEqual(events.filter((e) => e.type === 'phase').map((e) => e.phase), ['yaml','build','check']);

  // Hold the actual node while using presentation keys. Endpoint seeking via the filmstrip
  // must produce the same opacity, heading and data as the end of the timed transition.
  const graph = await active().locator('.shared-chart').elementHandle();
  const barState = () => active().locator('.chart-bar').evaluateAll((bars) => bars.map((bar) => [bar.dataset.value, getComputedStyle(bar).opacity]));
  const assertIdentity = () => graph.evaluate((node) => node === document.querySelector('.slide.active .shared-chart')).then((same) => assert.ok(same));
  await active().locator('.chart-headline').click({ position: { x: 10, y: 10 } });
  await page.keyboard.press('ArrowRight');
  await headline('成長は下半期に集中');
  const half = await barState();
  assert.deepEqual(half.map(([,a]) => a), [...Array(6).fill('0.28'), ...Array(6).fill('1')]);
  await assertIdentity();
  await page.getByRole('button', { name: '全画面で発表' }).click();
  await page.waitForFunction(() => document.fullscreenElement?.matches('.deck-frame'));
  await active().getByRole('button').first().waitFor({ state: 'detached' });
  await page.keyboard.press('ArrowRight');
  await active().locator('.chart-annotation').filter({ hasText: '法人契約が増加' }).waitFor();
  await assertIdentity();
  await page.keyboard.press('ArrowLeft'); await headline('成長は下半期に集中');
  await page.evaluate(() => document.exitFullscreen());
  await thumb(1).click(); await headline('今年の売上はどう伸びたか');
  await thumb(2).click(); await headline('成長は下半期に集中');
  assert.deepEqual(await barState(), half); await assertIdentity();

  await page.getByRole('button', { name: 'この区間を修正' }).click();
  assert.match(await page.locator('.scope').innerText(), /年間売上 → 下半期の切り替え/);
  await page.getByRole('textbox', { name: '修正の依頼' }).fill('グラフは残して、見出しをもう少し遅く出して');
  await shot('target');
  await page.getByRole('button', { name: '送信' }).click(); await version(2);
  async function replay(before) {
    const previous = await page.locator('.deck-frame').getAttribute('src');
    await page.getByRole('button', { name: before ? '変更前 v1' : '変更後 v2' }).click();
    await page.waitForFunction(old => {
      const frame = document.querySelector('.deck-frame');
      return frame && frame.src !== old;
    }, previous);
    await headline('成長は下半期に集中');
    // The frame recorded the starting state when the replay message arrived.
    return active().evaluate(() => window.replayStart);
  }
  const before = await replay(true);
  const after = await replay(false);
  assert.deepEqual(before, after);
  assert.equal(after.headline, '今年の売上はどう伸びたか');
  assert.deepEqual(after.opacity, Array(12).fill('1'));
  await shot('compare');

  await thumb(3).click(); await page.getByRole('button', { name: 'この1枚を修正' }).click();
  assert.match(await page.locator('.scope').innerText(), /対象：3枚目/);
  await submit('見出しを「法人向けの伸び」に変更', 3);
  await headline('法人向けの伸び');
  await page.getByRole('button', { name: 'この1枚を修正' }).click(); await page.locator('.scope').click();
  await submit('資料全体のタイトルを「年度レビュー」に変更', 4);
  await page.getByRole('button', { name: 'v2 を表示', exact: true }).click(); await version(2);
  await headline('成長は下半期に集中');
  const draft = page.getByRole('textbox', { name: '修正の依頼' });
  await page.getByRole('button', { name: 'この区間を修正' }).click();
  await draft.fill('見出しの前にグラフを強調');
  await page.getByRole('button', { name: 'v3 を表示', exact: true }).click(); await version(3);
  await headline('法人向けの伸び');
  assert.equal(await draft.inputValue(), '');
  await page.getByRole('button', { name: 'この1枚を修正' }).click();
  await draft.fill('契約の内訳を確認');
  await page.getByLabel('表示する版').selectOption('2'); await version(2);
  assert.equal(await draft.inputValue(), '見出しの前にグラフを強調');
  assert.match(await page.locator('.scope').innerText(), /年間売上 → 下半期の切り替え/);
  await page.getByRole('button', { name: 'v3 を表示', exact: true }).click(); await version(3);
  assert.equal(await draft.inputValue(), '契約の内訳を確認');
  assert.match(await page.locator('.scope').innerText(), /対象：3枚目/);
  await page.getByLabel('表示する版').selectOption('1'); await version(1);
  await thumb(3).click();
  await headline('10月の成長を支えた契約');
  await shot('history');
  await draft.fill('元の版で検討中の依頼');
  await page.getByRole('button', { name: 'この版を復元' }).click(); await version(5);
  assert.equal(await draft.inputValue(), '');
  await page.getByLabel('表示する版').selectOption('1'); await version(1);
  assert.equal(await draft.inputValue(), '元の版で検討中の依頼');
  await page.getByLabel('表示する版').selectOption('5'); await version(5);

  async function download(label, file) {
    await page.getByLabel('書き出し', { exact: true }).click();
    const [downloaded] = await Promise.all([
      page.waitForEvent('download', { timeout: 90000 }),
      page.getByRole('button', { name: label, exact: true }).click(),
    ]); await downloaded.saveAs(join(files, file));
    assert.equal(await downloaded.failure(), null);
    assert.equal(downloaded.suggestedFilename(), `年間売上レポート-v5.${file.split('.').at(-1)}`);
  }
  for (const [label,file] of [['単体 HTML','deck.html'],['PDF','deck.pdf'],['PowerPoint（PPTX）','deck.pptx'],['バックアップ JSON','backup.json']]) {
    await download(label, file);
  }
  const backup = JSON.parse(await readFile(join(files, 'backup.json'), 'utf8'));
  assert.equal(backup.versions.length, 5); assert.equal(backup.messages.length, 9);
  const [a,b,c,d,r] = backup.versions.map((v) => parse(v.yaml));
  assert.deepEqual(r,a); assert.equal(backup.versions[0].yaml, backup.versions[4].yaml);
  assert.deepEqual(a.background, { preset: 'grid' });
  assert.deepEqual(d.background, a.background);
  const timing = b.slides[1].transition;
  assert.ok(timing.headlineDelay > a.slides[1].transition.headlineDelay);
  const patched = structuredClone(a); patched.slides[1].transition = timing;
  assert.deepEqual(patched, b);
  assert.deepEqual(c.slides.slice(0,2), b.slides.slice(0,2)); assert.deepEqual(c.charts,b.charts);
  assert.equal(c.slides[2].headline,'法人向けの伸び'); assert.equal(d.meta.title,'年度レビュー');
  assert.deepEqual(d.slides[2], c.slides[2]); assert.equal(d.slides[0].headline,'年度レビュー');

  await page.getByRole('button', { name: '新規作成' }).click();
  assert.equal(await page.getByRole('radio', { name: '自動' }).isChecked(), true);
  await page.locator('.recent button').first().click(); await version(5);
  await page.getByLabel('表示する版').selectOption('1'); await version(1);
  assert.equal(await draft.inputValue(), '元の版で検討中の依頼');

  await page.reload();
  await page.getByRole('heading', { name: '最近の資料' }).waitFor();
  await page.locator('.recent button').first().click(); await version(5);
  assert.equal(await page.locator('.message').count(), backup.messages.length);
  await headline('今年の売上はどう伸びたか');
  const fresh = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const imported = await fresh.newPage(); await imported.goto(base);
  await imported.locator('input[type=file]').setInputFiles(join(files,'backup.json'));
  await version(5, imported);
  for (const n of [2,3,4,1]) {
    await imported.getByLabel('表示する版').selectOption(String(n)); await version(n, imported);
    assert.equal(await imported.locator('.thumb').count(), 3);
  }
  const restored = await imported.evaluate(async () => {
    const req = indexedDB.open('urushi-editor');
    const db = await new Promise((resolve) => req.onsuccess = () => resolve(req.result));
    const all = db.transaction('projects').objectStore('projects').getAll();
    return new Promise((resolve) => all.onsuccess = () => resolve(all.result[0]));
  });
  assert.deepEqual(restored.messages, backup.messages); assert.deepEqual(restored.versions, backup.versions);
  await fresh.close();

  const offline = await context.newPage();
  await offline.route(/^https?:/, (route) => route.abort());
  await offline.goto(pathToFileURL(join(files, 'deck.html')).href);
  assert.equal(await offline.locator('.slide[data-background=grid]').count(), 3);
  const node = await offline.locator('.slide.active .shared-chart').elementHandle();
  for (const [key,heading] of [['ArrowRight','成長は下半期に集中'],['ArrowRight','10月の成長を支えた契約'],['ArrowLeft','成長は下半期に集中']]) {
    await offline.keyboard.press(key);
    await offline.locator('.slide.active .chart-headline').filter({ hasText: heading }).waitFor();
    assert.ok(await node.evaluate((el) => el === document.querySelector('.slide.active .shared-chart')));
    if (heading.startsWith('10月')) {
      await offline.waitForFunction(() => getComputedStyle(document.querySelector('.slide.active .chart-annotation')).opacity === '1');
      assert.match(await offline.locator('.slide.active .chart-breakdown').textContent(), /法人契約68個人契約28/);
      assert.equal(await offline.locator('.slide.active .chart-annotation').innerText(), '法人契約が増加');
      await offline.waitForTimeout(300);
      assert.match(await offline.locator('.slide.active .chart-header').innerText(), /10月/);
    }
  }
  if (evidence) await writeFile(join(files,'mock.json'), JSON.stringify({
    stream: events.filter((e) => e.type === 'preview').slice(0,3).map((e) => e.preview.slides.length),
    paints,
    versions: backup.versions.length, messages: backup.messages.length,
    headlineDelay: [a.slides[1].transition.headlineDelay, timing.headlineDelay],
    sameReplayStart: before, browser: browser.version(),
  }, null, 2));
  assert.deepEqual(errors, []);
});

test('reopening recent projects keeps the new outline and resumes each scoped request', async (t) => {
  const base = await localApi(t);
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(base);
  const draft = page.getByRole('textbox', { name: '修正の依頼' });
  const outline = page.getByRole('textbox', { name: '資料の要望' });
  const home = page.getByRole('button', { name: 'Urushi ホーム' });
  const recent = page.locator('.recent');
  const slide = page.frameLocator('.deck-frame').locator('.slide.active');

  await page.locator('input[type=file]').setInputFiles(resolve('docs/qa/bar-chart-labels/support-review.json'));
  await page.locator('.thumb').nth(2).click();
  await page.getByRole('button', { name: 'この1枚を修正' }).click();
  await draft.fill('請求書の問い合わせ件数を強調');
  await home.click();

  await page.getByRole('button', { name: '年間売上を3つの節目で' }).click();
  await page.getByRole('textbox', { name: '資料の要望' }).press('Enter');
  await page.getByLabel('表示する版').waitFor();
  await page.locator('.thumb').nth(1).click();
  await page.getByRole('button', { name: 'この区間を修正' }).click();
  await draft.fill('下半期の棒を少し遅く強調');
  await home.click();
  assert.equal(await outline.inputValue(), '');
  await outline.fill('会議資料を作る前に月報と年間売上を確認する');
  await page.getByRole('radio', { name: '波紋' }).check();

  const upload = page.getByLabel('バックアップを読み込む');
  await upload.setInputFiles({ name: 'truncated.json', mimeType: 'application/json', buffer: Buffer.from('{"format":') });
  const alert = page.getByRole('alert');
  await alert.waitFor();
  assert.match(await alert.innerText(), /JSON を読み取れ.*バックアップ JSON/);
  await upload.setInputFiles(resolve('schema/deck.schema.json'));
  await alert.filter({ hasText: /「書き出し」.*「バックアップ JSON」/ }).waitFor();
  assert.equal(await outline.inputValue(), '会議資料を作る前に月報と年間売上を確認する');

  await recent.getByRole('button', { name: /11月の問い合わせ/ }).click();
  assert.equal(await draft.inputValue(), '請求書の問い合わせ件数を強調');
  await page.getByRole('button', { name: '対象：3枚目を解除' }).waitFor();
  await slide.getByRole('heading', { name: '請求書の発行が全体の32％を占める' }).waitFor();
  await home.click();
  assert.equal(await outline.inputValue(), '会議資料を作る前に月報と年間売上を確認する');
  assert.equal(await page.getByRole('radio', { name: '波紋' }).isChecked(), true);
  await recent.getByRole('button', { name: /年間売上/ }).click();
  assert.equal(await draft.inputValue(), '下半期の棒を少し遅く強調');
  await page.getByRole('button', { name: /年間売上 → 下半期の切り替えを解除/ }).waitFor();
  await slide.getByRole('heading', { name: '成長は下半期に集中' }).waitFor();
  await page.getByRole('button', { name: '新規作成' }).click();
  assert.equal(await outline.inputValue(), '');
  assert.equal(await page.getByRole('radio', { name: '自動' }).isChecked(), true);
  await page.reload();
  await recent.getByRole('button', { name: /年間売上/ }).click();
  assert.equal(await draft.inputValue(), '');
});

test('presentation navigation keeps the selected thumbnail visible in a narrow filmstrip', async (t) => {
  const base = await localApi(t);
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(base);
  await page.locator('input[type=file]').setInputFiles(resolve('docs/qa/bar-chart-labels/support-review.json'));
  const strip = page.getByRole('navigation', { name: 'スライド一覧' });
  const active = page.frameLocator('.deck-frame').locator('.slide.active');
  const visible = () => strip.evaluate(nav => {
    const selected = nav.querySelector('[aria-current="page"]').getBoundingClientRect();
    const bounds = nav.getBoundingClientRect();
    return selected.left >= bounds.left - 1 && selected.right <= bounds.right + 1;
  });
  await active.waitFor();
  await page.getByRole('button', { name: '全画面で発表' }).click();
  await page.waitForFunction(() => Boolean(document.fullscreenElement));
  await page.keyboard.press('End');
  await active.getByRole('heading', { name: '次回の会議で確認すること' }).waitFor();
  await page.evaluate(() => document.exitFullscreen());
  assert.equal(await visible(), true, 'the last thumbnail should be visible after leaving the presentation');
  await page.getByRole('button', { name: '全画面で発表' }).click();
  await page.waitForFunction(() => Boolean(document.fullscreenElement));
  await page.keyboard.press('Home');
  await active.getByRole('heading', { name: '12月に取り組みたいこと' }).waitFor();
  await page.evaluate(() => document.exitFullscreen());
  assert.equal(await visible(), true, 'the first thumbnail should be visible when navigating back');
});

test('handout names match the displayed version and the backup name matches its full history', async (t) => {
  const base = await localApi(t);
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(base);
  const backup = JSON.parse(await readFile(resolve('docs/qa/bar-chart-labels/support-review.json'), 'utf8'));
  const originalTitle = backup.title;
  backup.title = '12月の問い合わせ改善方針';
  backup.versions.push({ parent: 1, target: { kind: 'deck' }, yaml: backup.versions[0].yaml.replace(originalTitle, backup.title) });
  await page.locator('input[type=file]').setInputFiles({ name: 'review.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
  const versions = page.getByLabel('表示する版');
  for (const [version, title] of [[2, backup.title], [1, originalTitle]]) {
    await versions.selectOption(String(version));
    await page.waitForFunction(expected => document.querySelector('.document-name')?.textContent === expected, title);
    await page.getByLabel('書き出し', { exact: true }).click();
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: '単体 HTML' }).click();
    assert.equal((await downloading).suggestedFilename(), `${title}-v${version}.html`);
  }
  await page.getByLabel('書き出し', { exact: true }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'バックアップ JSON' }).click();
  const file = await downloading;
  const restored = JSON.parse(await readFile(await file.path(), 'utf8'));
  assert.deepEqual(restored.versions, backup.versions);
  assert.equal(file.suggestedFilename(), `${backup.title}-v2.json`);
});

test('saved versions recover missing render jobs for previews and downloads', async (t) => {
  const base = await localApi(t);
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(base);
  await page.locator('input[type=file]').setInputFiles(resolve('docs/qa/bar-chart-labels/support-review.json'));
  const slide = page.frameLocator('.deck-frame').locator('.slide.active');
  await slide.getByRole('heading', { name: '12月に取り組みたいこと' }).waitFor();
  const src = () => page.locator('.deck-frame').getAttribute('src');
  const edit = page.getByRole('textbox', { name: '修正の依頼' });
  await page.getByRole('button', { name: 'この1枚を修正' }).click();
  await edit.fill('見出しを「会議で決めたいこと」に変更');
  await edit.press('Enter');
  await slide.getByRole('heading', { name: '会議で決めたいこと' }).waitFor();
  const first = await src();
  const expiredPath = new URL(first).pathname.replace(/\/html$/, '');
  await page.route('**' + expiredPath + '**', route => route.fulfill({ status: 404, json: { error: 'job not found' } }));
  const renders = [];
  page.on('request', req => { if (new URL(req.url()).pathname === '/api/render') renders.push(req.postDataJSON().yaml); });
  const heading = slide.getByRole('heading', { name: '会議で決めたいこと' });
  await heading.getByRole('button').click();
  await edit.fill('この修正依頼を書きかけのまま配布する');
  await page.getByLabel('書き出し', { exact: true }).click();
  const downloading = page.waitForEvent('download', { timeout: 30000 }).catch(() => null);
  await page.getByRole('button', { name: 'PDF' }).click();
  const file = await downloading;
  assert.ok(file && !(await file.failure()), 'the PDF must download after its job expires');
  assert.equal(file.suggestedFilename(), '11月の問い合わせ対応と12月の改善提案-v2.pdf');
  const pdf = await readFile(await file.path());
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.equal(renders.length, 1);
  const thumb = page.locator('.thumb iframe').first();
  await page.waitForFunction(old => !document.querySelector('.thumb iframe').src.includes(old), expiredPath);
  await heading.getByRole('button', { pressed: true }).waitFor();
  const recovered = await src();
  assert.notEqual(recovered, first);
  assert.equal(await edit.inputValue(), 'この修正依頼を書きかけのまま配布する');

  const secondPath = new URL(await thumb.getAttribute('src')).pathname.replace(/\/thumb$/, '');
  await page.route('**' + secondPath + '**', route => route.fulfill({ status: 404, json: { error: 'job not found' } }));
  await page.getByRole('button', { name: 'v2 を表示' }).click();
  await page.waitForFunction(old => document.querySelector('.deck-frame').src !== old, recovered);
  await slide.getByRole('heading', { name: '会議で決めたいこと' }).waitFor();
  assert.match(renders[0], /会議で決めたいこと/);
  assert.deepEqual(renders, [renders[0], renders[0]]);

  await page.route('**/api/jobs/*/export', route => route.fulfill({ status: 503, json: { error: '書き出しを利用できません' } }));
  await page.getByLabel('書き出し', { exact: true }).click();
  await page.getByRole('button', { name: 'PDF' }).click();
  await page.getByRole('alert').getByText('書き出しを利用できません').waitFor();
  assert.equal(renders.length, 2, 'other HTTP failures must not regenerate the preview');
});

test('a second tab can review a newer version without losing its scoped request or running the model', async (t) => {
  const base = await localApi(t);
  const browser = await launchChromium();
  t.after(() => browser.close());
  const context = await browser.newContext();
  const first = await context.newPage();
  await first.goto(base);
  await first.locator('input[type=file]').setInputFiles(resolve('docs/qa/bar-chart-labels/support-review.json'));
  const heading = page => page.frameLocator('.deck-frame').locator('.slide.active h1');
  await heading(first).waitFor();
  const second = await context.newPage();
  await second.goto(base);
  await second.locator('.recent button').first().click();
  await second.locator('.thumb').nth(2).click();
  await second.getByRole('button', { name: 'この1枚を修正' }).click();
  const field = second.getByRole('textbox', { name: '修正の依頼' });
  const instruction = '見出しを「請求書の再発行を改善する」に変更';
  await field.fill(instruction);
  const reader = await context.newPage();
  await reader.goto(base);
  const recent = reader.locator('.recent button').first();
  await recent.getByText('v1', { exact: true }).waitFor();

  await first.getByRole('button', { name: 'この1枚を修正' }).click();
  await first.getByRole('textbox', { name: '修正の依頼' }).fill('見出しを「次回の方針を確認」に変更');
  await first.getByRole('button', { name: '送信' }).click();
  await heading(first).getByText('次回の方針を確認').waitFor();

  await recent.click();
  await heading(reader).waitFor();
  assert.equal(await reader.getByLabel('表示する版').inputValue(), '2', 'an already-open home must reopen the saved version');
  await heading(reader).getByText('次回の方針を確認').waitFor();
  await reader.getByRole('button', { name: 'Urushi ホーム' }).click();
  await recent.getByText('v2', { exact: true }).waitFor();

  let runs = 0;
  second.on('request', req => { if (new URL(req.url()).pathname === '/api/generate') runs++; });
  await second.getByRole('button', { name: '送信' }).click();
  await second.getByRole('alert').waitFor();
  assert.equal(runs, 0, 'a known stale version must be surfaced before generation');
  const history = second.getByLabel('表示する版');
  assert.equal(await history.inputValue(), '1');
  await history.selectOption('2');
  await second.waitForFunction(() => document.querySelector('.versions select').value === '2');
  await history.selectOption('1');
  await second.waitForFunction(() => document.querySelector('.versions select').value === '1');
  assert.equal(await field.inputValue(), instruction);
  assert.match(await second.locator('.scope').innerText(), /3枚目/);
  await second.getByRole('button', { name: '送信' }).click();
  await heading(second).getByText('請求書の再発行を改善する').waitFor();
  assert.equal(await history.inputValue(), '3');
  assert.equal(runs, 1);
  await reader.bringToFront();
  await reader.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await recent.getByText('v3', { exact: true }).waitFor();
  await history.selectOption('2');
  await second.locator('.thumb').first().click();
  await heading(second).getByText('次回の方針を確認').waitFor();

  // Restore writes without generating. Its transaction must also retain the intervening version.
  const firstHistory = first.getByLabel('表示する版');
  await firstHistory.selectOption('1');
  const restore = first.getByRole('button', { name: 'この版を復元' });
  await restore.click();
  await first.getByRole('alert').waitFor();
  assert.equal(await firstHistory.locator('option').count(), 3);
  assert.equal(await firstHistory.inputValue(), '1');
  await restore.click();
  await first.waitForFunction(() => document.querySelector('.versions select').value === '4');
});

test('presentation works within the viewport when native fullscreen is unavailable', async (t) => {
  const base = await localApi(t);
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await page.addInitScript(() => Object.defineProperty(Element.prototype, 'requestFullscreen', { configurable: true, value: undefined }));
  await page.goto(base);
  await page.locator('input[type=file]').setInputFiles(resolve('docs/qa/bar-chart-labels/support-review.json'));
  const frame = page.frameLocator('.deck-frame');
  await page.locator('.thumb').nth(2).tap();
  const editorFrame = await page.locator('.deck-frame').elementHandle();
  const heading = frame.getByRole('heading', { name: '請求書の発行が全体の32％を占める' });
  await heading.getByRole('button').tap();
  const draft = page.getByRole('textbox', { name: '修正の依頼' });
  await draft.fill('会議で確認してから修正する');
  const present = page.getByRole('button', { name: '全画面で発表' });
  await present.tap();
  const presentation = page.getByRole('dialog', { name: 'スライド発表' });
  await presentation.waitFor({ timeout: 3000 });
  await heading.getByRole('button').waitFor({ state: 'detached' });
  const bounds = await presentation.boundingBox();
  assert.deepEqual(bounds, { x: 0, y: 0, width: 390, height: 844 });
  const browserBackAllowed = await presentation.evaluate(target => target.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true,
  })));
  assert.ok(browserBackAllowed, 'the presentation must leave browser Back available');
  await presentation.getByRole('button', { name: '次の節目' }).tap();
  await frame.getByRole('heading', { name: '管理者向けの再発行手順を先に改善する' }).waitFor();
  await presentation.getByRole('button', { name: '前の節目' }).tap();
  await presentation.getByText('3 / 5', { exact: true }).waitFor();
  await presentation.getByRole('button', { name: '編集に戻る' }).tap();
  await presentation.waitFor({ state: 'hidden' });
  await heading.getByRole('button', { pressed: true }).waitFor();
  assert.equal(await editorFrame.evaluate(node => node === document.querySelector('.deck-frame')), true);
  assert.equal(await draft.inputValue(), '会議で確認してから修正する');
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '全画面で発表');

  await page.evaluate(() => Object.defineProperty(Element.prototype, 'requestFullscreen', {
    value: () => Promise.reject(new Error('native fullscreen unavailable')),
  }));
  await present.tap();
  await presentation.waitFor();
  await page.keyboard.press('End');
  await presentation.getByText('5 / 5', { exact: true }).waitFor();
  await page.keyboard.press('ArrowLeft');
  await presentation.getByText('4 / 5', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await presentation.waitFor({ state: 'hidden' });
});

test('a generation response preserves the next request being written and its slide', async (t) => {
  const base = await localApi(t);
  const browser = await launchChromium();
  t.after(() => browser.close());
  const first = '見出しを「再発行の相談が64件」に変更';
  const next = '見出しを「管理者からの相談が44件」に変更';
  for (const fails of [false, true]) {
    await t.test(fails ? 'the submitted request fails' : 'the submitted request succeeds', async (t) => {
      const page = await browser.newPage();
      t.after(() => page.close());
      await page.goto(base);
      await page.locator('input[type=file]').setInputFiles(resolve('docs/qa/bar-chart-labels/support-review.json'));
      await page.locator('.thumb').nth(2).click();
      await page.getByRole('button', { name: 'この1枚を修正' }).click();
      const field = page.getByRole('textbox', { name: '修正の依頼' });
      await field.fill(first);
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      await page.route('**/api/jobs/*/yaml', async route => {
        await gate;
        if (fails) await route.abort('internetdisconnected');
        else await route.continue();
      }, { times: 1 });
      const reading = page.waitForRequest('**/api/jobs/*/yaml');
      await page.getByRole('button', { name: '送信' }).click();
      await reading;
      await field.fill(next);
      release();
      if (fails) {
        await page.getByRole('alert').waitFor();
        await page.getByRole('log').getByText(first, { exact: true }).waitFor({ timeout: 3000 });
      } else {
        await page.waitForFunction(() => document.querySelector('.versions select').value === '2');
      }
      assert.equal(await field.inputValue(), next);
      assert.deepEqual(await page.locator('.scope').allTextContents(), ['対象：3枚目']);
      const submitted = page.waitForRequest('**/api/generate');
      await page.getByRole('button', { name: '送信' }).click();
      const body = (await submitted).postDataJSON();
      assert.equal(body.overview, next);
      assert.deepEqual(body.target, { kind: 'slide', index: 2 });
      await page.frameLocator('.deck-frame').getByRole('heading', { name: '管理者からの相談が44件' }).waitFor();
    });
  }
});

test('retry reads the completed revision before starting another generation', async (t) => {
  const base = await localApi(t);
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(base);
  await page.locator('input[type=file]').setInputFiles(resolve('docs/qa/bar-chart-labels/support-review.json'));
  await page.locator('.thumb').nth(2).click();
  const edit = page.getByRole('button', { name: 'この1枚を修正' });
  const field = page.getByRole('textbox', { name: '修正の依頼' });
  const send = page.getByRole('button', { name: '送信' });
  let generations = 0;
  page.on('request', req => { if (new URL(req.url()).pathname === '/api/generate') generations++; });
  let status = 503;
  let missing;
  const reads = [];
  await page.route('**/api/jobs/*/yaml', route => {
    const url = route.request().url();
    reads.push(url);
    const failure = url === missing ? 404 : status;
    return failure ? route.fulfill({ status: failure, json: { error: '結果を取得できません' } }) : route.continue();
  });
  const fail = async () => {
    const response = page.waitForResponse('**/api/jobs/*/yaml');
    await send.click();
    await response;
    await page.getByRole('alert').waitFor();
  };
  await edit.click();
  await field.fill('見出しを「請求書の再発行は64件」に変更');
  await fail();
  assert.equal(generations, 1);
  status = 403;
  await fail();
  assert.equal(generations, 1, 'denied access must not start a new generation');
  status = 0;
  await send.click();
  await page.frameLocator('.deck-frame').getByRole('heading', { name: '請求書の再発行は64件' }).waitFor();
  assert.equal(generations, 1);
  assert.equal(new Set(reads).size, 1);

  await edit.click();
  await field.fill('見出しを「管理者からの依頼は44件」に変更');
  status = 503;
  await fail();
  missing = reads.at(-1);
  status = 0;
  await send.click();
  await page.frameLocator('.deck-frame').getByRole('heading', { name: '管理者からの依頼は44件' }).waitFor();
  assert.equal(generations, 3, 'a missing completed job needs one replacement');
  assert.deepEqual(reads.slice(-3, -1), [missing, missing]);
  assert.notEqual(reads.at(-1), missing);

  const active = page.frameLocator('.deck-frame').locator('.slide.active');
  const heading = active.getByRole('heading', { name: '管理者からの依頼は44件' });
  await heading.getByRole('button').click();
  await field.fill('「請求書の再発行に注目」に変更');
  status = 503;
  await fail();
  // The instruction, version and slide are still identical when switching fields.
  await active.getByRole('button', { name: '最も多い相談', exact: true }).click();
  await page.locator('.composer .scope').getByText(/最も多い相談/).waitFor();
  status = 0;
  const response = page.waitForResponse('**/api/jobs/*/yaml');
  await send.click();
  const result = parse(await (await response).text());
  assert.equal(result.slides[2].headline, '管理者からの依頼は44件');
  assert.equal(result.slides[2].title, '請求書の再発行に注目');
  assert.equal(generations, 5, 'the cached result belongs only to the first field');
});

test('a new deck retries the completed result only while its background choice matches', async (t) => {
  const base = await localApi(t);
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(base);
  const requested = [];
  page.on('request', req => {
    if (new URL(req.url()).pathname === '/api/generate') requested.push(req.postDataJSON().background);
  });
  const outline = page.getByRole('textbox', { name: '資料の要望' });
  const submit = page.getByRole('button', { name: '送信' });
  const grid = page.getByRole('radio', { name: '青図' });
  await outline.fill('年間売上を3つの節目で');
  await grid.check();
  await page.route('**/api/jobs/*/yaml', route => route.fulfill({ status: 503, body: '' }), { times: 2 });
  for (let attempt = 0; attempt < 2; attempt++) {
    await Promise.all([page.waitForResponse('**/api/jobs/*/yaml'), submit.click()]);
    await page.getByRole('alert').waitFor();
    assert.equal(await outline.inputValue(), '年間売上を3つの節目で');
    assert.equal(await grid.isChecked(), true);
    assert.deepEqual(requested, ['grid']);
  }
  await page.getByRole('radio', { name: 'AIで描く' }).check();
  await submit.click();
  await page.getByLabel('表示する版').waitFor();
  await page.frameLocator('.deck-frame').locator('.slide.active[data-background="html"]').waitFor();
  assert.deepEqual(requested, ['grid', 'ai']);
});

test('native touch presentation can go back without leaving the stage', async (t) => {
  const base = await localApi(t);
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await page.goto(base);
  await page.locator('input[type=file]').setInputFiles(resolve('docs/qa/bar-chart-labels/support-review.json'));
  await page.locator('.thumb').nth(1).tap();
  await page.getByRole('button', { name: 'この1枚を修正' }).tap();
  const draft = page.getByRole('textbox', { name: '修正の依頼' });
  await draft.fill('発表が終わったら相談件数を確認する');
  const present = page.getByRole('button', { name: '全画面で発表' });
  const stage = page.getByRole('dialog', { name: 'スライド発表' });
  await present.tap();
  await page.waitForFunction(() => Boolean(document.fullscreenElement));
  await stage.getByRole('button', { name: '次の節目' }).tap({ timeout: 3000 });
  await stage.getByText('3 / 5', { exact: true }).waitFor();
  await stage.getByRole('button', { name: '前の節目' }).tap();
  await stage.getByText('2 / 5', { exact: true }).waitFor();
  assert.equal(await stage.evaluate(el => el === document.fullscreenElement), true);
  await page.evaluate(() => document.exitFullscreen());
  await stage.waitFor({ state: 'hidden' });
  assert.equal(await draft.inputValue(), '発表が終わったら相談件数を確認する');

  await present.tap();
  await stage.getByRole('button', { name: '編集に戻る' }).tap();
  await stage.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.fullscreenElement === null), true);
  await page.locator('.page-controls').getByText('2 / 5', { exact: true }).waitFor();
});

test('pick one repeated heading, revise it and revisit both versions', { timeout: 180000 }, async (t) => {
  const base = await localApi(t);
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  const source = parse(await readFile('examples/annual-sales.yaml', 'utf8'));
  const original = '初めて購入するお客様へのご案内';
  source.slides.unshift({
    type: 'list', title: '次の四半期に向けて',
    items: [{ title: original, description: '店頭では使い方を実演する' },
      { title: original, description: 'オンラインでは購入までの手順を紹介する' }],
    takeaway: '購入前の疑問に、それぞれの売り場で答える', animation: 'assemble',
  });
  const project = { format: 1, id: 'sample', title: source.meta.title, updatedAt: new Date().toISOString(),
    versions: [{ yaml: stringify(source), target: { kind: 'deck' }, parent: 0 }],
    messages: [{ role: 'assistant', version: 1, text: '年間売上と次の四半期の施策をまとめました。' }] };
  const upload = (doc) => page.getByLabel('バックアップを読み込む').setInputFiles({
    name: 'example.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)),
  });
  const evidence = process.env.URUSHI_ELEMENT_EVIDENCE;
  if (evidence) await mkdir(evidence, { recursive: true });
  async function shot(name) {
    if (evidence) await page.screenshot({ path: join(evidence, name + '.png') });
  }
  const live = process.env.URUSHI_ELEMENT_LIVE === '1';
  const active = page.frameLocator('.deck-frame').locator('.slide.active');
  const scope = page.locator('.composer .scope');
  const first = active.getByRole('button', { name: original, exact: true }).first();
  const second = active.getByRole('button', { name: original, exact: true }).nth(1);
  await page.goto(base);
  await upload(project);
  await first.waitFor({ timeout: 60000 });
  await shot('before');
  // Selecting a run of text to copy must leave the element target empty.
  const box = await first.boundingBox();
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, y, { steps: 8 });
  await page.mouse.up();
  assert.ok(await first.evaluate(() => Boolean(window.getSelection()?.toString().trim())));
  assert.equal(await scope.count(), 0);
  await first.evaluate(() => window.getSelection()?.removeAllRanges());
  await first.click();
  await scope.filter({ hasText: '項目1の見出し' }).waitFor();
  await second.press('Enter');
  await scope.filter({ hasText: '項目2の見出し' }).waitFor();
  await second.and(active.locator('[aria-pressed="true"]')).waitFor();
  await scope.click();
  await scope.waitFor({ state: 'detached' });
  await first.click();
  await page.getByRole('button', { name: '次の節目' }).click();
  await scope.waitFor({ state: 'detached' });
  await active.getByRole('button', { name: source.slides[1].headline }).click();
  await scope.filter({ hasText: '2枚目' }).waitFor();
  await page.keyboard.press('ArrowRight');
  await scope.waitFor({ state: 'detached' });
  await page.locator('.thumb').first().click();
  await second.click();
  await scope.filter({ hasText: '項目2の見出し' }).waitFor();
  const field = page.getByRole('textbox', { name: '修正の依頼' });
  await page.getByLabel('生成モデル').selectOption(live ? 'vertex-gemini' : 'mock');
  await shot('picked');
  await field.fill(live ? 'この見出しを短く' : 'この見出しを「購入ガイド」に短く');
  await shot('selected');
  const generated = page.waitForResponse((r) => /\/api\/jobs\/[^/]+\/yaml$/.test(r.url()), { timeout: 120000 });
  await page.getByRole('button', { name: '送信' }).click();
  const response = await generated;
  const result = parse(await response.text());
  const next = result.slides[0].items[1].title;
  assert.ok(next.trim().length > 0 && next.length < original.length);
  if (!live) assert.equal(next, '購入ガイド');
  const expected = structuredClone(source);
  expected.slides[0].items[1].title = next;
  assert.deepEqual(result, expected);
  if (live) {
    const job = await (await page.request.get(response.url().replace(/\/yaml$/, ''))).json();
    assert.equal(job.result.provider, 'vertex-gemini');
    assert.equal(job.result.model, 'gemini-4-neon');
  }
  const changed = active.getByRole('button', { name: next, exact: true });
  await changed.waitFor();
  assert.equal(await active.getByRole('button', { name: original, exact: true }).count(), 1);
  await scope.waitFor({ state: 'detached' });
  await shot('revised');
  await changed.click();
  await scope.waitFor();
  await page.getByLabel('表示する版').selectOption('1');
  await second.waitFor();
  await scope.waitFor({ state: 'detached' });
  await shot('previous');
  await second.click();
  await scope.waitFor();
  await page.getByLabel('表示する版').selectOption('2');
  await changed.waitFor();
  await scope.waitFor({ state: 'detached' });

  await page.getByLabel('書き出し', { exact: true }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'バックアップ JSON' }).click()]);
  const backup = JSON.parse(await readFile(await download.path(), 'utf8'));
  assert.equal(backup.versions[0].yaml, project.versions[0].yaml);
  assert.equal(backup.versions[1].parent, 1);
  assert.deepEqual(backup.versions[1].target, { kind: 'element', index: 0, path: 'items[1].title', value: original });
  await page.getByLabel('新規作成').click();
  await upload(backup);
  await changed.waitFor();
});

test('a chat version link opens the revised page and keeps an element draft on its own slide', { timeout: 180000 }, async (t) => {
  const base = await localApi(t);
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const file = 'docs/qa/bar-chart-labels/support-review.json';
  const report = JSON.parse(await readFile(file, 'utf8'));
  const expected = parse(report.versions[0].yaml);
  await page.goto(base);
  await page.getByLabel('バックアップを読み込む').setInputFiles(file);

  const active = page.frameLocator('.deck-frame').locator('.slide.active');
  const field = page.getByRole('textbox', { name: '修正の依頼' });
  const scope = page.locator('.composer .scope');
  async function submit() {
    const yaml = page.waitForResponse((r) => r.ok() && r.url().endsWith('/yaml'));
    await page.getByRole('button', { name: '送信' }).click();
    return parse(await (await yaml).text());
  }

  await page.locator('.thumb').nth(2).click();
  await active.getByRole('button', { name: expected.slides[2].headline, exact: true }).click();
  await scope.filter({ hasText: '3枚目・見出し' }).waitFor();
  await page.getByLabel('生成モデル').selectOption('mock');
  expected.slides[2].headline = '問い合わせの3割は請求書の発行';
  await field.fill(`「${expected.slides[2].headline}」に短く`);
  assert.deepEqual(await submit(), expected);
  await active.getByRole('button', { name: expected.slides[2].headline, exact: true }).waitFor();

  await page.locator('.thumb').nth(3).click();
  await active.getByRole('button', { name: expected.slides[3].annotation, exact: true }).click();
  await scope.filter({ hasText: '4枚目・注釈' }).waitFor();
  const instruction = '「管理者から44件」に短く';
  await field.fill(instruction);
  await page.getByLabel('表示する版').selectOption('1');
  await scope.waitFor({ state: 'detached' });
  assert.equal(await field.inputValue(), '');
  await page.getByRole('button', { name: 'v2 を表示', exact: true }).click();
  await active.getByRole('button', { name: expected.slides[2].headline, exact: true }).waitFor();
  assert.equal(await field.inputValue(), instruction);
  await scope.filter({ hasText: '4枚目・注釈' }).waitFor();
  assert.equal(await active.locator('[aria-pressed="true"]').count(), 0);
  expected.slides[3].annotation = '管理者から44件';
  assert.deepEqual(await submit(), expected);
  await active.getByRole('button', { name: expected.slides[3].annotation, exact: true }).click();
  await scope.filter({ hasText: '4枚目・注釈' }).waitFor();
  await field.fill('次の修正案');
  await page.locator('.thumb').nth(2).click();
  await active.getByRole('button', { name: expected.slides[2].headline, exact: true }).waitFor();
  await field.fill('');
  await scope.waitFor({ state: 'detached' });
});

test('a follow-up typed during an element revision uses its new value in the child version', async (t) => {
  const base = await localApi(t);
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const file = 'docs/qa/bar-chart-labels/support-review.json';
  const stored = JSON.parse(await readFile(file, 'utf8'));
  const expected = parse(stored.versions[0].yaml);
  const slide = expected.slides[2];
  await page.goto(base);
  await page.getByLabel('バックアップを読み込む').setInputFiles(file);
  await page.locator('.thumb').nth(2).click();
  const active = page.frameLocator('.deck-frame').locator('.slide.active');
  await active.getByRole('heading', { name: slide.headline }).getByRole('button').click();
  const field = page.getByRole('textbox', { name: '修正の依頼' });
  const send = page.getByRole('button', { name: '送信' });
  const firstValue = '請求書の発行は64件';
  const nextValue = '発行依頼は64件';
  await field.fill(`「${firstValue}」に短く`);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/api/jobs/*/yaml', async route => { await gate; await route.continue(); }, { times: 1 });
  const reading = page.waitForRequest('**/api/jobs/*/yaml');
  const first = page.waitForResponse('**/api/jobs/*/yaml');
  await send.click();
  await reading;
  await field.fill(`「${nextValue}」に短く`);
  release();
  slide.headline = firstValue;
  assert.deepEqual(parse(await (await first).text()), expected);
  await active.getByRole('button', { name: firstValue, pressed: true }).waitFor();
  const request = page.waitForRequest('**/api/generate');
  const second = page.waitForResponse('**/api/jobs/*/yaml');
  await send.click();
  assert.deepEqual((await request).postDataJSON().target, { kind: 'element', index: 2, path: 'headline', value: firstValue });
  slide.headline = nextValue;
  assert.deepEqual(parse(await (await second).text()), expected);
  await active.getByRole('button', { name: nextValue }).waitFor();
  assert.equal(await page.getByLabel('表示する版').inputValue(), '3');
});

test('pick a bar and custom body text, revise each in chat, and import their history', { timeout: 180000 }, async (t) => {
  const base = await localApi(t);
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const source = parse(await readFile('examples/annual-sales.yaml', 'utf8'));
  const custom = parse(await readFile('examples/custom-and-flow.yaml', 'utf8')).slides[1];
  source.slides.push(custom);
  const upload = (data) => page.getByLabel('バックアップを読み込む').setInputFiles({
    name: 'sales.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)),
  });
  const active = page.frameLocator('.deck-frame').locator('.slide.active');
  const scope = page.locator('.composer .scope');
  async function shot(name) {
    if (!process.env.URUSHI_ELEMENT_EVIDENCE) return;
    await mkdir(process.env.URUSHI_ELEMENT_EVIDENCE, { recursive: true });
    await page.screenshot({ path: join(process.env.URUSHI_ELEMENT_EVIDENCE, name + '.png') });
  }
  async function submit(instruction) {
    await page.getByRole('textbox', { name: '修正の依頼' }).fill(instruction);
    const received = page.waitForResponse(r => r.url().endsWith('/yaml') && r.ok());
    await page.getByRole('button', { name: '送信' }).click();
    return parse(await (await received).text());
  }
  await page.goto(base);
  await upload({ format: 1, id: 'test', title: source.meta.title, updatedAt: new Date().toISOString(),
    messages: [], versions: [{ parent: 0, target: { kind: 'deck' }, yaml: stringify(source) }] });
  const bar = active.locator('.chart-bar[data-label="12月"] rect[data-pick-path]');
  await bar.click();
  await scope.filter({ hasText: '104' }).waitFor();
  await shot('chart-value-selected');
  const graphEdit = await submit('この棒を「110.5」に変更');
  assert.deepEqual(graphEdit.charts, source.charts);
  assert.deepEqual(graphEdit.slides.slice(1), source.slides.slice(1));
  await active.locator('.chart-bar[data-label="12月"] text').filter({ hasText: '110.5' }).waitFor();
  await shot('chart-value-revised');
  await page.locator('.thumb').nth(1).click();
  await active.locator('.chart-bar[data-label="12月"] text').filter({ hasText: '104' }).waitFor();
  await page.locator('.thumb').nth(3).click();
  await active.getByRole('button', { name: '販売・会計・CS', exact: true }).click();
  await scope.filter({ hasText: '販売・会計・CS' }).waitFor();
  await shot('html-text-selected');
  const changed = await submit('本文を「店舗・経理・サポート」に変更');
  assert.deepEqual(changed.slides.slice(0, 3), graphEdit.slides.slice(0, 3));
  assert.equal(changed.slides[3].html, custom.html.replace('販売・会計・CS', '店舗・経理・サポート'));
  await active.getByRole('button', { name: '店舗・経理・サポート', exact: true }).waitFor();
  await shot('html-text-revised');
  await page.getByLabel('書き出し', { exact: true }).click();
  const saved = page.waitForEvent('download');
  await page.getByRole('button', { name: 'バックアップ JSON' }).click();
  const backup = JSON.parse(await readFile(await (await saved).path(), 'utf8'));
  assert.equal(backup.versions.length, 3);
  assert.deepEqual(parse(backup.versions[0].yaml), source);
  await page.getByLabel('新規作成').click();
  await upload(backup);
  await page.locator('.thumb').nth(3).click();
  await active.getByRole('button', { name: '店舗・経理・サポート', exact: true }).waitFor();
});

test('select whole chart or card from a child, padding or the keyboard-accessible list', { timeout: 180000 }, async (t) => {
  const base = await localApi(t), browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const source = parse(await readFile('examples/annual-sales.yaml', 'utf8'));
  const original = '<article class="u-card"><h2>対象</h2><p>説明</p></article><article class="u-card"><h2>併設</h2><p>説明</p></article>';
  source.slides.push({ type: 'custom', title: '二つのカード', html: original });
  // Drafts created by other writers can have a different object-key order.
  source.charts[0] = { bars: source.charts[0].bars, ...source.charts[0] };
  const active = page.frameLocator('.deck-frame').locator('.slide.active');
  const scope = page.locator('.composer .scope');
  const switcher = page.getByRole('combobox', { name: '修正する範囲を選択' });
  async function submit(instruction) {
    await page.getByRole('textbox', { name: '修正の依頼' }).fill(instruction);
    const response = page.waitForResponse(r => r.ok() && r.url().endsWith('/yaml'));
    await page.getByRole('button', { name: '送信' }).click();
    return parse(await (await response).text());
  }
  await page.goto(base);
  await page.getByLabel('バックアップを読み込む').setInputFiles({ name: 'cards.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 1, id: 'groups', title: source.meta.title, updatedAt: new Date().toISOString(),
      messages: [], versions: [{ parent: 0, target: { kind: 'deck' }, yaml: stringify(source) }] })) });
  await active.locator('.chart-bar[data-label="10月"] rect[data-pick-path]').click();
  await page.getByRole('button', { name: 'このグラフ全体を選択' }).click();
  await scope.filter({ hasText: 'グラフ全体' }).waitFor();
  const v2 = await submit('棒を値の大きい順に並べて');
  assert.deepEqual(v2.charts, source.charts);
  assert.deepEqual(v2.slides.slice(1), source.slides.slice(1));
  assert.equal(v2.slides[0].chartData.bars[0].label, '12月');
  await active.locator('.chart-bar').first().locator('[data-pick-path]').waitFor();
  await page.locator('.thumb').nth(3).click();
  const second = active.locator('article').nth(1);
  await second.click({ position: { x: 1, y: 1 } });
  await scope.filter({ hasText: 'カード' }).waitFor();
  await switcher.selectOption('html.card[0]');
  await active.getByRole('button', { name: '対象', exact: true }).click();
  await page.getByRole('button', { name: 'このカード全体を選択' }).click();
  if (process.env.URUSHI_ELEMENT_EVIDENCE) {
    await mkdir(process.env.URUSHI_ELEMENT_EVIDENCE, { recursive: true });
    await page.screenshot({ path: join(process.env.URUSHI_ELEMENT_EVIDENCE, 'whole-card.png') });
  }
  const v3 = await submit('見出しを「対象部門」、本文を「営業担当」に変更');
  assert.equal(v3.slides[3].html, original.replace('>対象<', '>対象部門<').replace('>説明<', '>営業担当<'));
  assert.deepEqual(v3.slides.slice(0, 3), v2.slides.slice(0, 3));
  await active.getByRole('button', { name: '対象部門', exact: true }).waitFor();
  await page.getByLabel('表示する版').selectOption('2');
  await active.getByRole('button', { name: '対象', exact: true }).waitFor();
});

test('climb from a card to its collection and slide, then edit just an authored layout layer', { timeout: 150000 }, async (t) => {
  const base = await localApi(t);
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const source = parse(await readFile('examples/custom-and-flow.yaml', 'utf8'));
  const original = source.slides[1].html;
  const active = page.frameLocator('.deck-frame').locator('.slide.active');
  const scope = page.locator('.composer .scope');
  const picker = page.getByRole('combobox', { name: '修正する範囲を選択' });
  async function send(instruction) {
    await page.getByRole('textbox', { name: '修正の依頼' }).fill(instruction);
    const response = page.waitForResponse(r => r.url().endsWith('/yaml') && r.ok());
    await page.getByRole('button', { name: '送信' }).click();
    return parse(await (await response).text());
  }

  await page.goto(base);
  await page.getByLabel('バックアップを読み込む').setInputFiles({ name: 'saved.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 1, id: 'layers', title: source.meta.title, updatedAt: new Date().toISOString(),
      messages: [], versions: [{ parent: 0, target: { kind: 'deck' }, yaml: stringify(source) }] })) });
  await page.locator('.thumb').nth(2).click();
  await active.getByRole('button', { name: '所有者', exact: true }).click();
  await page.getByRole('button', { name: 'このカード全体を選択' }).click();
  await scope.filter({ hasText: 'カード2' }).waitFor();
  await page.getByRole('button', { name: /カード一覧/ }).click();
  await scope.filter({ hasText: 'カード一覧' }).waitFor();
  const v2 = await send('項目の順序を逆にして');
  assert.deepEqual(v2.slides[2], { ...source.slides[2], items: [...source.slides[2].items].reverse() });
  assert.deepEqual(v2.slides.slice(0, 2), source.slides.slice(0, 2));

  await page.locator('.thumb').nth(1).click();
  const grid = active.locator('.custom-frame .u-card').first();
  await grid.waitFor();
  const gridPath = await grid.getAttribute('data-urushi-layer');
  assert.ok(gridPath);
  await picker.selectOption(gridPath);
  await active.locator('.custom-frame .u-card[data-urushi-group-selected]').waitFor();
  const v3 = await send('この領域の間隔を32pxにして');
  assert.deepEqual(v3.slides[2], v2.slides[2]);
  assert.deepEqual(v3.slides[0], source.slides[0]);
  await active.locator('.custom-frame .u-card[style*="32px"]').waitFor();
  assert.equal(await grid.evaluate(el => getComputedStyle(el).gap), '32px');
  assert.equal(await grid.locator('h2').allTextContents().then(texts => texts.join('/')), '業務システム/統合基盤/意思決定');
  await picker.selectOption('slide');
  await page.frameLocator('.deck-frame').locator('.slide.active[data-urushi-slide-selected]').waitFor();
  const v4 = await send('見出しを「基盤移行の全体像」に');
  assert.deepEqual(v4.slides, v3.slides.map((s, i) => i === 1 ? { ...s, title: '基盤移行の全体像' } : s));
  await page.getByLabel('表示する版').selectOption('1');
  await active.getByRole('button', { name: '販売・会計・CS' }).waitFor();
  assert.equal(await grid.evaluate(el => el.style.gap), original.match(/gap: ([^;]+)/)[1]);
});
