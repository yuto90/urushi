import assert from 'node:assert/strict';
import test from 'node:test';
import { builtInAnimations } from '../dist/animations/index.js';
import { launchChromium } from '../dist/check/chromium.js';
import { renderDeckHtml, renderThumbnail } from '../dist/render/html.js';

test('still views show the published values of count-up and bar-grow animations', async (t) => {
  const deck = { meta: { title: '月報' }, slides: [
    { type: 'custom', title: '合計', animation: 'count-up', html: '<b class="u-count" data-value="64">0</b>' },
    { type: 'custom', title: '内訳', animation: 'bar-grow', html: `
      <b class="u-count" data-value="44">0</b>
      <div style="width:200px"><i class="u-bar" data-value="68.75" style="width:0%"></i></div>
      <div style="width:200px"><i class="u-bar" style="--bar-value:25%" data-value="80"></i></div>
    ` },
    { type: 'custom', title: '補足', html: `
      <span class="u-count" data-value="99">保留</span>
      <div data-anim="monthly-counter"><b class="u-count" data-value="12.5">0</b></div>
    ` },
  ] };
  const counter = builtInAnimations.find(animation => animation.name === 'count-up');
  const animations = [...builtInAnimations, { ...counter, name: 'monthly-counter' }];
  const source = structuredClone(deck);
  const html = renderDeckHtml(deck, animations);
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('https://slides.test/**', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('https://slides.test/review?static=1&print=1');
  await page.emulateMedia({ media: 'print' });
  assert.deepEqual(await page.locator('.u-count').allTextContents(), ['64', '44', '保留', '13']);
  const widths = await page.locator('.u-bar').evaluateAll(bars => bars.map(bar => getComputedStyle(bar).width));
  assert.deepEqual(widths, ['137.5px', '50px']);

  await page.goto('https://slides.test/review');
  await page.evaluate(() => window.__urushi.go(1, { animate: false }));
  assert.equal(await page.locator('.slide.active .u-count').textContent(), '44');

  await page.setContent(renderThumbnail(deck, 2, animations));
  assert.deepEqual(await page.locator('.u-count').allTextContents(), ['保留', '13']);
  assert.deepEqual(deck, source);
});
