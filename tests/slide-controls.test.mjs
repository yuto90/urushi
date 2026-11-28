import assert from 'node:assert/strict';
import test from 'node:test';
import { launchChromium } from '../dist/check/chromium.js';
import { renderDeckHtml } from '../dist/render/html.js';

test('interactive slide content gets its native click and keyboard actions', async (t) => {
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const deck = { meta: { title: '定例会' }, slides: [
    { type: 'custom', title: '費用の内訳', html: `
      <details style="position:absolute;right:5%;top:40%">
        <summary><span>内訳を表示</span></summary><p>作業費 64万円</p>
      </details>
      <input aria-label="月" type="range" min="1" max="12" value="2">
    ` },
    { type: 'conclusion', title: '次の議題', conclusion: '見積もりを確認する' },
  ] };
  await page.setContent(renderDeckHtml(deck, []));
  const position = page.locator('.deck-footer');
  const detail = page.locator('details');
  const summary = page.locator('summary');
  await page.getByText('内訳を表示', { exact: true }).click();
  assert.equal(await position.textContent(), '1 / 2');
  assert.equal(await page.getByText('作業費 64万円').isVisible(), true);

  await summary.press('Space');
  assert.equal(await detail.evaluate(el => el.open), false);
  assert.equal(await position.textContent(), '1 / 2');
  const month = page.getByRole('slider', { name: '月' });
  await month.press('ArrowRight');
  assert.equal(await month.inputValue(), '3');
  assert.equal(await position.textContent(), '1 / 2');

  await page.mouse.click(1240, 120);
  assert.equal(await position.textContent(), '2 / 2');
  await page.keyboard.press('Alt+ArrowLeft');
  assert.equal(await position.textContent(), '2 / 2', 'browser Back must not change slides');
  await page.keyboard.press('Home');
  for (const key of ['Alt+ArrowRight', 'Control+ArrowRight', 'Meta+ArrowRight']) {
    await page.keyboard.press(key);
    assert.equal(await position.textContent(), '1 / 2', key);
  }
  await page.keyboard.press('Space');
  assert.equal(await position.textContent(), '2 / 2');
});

test('a standalone touch reader can return to the previous slide without a keyboard', async (t) => {
  const browser = await launchChromium();
  t.after(() => browser.close());
  const html = renderDeckHtml({ meta: { title: '月報' }, slides: [
    { type: 'conclusion', title: '概要', conclusion: '相談の内訳を確認する' },
    { type: 'custom', title: '内訳', html: '<details style="position:absolute;left:4%;top:30%"><summary>説明</summary><p>管理者44件</p></details>' },
  ] }, []);
  const viewport = { width: 390, height: 844 };
  const touch = await browser.newPage({ viewport, isMobile: true, hasTouch: true });
  await touch.setContent(html);
  await touch.touchscreen.tap(343, 420);
  const position = touch.locator('.deck-footer');
  assert.equal(await position.textContent(), '2 / 2');
  await touch.locator('summary').tap();
  assert.equal(await touch.getByText('管理者44件').isVisible(), true);
  assert.equal(await position.textContent(), '2 / 2');
  await touch.touchscreen.tap(47, 420);
  assert.equal(await position.textContent(), '1 / 2');
  await touch.mouse.click(343, 420);
  await touch.mouse.click(47, 420);
  assert.equal(await position.textContent(), '2 / 2');
  // WebKit sends a touch pointerdown followed by a compatibility mouse click.
  await touch.locator('body').dispatchEvent('pointerdown', { pointerType: 'touch' });
  await touch.locator('body').dispatchEvent('click', { pointerType: 'mouse', clientX: 47, detail: 1 });
  assert.equal(await position.textContent(), '1 / 2');

  const mouse = await browser.newPage({ viewport });
  await mouse.setContent(html);
  await mouse.mouse.click(343, 420);
  await mouse.mouse.click(47, 420);
  assert.equal(await mouse.locator('.deck-footer').textContent(), '2 / 2');
});

test('a standalone milestone link works in an already open deck and through browser history', async (t) => {
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const html = renderDeckHtml({ meta: { title: '会議の資料' }, slides: [
    { type: 'custom', title: '議題', html: '<a href="#/3">内訳へ</a>' },
    { type: 'conclusion', title: '全体', conclusion: '問い合わせ64件' },
    { type: 'custom', title: '内訳', html: '<a href="#detail">注釈</a><p id="detail">管理者44件、利用者20件</p>' },
  ] }, []);
  await page.route('https://deck.test/meeting', (route) => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('https://deck.test/meeting#/1');
  const position = page.locator('.deck-footer');
  const displayed = (n) => position.filter({ hasText: n + ' / 3' }).waitFor();
  await page.getByRole('link', { name: '内訳へ' }).click();
  assert.equal(new URL(page.url()).hash, '#/3');
  await displayed(3);
  await page.goBack();
  await displayed(1);
  await page.goForward();
  await displayed(3);
  await page.getByRole('link', { name: '注釈' }).click();
  assert.equal(new URL(page.url()).hash, '#detail');
  await displayed(3);
});

test('dragging text in the navigation area keeps the slide and its selection available to copy', async (t) => {
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.setContent(renderDeckHtml({ meta: { title: '問い合わせ内訳' }, slides: [
    { type: 'custom', title: '内訳', html: '<p style="position:absolute;right:8%;top:40%;font-size:48px">利用者20件</p>' },
    { type: 'conclusion', title: '次の議題', conclusion: '手順を見直す' },
  ] }, []));
  const text = page.getByText('利用者20件', { exact: true });
  const box = await text.boundingBox();
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 1, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 1, y, { steps: 12 });
  await page.mouse.up();
  assert.equal(await page.locator('.deck-footer').innerText(), '1 / 2');
  assert.equal(await page.evaluate(() => window.getSelection().toString()), '利用者20件');
  await page.keyboard.press('Shift+ArrowLeft');
  assert.equal(await page.locator('.deck-footer').innerText(), '1 / 2');
  await page.mouse.click(1230, 600);
  assert.equal(await page.locator('.deck-footer').innerText(), '2 / 2');
});
