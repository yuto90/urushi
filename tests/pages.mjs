import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { preview } from 'vite';
import { createEditorServer } from '../dist/server.js';
import { launchChromium } from '../dist/check/chromium.js';

test('Pages keeps the public editor open and carries the outline through the Access login navigation', async (t) => {
  const server = await preview({ mode: 'pages', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const api = [];
  let authenticated = false;
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    api.push(path);
    if (path === '/api/config') return route.fulfill(authenticated
      ? { json: { provider: 'vertex-gemini', expires: Math.floor(Date.now() / 1000) + 3600 } }
      : { status: 401, json: { error: 'sign in' } });
    if (path === '/api/login') {
      authenticated = true;
      return route.fulfill({ status: 303, headers: { location: '/' } });
    }
    return route.abort();
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.getByRole('button', { name: '年間売上を3つの節目で' }).click();
  const input = page.getByRole('textbox', { name: '資料の要望' });
  assert.equal(await input.inputValue(), '年間売上を3つの節目で');
  await page.getByRole('radio', { name: '青図' }).check();
  await input.fill('来期の計画を説明したい');
  await input.press('Enter');
  await page.getByRole('button', { name: 'ログアウト' }).waitFor();
  assert.equal(await input.inputValue(), '来期の計画を説明したい');
  assert.equal(await page.getByRole('button', { name: '送信' }).isEnabled(), true);
  assert.equal(await page.getByRole('button', { name: 'JSON を読み込む' }).isEnabled(), true);
  assert.equal(await page.getByRole('radio', { name: '青図' }).isChecked(), true);
  assert.ok(api.includes('/api/login'));
  assert.ok(!api.includes('/api/generate'));
});

test('a narrow signed-in editor can export an old version and tap Home without hitting Logout', async (t) => {
  const api = await createEditorServer('mock');
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  t.after(() => { api.closeAllConnections(); api.close(); });
  const site = await preview({ mode: 'pages', preview: {
    host: '127.0.0.1', port: 0, proxy: { '/api': 'http://127.0.0.1:' + api.address().port },
  } });
  t.after(() => site.close());
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await page.route('**/api/config', route => route.fulfill({ json: {
    provider: 'vertex-gemini', expires: Math.floor(Date.now() / 1000) + 3600,
  } }));
  await page.route('**/cdn-cgi/access/logout', route => route.fulfill({ body: 'Local logout destination' }));
  await page.goto(site.resolvedUrls.local[0]);
  await page.getByRole('button', { name: 'ログアウト' }).waitFor();
  const backup = JSON.parse(await readFile('docs/qa/bar-chart-labels/support-review.json', 'utf8'));
  backup.versions.push({ ...backup.versions[0], parent: 1 });
  await page.locator('input[type=file]').setInputFiles({
    name: 'report.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)),
  });
  await page.getByLabel('表示する版').selectOption('1');
  await page.getByRole('button', { name: 'この版を復元' }).waitFor();
  await page.evaluate(() => window.scrollTo(0, 0));
  const center = locator => locator.evaluate(el => {
    const r = el.getBoundingClientRect();
    return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
  });
  const menu = await center(page.getByLabel('書き出し', { exact: true }));
  let downloaded = false;
  if (menu.x < 390) {
    await page.touchscreen.tap(menu.x, menu.y);
    const next = page.waitForEvent('download');
    await page.getByRole('button', { name: 'バックアップ JSON' }).tap();
    downloaded = (await (await next).failure()) === null;
  }
  const home = await center(page.getByRole('button', { name: 'Urushi ホーム' }));
  const destination = Promise.race([
    page.getByRole('heading', { name: 'どんな資料をつくりますか？' }).waitFor().then(() => 'home'),
    page.waitForURL('**/cdn-cgi/access/logout').then(() => 'logout'),
  ]);
  await page.touchscreen.tap(home.x, home.y);
  assert.deepEqual({ downloaded, destination: await destination }, { downloaded: true, destination: 'home' });
});
